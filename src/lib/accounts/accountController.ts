import {MOUNT_CLASS_TO} from '@config/debug';
import App from '@config/app';
import Modes from '@config/modes';
import tsNow from '@helpers/tsNow';
import type {TrueDcId} from '@types';
import type {EmojiStatus, User} from '@layer';

import sessionStorage from '@lib/sessionStorage';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import {writePasscodeStorage} from '@lib/passcode/storageLock';
import StaticUtilityClass from '@lib/staticUtilityClass';

import {AccountSessionData, ActiveAccountNumber, SessionUserFields, StoredAccountSessionData} from '@lib/accounts/types';
import {MAX_ACCOUNTS} from '@lib/accounts/constants';
import bytesToHex from '@helpers/bytes/bytesToHex';
import randomize from '@helpers/array/randomize';
import noop from '@helpers/noop';
import {getServerStoragePrefix} from '@config/serverContext';

const ACCOUNT_NUMBERS: ActiveAccountNumber[] = [1, 2, 3, 4];
const SESSION_USER_FIELDS: (keyof SessionUserFields)[] = ['firstName', 'lastName', 'phone', 'color', 'isPremium', 'emojiStatusId'];

type AccountDataChanges = Partial<AccountSessionData> | ((data: AccountSessionData) => Partial<AccountSessionData> | undefined);

export class AccountController extends StaticUtilityClass {
  // * the write in progress of each account: every update reads the whole data, merges and writes it
  // * back, so two at once would lose one of them
  private static updates: Map<ActiveAccountNumber, Promise<unknown>> = new Map();
  // * Set once the slots start moving after a log out, and never cleared: the worker is terminated
  // * right after, and until then every live writer still holds its old account number. A write that
  // * can be skipped (the temporary auth keys) checks it and writes nothing
  public static shifting: boolean;

  // * the writes of all the tabs of this server, one at a time per slot (navigator.locks; a queue where it is missing)
  private static accountWriteQueues = new Map<string, Promise<void>>();

  static withAccountWriteLock<T>(accountNumber: ActiveAccountNumber, callback: () => Promise<T>) {
    const lockName = `${getServerStoragePrefix()}account-write:${accountNumber}`;
    if(typeof navigator !== 'undefined' && navigator.locks) {
      return navigator.locks.request(lockName, callback);
    }

    const previous = this.accountWriteQueues.get(lockName) || Promise.resolve();
    let release: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const queued = previous.then(() => current);
    this.accountWriteQueues.set(lockName, queued);
    return previous.then(callback).finally(() => {
      release();
      if(this.accountWriteQueues.get(lockName) === queued) this.accountWriteQueues.delete(lockName);
    });
  }

  static async getTotalAccounts() {
    return (await this.getAccounts()).length;
  }

  static async getUnencryptedTotalAccounts() {
    return sessionStorage.get('number_of_accounts');
  }

  /**
   * The signed-in accounts, by their slots. Web A keeps its accounts in the same slots and leaves one empty
   * when its account signs out, so they are not always the first ones; and its accounts of the test
   * servers are not K's (see isForeign)
   */
  static async getAccounts() {
    const accounts = await Promise.all(ACCOUNT_NUMBERS.map(async(accountNumber) => {
      return [accountNumber, await this.get(accountNumber)] as const;
    }));

    return accounts.filter(([, accountData]) => this.isSignedIn(accountData));
  }

  static async getAccountNumbers() {
    return (await this.getAccounts()).map(([accountNumber]) => accountNumber);
  }

  static async getUserIds() {
    return (await this.getAccounts()).map(([, accountData]) => accountData.userId);
  }

  static async hasUserIdInOtherAccounts(accountNumber: ActiveAccountNumber, userId: PeerId) {
    const otherAccounts = await Promise.all((ACCOUNT_NUMBERS as ActiveAccountNumber[])
    .filter((otherAccountNumber) => otherAccountNumber !== accountNumber)
    .map((otherAccountNumber) => this.get(otherAccountNumber)));
    return otherAccounts.some((otherAccountData) => String(otherAccountData.userId) === String(userId));
  }

  /**
   * The slot a new account goes to: the first one nobody is signed in to here or in Web A
   */
  static async getFreeAccountNumber() {
    for(const accountNumber of ACCOUNT_NUMBERS) {
      const accountData = await this.get(accountNumber);
      if(!accountData.userId && !accountData.isTest) {
        return accountNumber;
      }
    }
  }

