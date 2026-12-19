import type {AccountPassword, HelpTermsOfService, InputCheckPasswordSRP, User} from '@layer';
import type {ActiveAccountNumber} from '@lib/accounts/types';
import {authenticatePrivateUsername} from '@/pages/privateUsernameAuth';
import type {PrivateUsernameAuthResult, PrivateUsernameRegistration} from '@/pages/privateUsernameAuth';
import type {RequestTurnstileChallenge} from '@/pages/turnstileSignup';
import type {GuestAccountContext, GuestCredentialRecord, GuestCredentialRecords, GuestServerIdentity} from '@lib/guestAccountTypes';
import {chooseGuestCredentialRecord as chooseRecord, getGuestCredentialRecords as getRecords, matchingGuestRecords as matchingRecords, sameGuestUserId as sameUserId} from '@lib/guestAccountRecords';
import {getActiveGuestServerIdentity, isGuestServerIdentityCurrent} from '@lib/guestAccountIdentity';
import {createGuestAccountServerLock} from '@lib/guestAccountLock';
import {listenForGuestCredentialInvalidation, notifyGuestCredentialInvalidation} from '@lib/guestCredentialBroadcast';
import AccountController from '@lib/accounts/accountController';
import {getCurrentAccount} from '@lib/accounts/getCurrentAccount';
import {saveGuestCredentials} from '@lib/guestCredentialStorage';
import sessionStorage from '@lib/sessionStorage';

export type {GuestAccountContext, GuestServerIdentity} from '@lib/guestAccountTypes';
export {createGuestAccountServerLock} from '@lib/guestAccountLock';
export {isCurrentAccountGuest} from '@lib/currentGuestAccountSnapshotIdentity';

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
const ACCOUNT_NUMBERS: ActiveAccountNumber[] = [1, 2, 3, 4];

export type GuestAccountLifecycleResult =
  | {kind: 'authorized', user: User, username: string}
  | {kind: 'resumed', username: string, userId: PeerId}
  | {kind: 'existing', username: string, userId?: PeerId}
  | {kind: 'forgotten'}
  | {kind: 'unrecoverable', username: string}
  | {kind: 'collisionsExhausted'}
  | {kind: 'accountInUse'}
  | {kind: 'noGuest'}
  | {kind: 'wiped'}
  | {kind: 'setupPending', username: string, errorType?: string}
  | {kind: 'termsDeclined'}
  | {kind: 'cancelled'}
  | {kind: 'error', errorType?: string};

/** The slot and the account in it that a sign-out was confirmed for: it does nothing when the tab is on another one by the time it runs */
export type GuestAccountSession = {
  accountNumber: ActiveAccountNumber,
  accountUserId?: PeerId,
  // * true once the tab has left that session, for good: a switch back to the same account is a new session
  isLeaving?: () => boolean
};

export type GuestCredentialPair = {
  username: string,
  password: string
};

export type GuestAccountLifecycleDependencies = {
  getServerIdentity: () => GuestServerIdentity,
  isServerIdentityCurrent: (identity: GuestServerIdentity) => boolean,
  getCurrentAccountNumber: () => ActiveAccountNumber,
  getAccountUserId: (accountNumber: ActiveAccountNumber) => Promise<PeerId | undefined>,
  readCredentials: () => Promise<GuestCredentialRecords | undefined>,
  writeCredentials: (records: GuestCredentialRecords) => Promise<void>,
  clearInvalidatedAccount: (accountNumber: ActiveAccountNumber, userId: PeerId | undefined, expectedSlotUserId: PeerId | undefined) => Promise<void>,
  withServerLock: <T>(name: string, callback: () => Promise<T>) => Promise<T>,
  generateCredentials?: () => GuestCredentialPair,
  invokeApi: (method: any, params?: any, options?: any) => Promise<any>,
  setUser: (user: User, isNewAccount: boolean) => Promise<void>,
  updatePasswordSettings: (password: string) => Promise<unknown>,
  verifyPassword: (password: string) => Promise<boolean>,
  signInWithPassword: (password: string) => Promise<User | false | undefined>,
  requestTurnstile?: RequestTurnstileChallenge,
  turnstileSiteKey?: string,
  requestTermsAcceptance?: (terms: HelpTermsOfService) => Promise<boolean>,
  logOut?: (accountNumber: ActiveAccountNumber) => Promise<unknown>,
  notifyInvalidation?: (serverId: string) => void,
  subscribeInvalidation?: (serverId: string, callback: () => void) => () => void
};