  static isSignedIn(accountData: AccountSessionData) {
    return !!accountData.userId && !this.isForeign(accountData);
  }

  /**
   * An account Web A has on the test servers, in a slot of production ones: this client can't use it, and
   * leaves it as it is
   */
  static isForeign(accountData: AccountSessionData) {
    return !!accountData.isTest && !Modes.test;
  }

  /**
   * Who the account is, as Web A writes it to the account's slot from its own user (useMultiaccountInfo): its
   * menu of accounts shows the accounts it has not opened yet from these
   */
  static getSessionUserFields(user: User.user): SessionUserFields {
    const emojiStatus = user.emoji_status as EmojiStatus.emojiStatus | EmojiStatus.emojiStatusCollectible;
    return {
      firstName: user.first_name,
      lastName: user.last_name,
      phone: user.phone,
      color: user.color?._ === 'peerColor' ? user.color.color : undefined,
      isPremium: !!user.pFlags.premium,
      emojiStatusId: emojiStatus?.document_id ? '' + emojiStatus.document_id : undefined
    };
  }

  static isSameSessionUserFields(a: SessionUserFields, b: SessionUserFields) {
    return SESSION_USER_FIELDS.every((key) => a[key] === b[key]);
  }

  /**
   * What the slot has otherwise, or only what it lacks: Web A may have written there what is newer
   */
  static getSessionUserFieldsChanges(fields: SessionUserFields, slot: SessionUserFields, onlyMissing?: boolean) {
    const changes: Record<string, SessionUserFields[keyof SessionUserFields]> = {};
    for(const key of SESSION_USER_FIELDS) {
      if(fields[key] !== slot[key] && (!onlyMissing || slot[key] === undefined)) {
        changes[key] = fields[key];
      }
    }

    return Object.keys(changes).length ? changes as SessionUserFields : undefined;
  }

  // * the stored slot, with the user id as the number account data keeps
  private static toAccountData(stored: StoredAccountSessionData): AccountSessionData {
    const data = {...stored} as AccountSessionData;
    if(stored?.userId !== undefined) {
      data.userId = +stored.userId;
    }

    return data;
  }

  static async get(accountNumber: ActiveAccountNumber, updating?: boolean) {
    // * an update reads what the other tabs have written, not what this one has cached
    const stored: StoredAccountSessionData = updating ?
      await sessionStorage.getFresh(`account${accountNumber}`) :
      await sessionStorage.get(`account${accountNumber}`);
    const data = this.toAccountData(stored);

    if(!updating && !this.isForeign(data) && this.hasMissingDataToFill(data)) {
      return this.update(accountNumber, (freshData) => {
        return this.fillMissingData(freshData) ? freshData : undefined;
      });
    }

    return data;
  }

  static hasMissingDataToFill(data: AccountSessionData) {
    return (!data.auth_key_fingerprint && !!data[`dc${App.baseDcId}_auth_key`]) ||
      (!data.push_key && !!data.userId);
  }

  static fillMissingData(data: AccountSessionData) {
    return [
      this.fillFingerprint(data),
      this.fillPushKey(data)
    ].some(Boolean);
  }

  static fillFingerprint(data: AccountSessionData) {
    if(!data.auth_key_fingerprint) {
      const authKey = data[`dc${App.baseDcId}_auth_key`];
      if(!authKey) {
        return false;
      }

      data.auth_key_fingerprint = authKey ? authKey.slice(0, 8) : undefined;
      return true;
    }

    return false;
  }

  static fillPushKey(data: AccountSessionData) {
    if(!data.push_key && data.userId) {
      data.push_key = bytesToHex(randomize(new Uint8Array(256)));
      return true;
    }

    return false;
  }

  /**
   * One at a time per account. `changes` can be a function of the data as it is at that moment, and
   * can return `undefined` to write nothing
   */
  static update(accountNumber: ActiveAccountNumber, changes: AccountDataChanges, overrideAll = false) {
    const promise = (this.updates.get(accountNumber) || Promise.resolve())
    .catch(noop)
    .then(() => this.write(accountNumber, changes, overrideAll));
    this.updates.set(accountNumber, promise);
    return promise;
  }

  /**
   * Settles once the updates of the account asked for so far are written
   */
  static async whenUpdated(accountNumber: ActiveAccountNumber) {
    await this.updates.get(accountNumber)?.catch(noop);
  }

  /**
   * Runs `callback` with the write locks of the slots from `upTo` on and any additional slots held, in slot order, once
   * the writes already asked for on those slots have landed. A write made under them goes through `writeUnlocked`:
   * `update` would wait for a lock this holds
   */
  static async withSlotsLocked<T>(upTo: ActiveAccountNumber, callback: () => Promise<T>, additionalSlots: ActiveAccountNumber[] = []): Promise<T> {
    const slots = [...new Set([
      ...ACCOUNT_NUMBERS.filter((accountNumber) => accountNumber >= upTo),
      ...additionalSlots
    ])].sort((a, b) => a - b);
    await Promise.all(slots.map((accountNumber) => this.whenUpdated(accountNumber)));

    const run = (index: number): Promise<T> => index === slots.length ?
      callback() :
      this.withAccountWriteLock(slots[index], () => run(index + 1));
    return run(0);
  }

  private static write(accountNumber: ActiveAccountNumber, changes: AccountDataChanges, overrideAll: boolean) {
    return this.withAccountWriteLock(accountNumber, () => this.writeUnlocked(accountNumber, changes, overrideAll));
  }

  private static async writeUnlocked(
    accountNumber: ActiveAccountNumber,
    changes: AccountDataChanges,
    overrideAll: boolean,
    countAccounts = true
  ) {
    const prevData = this.toAccountData(await sessionStorage.getFresh(`account${accountNumber}`));
    // * Web A's account of the other servers stays as Web A wrote it
    if(this.isForeign(prevData)) {
      return prevData;
    }

    const data = typeof(changes) === 'function' ? changes(prevData) : changes;
    if(!data) {
      return prevData;
    }

    const updatedData = {
      ...(overrideAll ? {} : prevData),
      ...data
    };

    this.fillMissingData(updatedData);

    const stored: StoredAccountSessionData = {...updatedData};

    await sessionStorage.set({
      [`account${accountNumber}`]: stored
    });

    if(accountNumber === 1) {
      await this.updateStorageForLegacy(updatedData);
    }

    await sessionStorage.flush();

    if(countAccounts) {
      (async() => {
        sessionStorage.set({
          number_of_accounts: await this.getTotalAccounts()
        });
      })();
    }

    return updatedData;
  }

  /**
   * The slots from `upTo` on that are this client's, in order. A Web A account of the test servers keeps its slot
   * when accounts shift, so the shift plans only over the others
   */
  static async getOwnSlotsFrom(upTo: ActiveAccountNumber) {
    const slots: ActiveAccountNumber[] = [];
    for(const accountNumber of ACCOUNT_NUMBERS) {
      if(accountNumber >= upTo && !this.isForeign(this.toAccountData(await sessionStorage.getFresh(`account${accountNumber}`)))) {
        slots.push(accountNumber);
      }
    }

    return slots;
  }

  /**
   * Where the accounts of `slots` (see getOwnSlotsFrom, which starts at the account signed out) go when shiftAccounts
   * moves them: each takes the slot before it. The signed-out account has no slot after the shift
   */
  static getSlotMoves(slots: ActiveAccountNumber[]) {
    const moves: Partial<Record<ActiveAccountNumber, ActiveAccountNumber>> = {};
    slots.forEach((slot, index) => {
      if(index) moves[slot] = slots[index - 1];
    });

    return moves;
  }

  /**
   * Where the account in `slot` is once the one in `signedOut` is signed out: where it was, unless it moves down
   */
  static async getSlotAfterSignOut(slot: ActiveAccountNumber, signedOut: ActiveAccountNumber) {
    return this.getSlotMoves(await this.getOwnSlotsFrom(signedOut))[slot] ?? slot;
  }

  /**
   * Whether `accountNumber` still holds the account `userId` (none for a slot without one): Web A may have
   * replaced it since the sign-out began
   */
  static async holds(accountNumber: ActiveAccountNumber, userId?: PeerId, onMismatch?: (actual?: PeerId) => void) {
    const data = await this.get(accountNumber, true);
    if(!this.isForeign(data) && String(data.userId) === String(userId)) return true;
    onMismatch?.(data.userId);
    return false;
  }