function toBase64Url(bytes: Uint8Array) {
  let binary = '';
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function encodeBase32(bytes: Uint8Array) {
  let output = '';
  let buffer = 0;
  let bits = 0;
  bytes.forEach((byte) => {
    buffer = buffer << 8 | byte;
    bits += 8;
    while(bits >= 5) {
      bits -= 5;
      output += BASE32_ALPHABET[buffer >>> bits & 31];
    }
  });
  if(bits) output += BASE32_ALPHABET[buffer << 5 - bits & 31];
  return output;
}

export function generateGuestCredentials(): GuestCredentialPair {
  const usernameEntropy = crypto.getRandomValues(new Uint8Array(10));
  const passwordEntropy = crypto.getRandomValues(new Uint8Array(32));
  return {
    username: `guest_${encodeBase32(usernameEntropy)}`,
    password: toBase64Url(passwordEntropy)
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function getErrorType(error: unknown) {
  return isRecord(error) && typeof error.type === 'string' ? error.type : undefined;
}

function resultFromAuthError(result: PrivateUsernameAuthResult): GuestAccountLifecycleResult {
  if(result.kind === 'error' || result.kind === 'termsAcceptanceError') {
    return result.errorType ? {kind: 'error', errorType: result.errorType} : {kind: 'error'};
  }
  if(result.kind === 'termsDeclined') return {kind: 'termsDeclined'};
  return {kind: 'error'};
}

export function createGuestAccountLifecycle(dependencies: GuestAccountLifecycleDependencies) {
  const notifyInvalidation = dependencies.notifyInvalidation || notifyGuestCredentialInvalidation;
  const subscribeInvalidation = dependencies.subscribeInvalidation || listenForGuestCredentialInvalidation;
  const generate = dependencies.generateCredentials || generateGuestCredentials;

  async function readRecords() {
    return getRecords(await dependencies.readCredentials());
  }

  async function saveRecord(record: GuestCredentialRecord, previousUsername?: string) {
    const records = await readRecords();
    const index = records.findIndex((candidate) => candidate.serverId === record.serverId &&
      candidate.keyFingerprint === record.keyFingerprint &&
      (candidate.username === (previousUsername || record.username) ||
        (record.accountUserId !== undefined && sameUserId(candidate.accountUserId, record.accountUserId))));
    if(index >= 0) records[index] = record;
    else records.push(record);
    await dependencies.writeCredentials(records);
  }

  async function removeRecord(record: GuestCredentialRecord) {
    const records = await readRecords();
    await dependencies.writeCredentials(records.filter((candidate) =>
      !(candidate.serverId === record.serverId && candidate.keyFingerprint === record.keyFingerprint &&
        (candidate.username === record.username || (record.accountUserId !== undefined && sameUserId(candidate.accountUserId, record.accountUserId))))
    ));
  }

  async function clearInvalidatedRecord(record: GuestCredentialRecord, context: GuestAccountContext, cancelled: {value: boolean}) {
    await assertContext(context, context.accountUserId, cancelled);
    record.password = '';
    await dependencies.clearInvalidatedAccount(
      context.accountNumber,
      record.accountUserId ?? context.accountUserId,
      context.accountUserId
    );
    notifyInvalidation(context.serverId);
  }

  // * the accounts signed in on the other slots: a guest one of them holds is that slot's, whatever its record says
  async function activeUserIdsElsewhere(accountNumber: ActiveAccountNumber) {
    const userIds = await Promise.all(ACCOUNT_NUMBERS
    .filter((otherAccountNumber) => otherAccountNumber !== accountNumber)
    .map((otherAccountNumber) => dependencies.getAccountUserId(otherAccountNumber)));
    return userIds.filter((userId): userId is PeerId => userId !== undefined);
  }

  // * the other slots are read only when a guest of this server could be one of theirs: an unbound slot with a guest on record
  async function chooseRecordFor(records: GuestCredentialRecords, context: GuestAccountContext) {
    const mayBeElsewhere = context.accountUserId === undefined &&
      matchingRecords(records, context).some((record) => record.accountUserId !== undefined);
    return chooseRecord(records, context, mayBeElsewhere ? await activeUserIdsElsewhere(context.accountNumber) : []);
  }

  function isContextCurrent(context: GuestAccountContext) {
    return dependencies.getCurrentAccountNumber() === context.accountNumber &&
      dependencies.isServerIdentityCurrent(context);
  }

  async function assertContext(context: GuestAccountContext, accountUserId?: PeerId, cancelled?: {value: boolean}) {
    if(cancelled?.value || !isContextCurrent(context)) {
      throw Object.assign(new Error('Guest account flow was cancelled'), {type: 'GUEST_CANCELLED'});
    }
    const currentUserId = await dependencies.getAccountUserId(context.accountNumber);
    if(cancelled?.value || !sameUserId(currentUserId, accountUserId) || !isContextCurrent(context)) {
      throw Object.assign(new Error('Guest account flow was cancelled'), {type: 'GUEST_CANCELLED'});
    }
  }

  async function assertPostAuthorizationContext(context: GuestAccountContext, accountUserId: PeerId, cancelled: {value: boolean}) {
    if(cancelled.value) {
      throw Object.assign(new Error('Guest account flow was cancelled'), {type: 'GUEST_CANCELLED'});
    }
    const currentUserId = await dependencies.getAccountUserId(context.accountNumber);
    if(cancelled.value) {
      throw Object.assign(new Error('Guest account flow was cancelled'), {type: 'GUEST_CANCELLED'});
    }
    if(!sameUserId(currentUserId, accountUserId) || !isContextCurrent(context)) {
      throw Object.assign(new Error('Guest account context changed'), {type: 'GUEST_CONTEXT_CHANGED'});
    }
  }

  async function createOrResumeLocked(identity: GuestServerIdentity, cancelled: {value: boolean, record?: GuestCredentialRecord, registration?: PrivateUsernameRegistration}) {
    if(!dependencies.isServerIdentityCurrent(identity)) return {kind: 'cancelled'} as const;
    const accountNumber = dependencies.getCurrentAccountNumber();
    const accountUserId = await dependencies.getAccountUserId(accountNumber);
    const context: GuestAccountContext = {...identity, accountNumber, accountUserId};
    if(!isContextCurrent(context)) return {kind: 'cancelled'} as const;

    const records = await readRecords();
    if(cancelled.value || !isContextCurrent(context)) return {kind: 'cancelled'} as const;
    let record = await chooseRecordFor(records, context);
    const resumingStoredRecord = !!record;
    if(record?.status === 'committed') {
      return {kind: 'existing', username: record.username, userId: record.accountUserId} as const;
    }
    if(accountUserId !== undefined && (!record || !sameUserId(accountUserId, record.accountUserId))) {
      return {kind: 'accountInUse'} as const;
    }

    if(!record) {
      // * a guest of this server that this slot does not hold is signed in elsewhere: neither resumed nor replaced here
      if(matchingRecords(records, identity).length) return {kind: 'accountInUse'} as const;
      const generated = generate();
      record = {
        version: 1,
        serverId: identity.serverId,
        keyFingerprint: identity.keyFingerprint,
        username: generated.username,
        password: generated.password,
        status: 'provisional',
        ...(identity.wipeGeneration !== undefined ? {wipeGeneration: identity.wipeGeneration} : {}),
        accountNumber
      };
      await assertContext(context, accountUserId, cancelled);
      await saveRecord(record);
      cancelled.record = record;
    }

    const activeUserId = accountUserId;
    const recordUserId = record.accountUserId;
    let boundUserId = activeUserId;
    let authorizationIsNewAccount = false;
    const isCancelled = () => cancelled.value || !isContextCurrent(context);

    const updatePassword = async(password: string) => {
      await assertContext(context, boundUserId, cancelled);
      try {
        const result = await dependencies.updatePasswordSettings(password);
        if(result === false) return false;
      } catch(error) {
        if(getErrorType(error) !== 'PASSWORD_HASH_INVALID') throw error;
        const verified = await dependencies.verifyPassword(password);
        if(!verified) return false;
      }
      await assertContext(context, boundUserId, cancelled);
      return true;
    };

    const onAuthorization = async(user: User, isNewAccount: boolean) => {
      await assertContext(context, boundUserId, cancelled);
      const expectedUserId = boundUserId ?? record!.accountUserId;
      if(expectedUserId !== undefined && !sameUserId(expectedUserId, user.id as PeerId)) {
        throw Object.assign(new Error('Guest account identity changed'), {type: 'GUEST_ACCOUNT_MISMATCH'});
      }
      const authorizedUserId = user.id as PeerId;
      record = {
        ...record!,
        accountUserId: authorizedUserId,
        accountNumber: context.accountNumber,
        ...(identity.wipeGeneration !== undefined ? {wipeGeneration: identity.wipeGeneration} : {})
      };
      cancelled.record = record;
      await saveRecord(record);
      await assertContext(context, boundUserId, cancelled);
      authorizationIsNewAccount = isNewAccount;
    };

    if(record.status === 'provisional' && activeUserId !== undefined && sameUserId(activeUserId, recordUserId)) {
      cancelled.record = record;
      try {
        const saved = await updatePassword(record.password);
        if(!saved) return {kind: 'setupPending', username: record.username} as const;
        await assertContext(context, boundUserId, cancelled);
        record = {...record, status: 'committed', accountNumber: context.accountNumber};
        await saveRecord(record);
        return {kind: 'resumed', username: record.username, userId: record.accountUserId!} as const;
      } catch(error) {
        if(getErrorType(error) === 'GUEST_CANCELLED') return {kind: 'cancelled'} as const;
        const errorType = getErrorType(error);
        return errorType ? {kind: 'setupPending', username: record.username, errorType} as const :
          {kind: 'setupPending', username: record.username} as const;
      }
    }

    for(let attempt = 0; attempt < 3; ++attempt) {
      await assertContext(context, boundUserId, cancelled);
      const resuming = attempt === 0 && resumingStoredRecord;
      const registration: PrivateUsernameRegistration = {
        mode: 'open',
        displayName: 'Guest',
        password: record.password,
        updatePasswordSettings: updatePassword,
        requestTermsAcceptance: dependencies.requestTermsAcceptance,
        onAuthorization,
        checkPassword: resuming ? async(password) => {
          await assertContext(context, boundUserId, cancelled);
          const user = await dependencies.signInWithPassword(password);
          if(!user) return false;
          return user;
        } : undefined
      };
      cancelled.registration = registration;
      let result: PrivateUsernameAuthResult;
      try {
        result = await authenticatePrivateUsername(
          record.username,
          dependencies.invokeApi,
          isCancelled,
          registration,
          dependencies.requestTurnstile,
          dependencies.turnstileSiteKey
        );
      } catch(error) {
        const errorType = getErrorType(error);
        if(errorType === 'GUEST_CANCELLED') return {kind: 'cancelled'} as const;
        return errorType ? {kind: 'error', errorType} as const : {kind: 'error'} as const;
      }
      if(result.kind === 'error' && result.errorType === 'GUEST_CONTEXT_CHANGED') return result;
      if(cancelled.value || !isContextCurrent(context)) return {kind: 'cancelled'} as const;

      if(result.kind === 'authorized') {
        try {
          await assertContext(context, boundUserId, cancelled);
          await dependencies.setUser(result.user, authorizationIsNewAccount);
          boundUserId = result.user.id as PeerId;
          await assertPostAuthorizationContext(context, boundUserId, cancelled);
          if(record.accountUserId === undefined) {
            record = {...record, accountUserId: result.user.id as PeerId, accountNumber: context.accountNumber};
          }
          record = {...record, status: 'committed'};
          await saveRecord(record);
          return {kind: 'authorized', user: result.user, username: record.username} as const;
        } catch(error) {
          if(getErrorType(error) === 'GUEST_CANCELLED') return {kind: 'cancelled'} as const;
          const errorType = getErrorType(error);
          return errorType ? {kind: 'error', errorType} as const : {kind: 'error'} as const;
        }
      }
      if(result.kind === 'cancelled') return {kind: 'cancelled'} as const;
      if(result.kind === 'termsDeclined' || result.kind === 'termsAcceptanceError') {
        await removeRecord(record);
        record.password = '';
        return resultFromAuthError(result);
      }
      if(result.kind === 'usernameTaken') {
        if(record.accountUserId !== undefined) return {kind: 'unrecoverable', username: record.username} as const;
        if(attempt === 2) {
          await removeRecord(record);
          return {kind: 'collisionsExhausted'} as const;
        }
        const previousUsername = record.username;
        const generated = generate();
        record = {
          ...record,
          username: generated.username,
          password: generated.password,
          accountUserId: undefined,
          accountNumber: context.accountNumber,
          ...(identity.wipeGeneration !== undefined ? {wipeGeneration: identity.wipeGeneration} : {}),
          status: 'provisional'
        };
        cancelled.record = record;
        await assertContext(context, boundUserId, cancelled);
        await saveRecord(record, previousUsername);
        continue;
      }
      if(result.kind === 'passwordSetupError') {
        await assertContext(context, boundUserId, cancelled);
        await dependencies.setUser(result.user, authorizationIsNewAccount);
        boundUserId = result.user.id as PeerId;
        await assertPostAuthorizationContext(context, boundUserId, cancelled);
        return {kind: 'setupPending', username: record.username, ...('errorType' in result && result.errorType ? {errorType: result.errorType} : {})} as const;
      }
      if(record.status === 'provisional' && (result.kind === 'invalidCredentials' ||
        ('errorType' in result && result.errorType === 'INTERNAL' && (record.accountUserId !== undefined || (attempt === 0 && resumingStoredRecord))))) {
        return {kind: 'unrecoverable', username: record.username} as const;
      }
      return resultFromAuthError(result);
    }

    return {kind: 'collisionsExhausted'} as const;
  }

  async function runLocked<T>(identity: GuestServerIdentity, callback: (cancelled: {value: boolean, record?: GuestCredentialRecord, registration?: PrivateUsernameRegistration}) => Promise<T>) {
    return dependencies.withServerLock(`teagram:guest-account:${identity.serverId}`, async() => {
      const cancelled = {value: false} as {value: boolean, record?: GuestCredentialRecord, registration?: PrivateUsernameRegistration};
      const unsubscribe = subscribeInvalidation(identity.serverId, () => {
        cancelled.value = true;
        if(cancelled.record) cancelled.record.password = '';
        if(cancelled.registration) cancelled.registration.password = '';
      });
      try {
        return await callback(cancelled);
      } finally {
        unsubscribe();
      }
    });
  }

  return {
    async create() {
      let identity: GuestServerIdentity;
      try {
        identity = dependencies.getServerIdentity();
      } catch(error) {
        const errorType = getErrorType(error);
        return errorType ? {kind: 'error', errorType} as const : {kind: 'error'} as const;
      }
      try {
        return await runLocked(identity, (cancelled) => createOrResumeLocked(identity, cancelled));
      } catch(error) {
        const errorType = getErrorType(error);
        return errorType ? {kind: 'error', errorType} as const : {kind: 'error'} as const;
      }
    },

    async reauthenticate() {
      let identity: GuestServerIdentity;
      try {
        identity = dependencies.getServerIdentity();
      } catch(error) {
        const errorType = getErrorType(error);
        return errorType ? {kind: 'error', errorType} as const : {kind: 'error'} as const;
      }
      try {
        return await runLocked(identity, async(cancelled) => {
          const accountNumber = dependencies.getCurrentAccountNumber();
          const accountUserId = await dependencies.getAccountUserId(accountNumber);
          const context: GuestAccountContext = {...identity, accountNumber, accountUserId};
          if(!isContextCurrent(context)) return {kind: 'cancelled'} as const;
          const records = await readRecords();
          if(cancelled.value || !isContextCurrent(context)) return {kind: 'cancelled'} as const;
          const record = await chooseRecordFor(records, context);
          if(!record) {
            return accountUserId !== undefined && matchingRecords(records, identity).length ?
              {kind: 'accountInUse'} as const : {kind: 'noGuest'} as const;
          }
          if(accountUserId !== undefined && record.accountUserId !== undefined && !sameUserId(accountUserId, record.accountUserId)) {
            return {kind: 'accountInUse'} as const;
          }

          if(identity.wipeGeneration !== undefined && record.wipeGeneration !== undefined &&
            identity.wipeGeneration !== record.wipeGeneration) {
            cancelled.record = record;
            await clearInvalidatedRecord(record, context, cancelled);
            return {kind: 'wiped'} as const;
          }

          cancelled.record = record;
          let boundUserId = accountUserId;
          let authorizationIsNewAccount = false;
          const registration: PrivateUsernameRegistration = {
            mode: 'closed',
            displayName: '',
            password: record.password,
            updatePasswordSettings: async() => false,
            checkPassword: async(password) => {
              await assertContext(context, boundUserId, cancelled);
              const user = await dependencies.signInWithPassword(password);
              return user || false;
            },
            onAuthorization: async(user, isNewAccount) => {
              await assertContext(context, boundUserId, cancelled);
              const expectedUserId = boundUserId ?? record.accountUserId;
              if(expectedUserId !== undefined && !sameUserId(expectedUserId, user.id as PeerId)) {
                throw Object.assign(new Error('Guest account identity changed'), {type: 'GUEST_ACCOUNT_MISMATCH'});
              }
              const authorizedUserId = user.id as PeerId;
              record.accountNumber = context.accountNumber;
              if(identity.wipeGeneration !== undefined) record.wipeGeneration = identity.wipeGeneration;
              record.accountUserId = authorizedUserId;
              await saveRecord(record);
              await assertContext(context, boundUserId, cancelled);
              authorizationIsNewAccount = isNewAccount;
            }
          };
          cancelled.registration = registration;
          const result = await authenticatePrivateUsername(
            record.username,
            dependencies.invokeApi,
            () => cancelled.value || !isContextCurrent(context),
            registration,
            dependencies.requestTurnstile,
            dependencies.turnstileSiteKey
          );
          if(result.kind === 'authorized') {
            await assertContext(context, boundUserId, cancelled);
            await dependencies.setUser(result.user, authorizationIsNewAccount);
            boundUserId = result.user.id as PeerId;
            await assertPostAuthorizationContext(context, boundUserId, cancelled);
            record.status = 'committed';
            if(identity.wipeGeneration !== undefined) record.wipeGeneration = identity.wipeGeneration;
            await saveRecord(record);
            return {kind: 'authorized', user: result.user, username: record.username} as const;
          }
          if(result.kind === 'cancelled') return {kind: 'cancelled'} as const;
          if(result.kind === 'invalidCredentials') {
            await clearInvalidatedRecord(record, context, cancelled);
            return {kind: 'unrecoverable', username: record.username} as const;
          }
          if(result.kind === 'usernameTaken' && record.accountUserId !== undefined) {
            await clearInvalidatedRecord(record, context, cancelled);
            return {kind: 'unrecoverable', username: record.username} as const;
          }
          if(result.kind === 'error' && (result.errorType === 'PASSWORD_HASH_INVALID' || result.errorType === 'GUEST_ACCOUNT_MISMATCH')) {
            await clearInvalidatedRecord(record, context, cancelled);
            return {kind: 'unrecoverable', username: record.username} as const;
          }
          if(record.status === 'provisional' && 'errorType' in result && result.errorType === 'INTERNAL') {
            return {kind: 'unrecoverable', username: record.username} as const;
          }
          return resultFromAuthError(result);
        });
      } catch(error) {
        const errorType = getErrorType(error);
        return errorType ? {kind: 'error', errorType} as const : {kind: 'error'} as const;
      }
    },

    async forget(expected?: GuestAccountSession) {
      let identity: GuestServerIdentity;
      try {
        identity = dependencies.getServerIdentity();
      } catch(error) {
        const errorType = getErrorType(error);
        return errorType ? {kind: 'error', errorType} as const : {kind: 'error'} as const;
      }
      try {
        return await runLocked(identity, async(cancelled) => {
          const accountNumber = dependencies.getCurrentAccountNumber();
          const accountUserId = await dependencies.getAccountUserId(accountNumber);
          const context: GuestAccountContext = {...identity, accountNumber, accountUserId};
          if(!isContextCurrent(context)) return {kind: 'cancelled'} as const;
          // * the tab may have switched accounts since the sign-out was confirmed: that guest is not this one to forget
          if(expected && (expected.accountNumber !== accountNumber || !sameUserId(expected.accountUserId, accountUserId))) {
            return {kind: 'cancelled'} as const;
          }
          const records = await readRecords();
          if(cancelled.value || !isContextCurrent(context)) return {kind: 'cancelled'} as const;
          const record = await chooseRecordFor(records, context);
          if(!record) return {kind: 'noGuest'} as const;
          // * the slot and user can match again after a switch away and back while the lock was pending: the session is what counts
          if(expected?.isLeaving?.()) return {kind: 'cancelled'} as const;
          cancelled.record = record;
          const targetAccount = accountUserId !== undefined && sameUserId(accountUserId, record.accountUserId) ?
            context.accountNumber : record.accountUserId === undefined && accountUserId === undefined &&
              record.accountNumber === context.accountNumber ? context.accountNumber : undefined;
          const remaining = records.filter((candidate) => candidate !== record);
          if(dependencies.logOut && targetAccount !== undefined) {
            // * the account worker removes signed-in credentials inside its slot-locked logout cleanup
            await dependencies.logOut(targetAccount);
          } else {
            await dependencies.writeCredentials(remaining);
          }
          record.password = '';
          notifyInvalidation(identity.serverId);
          return {kind: 'forgotten'} as const;
        });
      } catch(error) {
        const errorType = getErrorType(error);
        return errorType ? {kind: 'error', errorType} as const : {kind: 'error'} as const;
      }
    }
  };
}

export type GuestAccountManagers = {
  apiManager: {
    invokeApi: (method: any, params?: any, options?: any) => Promise<any>,
    setUser: (user: User, isNewAccount: boolean) => Promise<void>,
    logOut: () => Promise<unknown>,
    clearInvalidatedGuestAccount: (
      accountNumber: ActiveAccountNumber,
      userId: PeerId | undefined,
      expectedSlotUserId: PeerId | undefined
    ) => Promise<void>
  },
  passwordManager: {
    getState: () => Promise<AccountPassword>,
    getInputCheckPassword: (password: string, state: AccountPassword) => Promise<InputCheckPasswordSRP>,
    updateSettings: (settings: {newPassword?: string}) => Promise<unknown>
  }
};

export function createCurrentGuestAccountLifecycle(
  managers: GuestAccountManagers,
  options: {
    /** The slot the sign-in screens are for; the tab's own account when there is none. An account added over another's app is not the tab's. */
    accountNumber?: ActiveAccountNumber,
    requestTurnstile?: RequestTurnstileChallenge,
    turnstileSiteKey?: string,
    requestTermsAcceptance?: (terms: HelpTermsOfService) => Promise<boolean>
  } = {}
) {
  const apiManager = managers.apiManager;
  const passwordManager = managers.passwordManager;

  async function getPasswordProof(password: string) {
    const state = await passwordManager.getState();
    return passwordManager.getInputCheckPassword(password, state);
  }

  return createGuestAccountLifecycle({
    getServerIdentity: getActiveGuestServerIdentity,
    isServerIdentityCurrent: isGuestServerIdentityCurrent,
    getCurrentAccountNumber: () => options.accountNumber ?? getCurrentAccount(),
    getAccountUserId: async(accountNumber) => (await AccountController.get(accountNumber)).userId,
    readCredentials: () => sessionStorage.get('guestCredentials', false),
    writeCredentials: saveGuestCredentials,
    withServerLock: createGuestAccountServerLock,
    invokeApi: (method, params, invokeOptions) => apiManager.invokeApi(method, params, invokeOptions),
    setUser: (user, isNewAccount) => apiManager.setUser(user, isNewAccount),
    clearInvalidatedAccount: (accountNumber, userId, expectedSlotUserId) =>
      apiManager.clearInvalidatedGuestAccount(accountNumber, userId, expectedSlotUserId),
    updatePasswordSettings: (password) => passwordManager.updateSettings({newPassword: password}),
    verifyPassword: async(password) => {
      const proof = await getPasswordProof(password);
      try {
        await apiManager.invokeApi('account.getPasswordSettings', {password: proof});
        return true;
      } catch(error) {
        if(getErrorType(error) === 'PASSWORD_HASH_INVALID') return false;
        throw error;
      }
    },
    signInWithPassword: async(password) => {
      const proof = await getPasswordProof(password);
      const authorization = await apiManager.invokeApi('auth.checkPassword', {password: proof});
      return authorization?._ === 'auth.authorization' && authorization.user ? authorization.user : false;
    },
    requestTurnstile: options.requestTurnstile,
    turnstileSiteKey: options.turnstileSiteKey,
    requestTermsAcceptance: options.requestTermsAcceptance,
    logOut: async(accountNumber) => {
      if(getCurrentAccount() !== accountNumber) {
        throw Object.assign(new Error('Select this guest account before forgetting it'), {type: 'GUEST_ACCOUNT_CONTEXT_CHANGED'});
      }
      return apiManager.logOut();
    },
    notifyInvalidation: notifyGuestCredentialInvalidation,
    subscribeInvalidation: listenForGuestCredentialInvalidation
  });
}