  /**
   * Whether a slot other than `accountNumber` holds an account, signed in or Web A's: a full wipe would take it too
   */
  static async hasOtherAccounts(accountNumber: ActiveAccountNumber) {
    for(const otherAccountNumber of ACCOUNT_NUMBERS) {
      if(otherAccountNumber === accountNumber) continue;
      if(this.toAccountData(await sessionStorage.getFresh(`account${otherAccountNumber}`)).userId !== undefined) return true;
    }

    return false;
  }

  /**
   * Whether a Web A account of the test servers is in any slot: a sign-out must then skip the full wipe, and Web A's
   * slots stay where they are (this client's own slots still shift)
   */
  static async hasForeignAccount() {
    for(const accountNumber of ACCOUNT_NUMBERS) {
      if(this.isForeign(this.toAccountData(await sessionStorage.getFresh(`account${accountNumber}`)))) return true;
    }

    return false;
  }

  /**
   * Shifts the accounts of `slots` (see getOwnSlotsFrom) down: each one takes the account of the next slot in the
   * list, and the last one is left empty. With no account left in slot 1, its legacy keys go too: the next start
   * would import them back into it. Runs under withSlotsLocked, which has landed the writes on those slots first
   * @param upTo Account to delete basically
   */
  static async shiftAccounts(upTo: ActiveAccountNumber, slots: ActiveAccountNumber[]) {
    this.shifting = true;

    for(const [index, slot] of slots.entries()) {
      await sessionStorage.delete(`account${slot}`);
      // * read as it is: a fill is a write, which waits for the lock this holds. The count is set once, below: a
      // * background count would fill a slot about to be deleted, and write it back
      const toMove = slots[index + 1] && this.toAccountData(await sessionStorage.get(`account${slots[index + 1]}`));
      toMove?.userId && (await this.writeUnlocked(slot, toMove, true, false));
    }

    if(upTo === 1 && !(await sessionStorage.get('account1'))?.userId) {
      await this.updateStorageForLegacy(null);
    }

    const signedIn = await Promise.all(ACCOUNT_NUMBERS.map(async(accountNumber) => {
      return this.isSignedIn(this.toAccountData(await sessionStorage.get(`account${accountNumber}`)));
    }));
    await sessionStorage.set({number_of_accounts: signedIn.filter(Boolean).length});
    await sessionStorage.flush();
  }

  /**
   * Use `null` when needing to remove the values (e.g. when enabling passcode)
   */
  static async updateStorageForLegacy(accountData: Partial<AccountSessionData> | null) {
    if(accountData !== null && await DeferredIsUsingPasscode.isUsingPasscode()) return; // We can't expose keys if there's a passcode set

    const isRemoval = accountData === null;
    if(isRemoval) accountData = {};

    const obj: Parameters<typeof sessionStorage['set']>[0] = {};
    const toClear: (keyof typeof obj)[] = [];

    const set = <T extends keyof typeof obj>(key: T, value: typeof obj[T]) => {
      if(value) obj[key] = value;
      else toClear.push(key);
    };

    for(let i = 1; i <= 5; i++) {
      const authKeyKey = `dc${i as TrueDcId}_auth_key` as const;
      const serverSaltKey = `dc${i as TrueDcId}_server_salt` as const;

      set(authKeyKey, accountData[authKeyKey]);
      set(serverSaltKey, accountData[serverSaltKey]);
    }

    set('auth_key_fingerprint', accountData['auth_key_fingerprint']);
    set('user_auth', accountData['userId'] && {
      date: tsNow(true),
      id: accountData.userId,
      dcID: accountData.dcId || 0
    });
    set('dc', accountData.dcId);

    if(isRemoval) {
      await Promise.all([
        sessionStorage.set(obj),
        Promise.all(toClear.map((key) => sessionStorage.delete(key)))
      ]);
      return;
    }

    // * these keys are not all encryptable, so the passcode is checked for the whole copy at once
    await writePasscodeStorage(async() => {
      await Promise.all([
        sessionStorage.localStorageProxy('set', obj),
        ...toClear.map((key) => sessionStorage.localStorageProxy('delete', key))
      ]);
    }, async() => {});
  }
}

MOUNT_CLASS_TO.AccountController = AccountController;

export default AccountController;
