import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  clearAccountStores: vi.fn(async() => {}),
  clearAllStores: vi.fn(async() => {}),
  shiftStorages: vi.fn(async() => {}),
  beginSnapshotShift: vi.fn(async(): Promise<never[]> => []),
  commonClear: vi.fn(async() => {}),
  encryptedClear: vi.fn(async() => {}),
  cacheDeleteAll: vi.fn(async() => {}),
  broadcastEmit: vi.fn()
}));

vi.mock('@appManagers/appStoragesManager', () => ({AppStoragesManager: {
  clearAllStoresForAccount: mocks.clearAccountStores,
  clearAllStores: mocks.clearAllStores,
  shiftStorages: mocks.shiftStorages
}}));
vi.mock('@lib/commonStateStorage', () => ({default: {get: async(): Promise<undefined> => undefined, clear: mocks.commonClear}}));
vi.mock('@lib/encryptedStorageLayer', () => ({default: {getInstance: () => ({clearLocked: mocks.encryptedClear})}}));
vi.mock('@config/databases/state', () => ({getCommonDatabaseState: () => ({})}));
vi.mock('@lib/files/cacheStorage', () => ({default: {deleteAllStorages: mocks.cacheDeleteAll}}));
vi.mock('@lib/files/idb', () => ({
  default: class {
    public async get(): Promise<undefined> { return undefined; }
  },
  IDB: {closeDatabases: vi.fn()}
}));
vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {isUsingPasscode: async() => false, isUsingPasscodeUndeferred: () => false}}));
vi.mock('@lib/passcode/keyHandoff', () => ({saveEncryptionKeyForHandoff: async() => {}}));
vi.mock('@lib/chatPageSnapshot', () => ({
  beginChatPageSnapshotShift: mocks.beginSnapshotShift,
  finishChatPageSnapshotShift: async() => {},
  withPasscodeSnapshotLock: (callback: () => Promise<unknown>) => callback()
}));
vi.mock('@lib/broadcastChannelWrapper', () => ({createBroadcastChannelWrapper: () => ({emit: mocks.broadcastEmit, close: vi.fn()})}));
vi.mock('@lib/guestCredentialBroadcast', () => ({
  notifyGuestCredentialInvalidation: vi.fn(),
  listenForGuestCredentialInvalidation: () => () => {}
}));

import '@helpers/peerIdPolyfill';
import {ApiManager} from '@appManagers/apiManager';
import AccountController from '@lib/accounts/accountController';
import type {ActiveAccountNumber} from '@lib/accounts/types';
import rootScope from '@lib/rootScope';
import {createGuestAccountLifecycle, type GuestServerIdentity} from '@lib/guestAccountLifecycle';
import {saveGuestCredentials} from '@lib/guestCredentialStorage';
import sessionStorage from '@lib/sessionStorage';

const identity: GuestServerIdentity = {
  serverId: `custom-${'a'.repeat(64)}`,
  keyFingerprint: 'b'.repeat(64)
};

function writeSlot(key: string, value: unknown) {
  localStorage.setItem(key, JSON.stringify(value));
  window.dispatchEvent(new StorageEvent('storage', {key: null}));
}

function createManager(accountNumber: ActiveAccountNumber, userId?: number) {
  const manager = Object.create(ApiManager.prototype) as any;
  Object.assign(manager, {
    accountNumber,
    rootScope: {myId: (userId || 0) as any, dispatchEvent: vi.fn()},
    log: {error: vi.fn()},
    appUsersManager: {saveApiUser: vi.fn()},
    appAccountManager: {saveSessionUser: vi.fn()}
  });
  return manager as ApiManager & {rootScope: {dispatchEvent: ReturnType<typeof vi.fn>}};
}

beforeEach(() => {
  localStorage.clear();
  window.dispatchEvent(new StorageEvent('storage', {key: null}));
  vi.clearAllMocks();
});

afterEach(() => vi.restoreAllMocks());

describe('API manager account cleanup', () => {
  it('clears an invalid saved guest through the manager when its slot is empty', async() => {
    const manager = createManager(1);
    const clearInvalidated = vi.spyOn(manager, 'clearInvalidatedGuestAccount');
    await saveGuestCredentials([{
      version: 1,
      serverId: identity.serverId,
      keyFingerprint: identity.keyFingerprint,
      username: `guest_${'a'.repeat(16)}`,
      password: 'P'.repeat(43),
      status: 'committed',
      accountUserId: 42,
      accountNumber: 1
    }]);

    const lifecycle = createGuestAccountLifecycle({
      getServerIdentity: () => identity,
      isServerIdentityCurrent: () => true,
      getCurrentAccountNumber: () => 1,
      getAccountUserId: async(accountNumber) => (await AccountController.get(accountNumber)).userId,
      readCredentials: () => sessionStorage.get('guestCredentials', false),
      writeCredentials: saveGuestCredentials,
      clearInvalidatedAccount: (accountNumber, userId, expectedSlotUserId) =>
        manager.clearInvalidatedGuestAccount(accountNumber, userId, expectedSlotUserId),
      withServerLock: async(_name, callback) => callback(),
      invokeApi: async(method) => {
        if(method === 'auth.sendCode') return {_: 'auth.sentCode', phone_code_hash: 'code-hash'};
        if(method === 'auth.signIn') throw {type: 'SESSION_PASSWORD_NEEDED'};
        throw new Error(`Unexpected API method ${method}`);
      },
      setUser: async() => {},
      updatePasswordSettings: async() => true,
      verifyPassword: async() => true,
      signInWithPassword: async() => { throw {type: 'PASSWORD_HASH_INVALID'}; },
      notifyInvalidation: vi.fn(),
      subscribeInvalidation: () => () => {}
    });

    await expect(lifecycle.reauthenticate()).resolves.toMatchObject({kind: 'unrecoverable'});

    expect(clearInvalidated).toHaveBeenCalledWith(1, 42, undefined);
    expect(await sessionStorage.get('guestCredentials', false)).toBeUndefined();
    expect(await AccountController.get(1, true)).toEqual({});
    expect(mocks.clearAllStores).toHaveBeenCalledOnce();
    expect(mocks.commonClear).toHaveBeenCalledOnce();
    expect(mocks.encryptedClear).toHaveBeenCalledOnce();
    expect(mocks.cacheDeleteAll).toHaveBeenCalledOnce();
  });

  it('clears signed-in guest credentials inside logout cleanup if the selected account changes during the write', async() => {
    writeSlot('account1', {userId: '42', dcId: 2});
    writeSlot('account2', {userId: '43', dcId: 2});
    expect(String((await AccountController.get(1, true)).userId)).toBe('42');
    await sessionStorage.delete('guestCredentials');
    await saveGuestCredentials([
      {
        version: 1,
        serverId: identity.serverId,
        keyFingerprint: identity.keyFingerprint,
        username: `guest_${'a'.repeat(16)}`,
        password: 'P'.repeat(43),
        status: 'committed',
        accountUserId: 42,
        accountNumber: 1
      },
      {
        version: 1,
        serverId: identity.serverId,
        keyFingerprint: identity.keyFingerprint,
        username: `guest_${'b'.repeat(16)}`,
        password: 'Q'.repeat(43),
        status: 'committed',
        accountUserId: 43,
        accountNumber: 2
      }
    ]);

    let selectedAccount: ActiveAccountNumber = 1;
    let finishFlush!: () => void;
    const flushPending = new Promise<void>((resolve) => { finishFlush = resolve; });
    let startCredentialFlush!: () => void;
    const credentialFlushStarted = new Promise<void>((resolve) => { startCredentialFlush = resolve; });
    const flush = sessionStorage.flush.bind(sessionStorage);
    const flushSpy = vi.spyOn(sessionStorage, 'flush').mockImplementation(async() => {
      const records = await sessionStorage.get('guestCredentials', false);
      if(records?.length === 1 && records[0].accountUserId === 43) {
        startCredentialFlush();
        await flushPending;
      }
      await flush();
    });
    const manager = createManager(1, 42);
    const managerLogOut = vi.spyOn(manager, 'logOut');
    const writeCredentials = vi.fn(saveGuestCredentials);
    const lifecycle = createGuestAccountLifecycle({
      getServerIdentity: () => identity,
      isServerIdentityCurrent: () => true,
      getCurrentAccountNumber: () => selectedAccount,
      getAccountUserId: async(accountNumber) => (await AccountController.get(accountNumber)).userId,
      readCredentials: () => sessionStorage.get('guestCredentials', false),
      writeCredentials,
      clearInvalidatedAccount: (accountNumber, userId, expectedSlotUserId) =>
        manager.clearInvalidatedGuestAccount(accountNumber, userId, expectedSlotUserId),
      withServerLock: async(_name, callback) => callback(),
      invokeApi: async() => undefined,
      setUser: async() => {},
      updatePasswordSettings: async() => true,
      verifyPassword: async() => true,
      signInWithPassword: async() => false,
      logOut: async(accountNumber) => {
        if(selectedAccount !== accountNumber) throw new Error('logout target is no longer selected');
        return manager.logOut();
      },
      notifyInvalidation: vi.fn(),
      subscribeInvalidation: () => () => {}
    });

    const forgetting = lifecycle.forget({accountNumber: 1, accountUserId: 42});
    await credentialFlushStarted;
    expect(flushSpy).toHaveBeenCalled();
    expect(managerLogOut).toHaveBeenCalledOnce();
    expect(writeCredentials).not.toHaveBeenCalled();
    selectedAccount = 2;
    finishFlush();

    const result = await forgetting;
    expect(writeCredentials).not.toHaveBeenCalled();
    expect(managerLogOut).toHaveBeenCalledOnce();
    expect(result).toEqual({kind: 'forgotten'});
    expect(await sessionStorage.get('guestCredentials', false)).toMatchObject([
      {accountUserId: 43, username: `guest_${'b'.repeat(16)}`}
    ]);
    expect((await AccountController.get(1, true)).userId).toBe(43);
    expect((await AccountController.get(2, true)).userId).toBeUndefined();
  });

  it('migrates a duplicate to the slot its account actually moves to under the lock', async() => {
    writeSlot('account2', {userId: '9', dcId: 2});
    writeSlot('account3', {userId: '5', isTest: true, dcId: 2});
    writeSlot('account4', {userId: '9', dcId: 2});
    expect(await AccountController.getSlotAfterSignOut(4, 2)).toBe(2);

    // * Web A vacates slot 3 after the predicted destination was read, before the locked shift
    localStorage.removeItem('account3');
    const manager = createManager(2, 9);
    await manager.logOut(4);

    const loggingOut = manager.rootScope.dispatchEvent.mock.calls.find(([event]) => event === 'logging_out');
    expect(loggingOut?.[1]).toMatchObject({accountNumber: 2, migrateTo: 3, moves: {3: 2, 4: 3}});
    expect((await AccountController.get(3, true)).userId).toBe(9);
    expect((await AccountController.get(4, true)).userId).toBeUndefined();
    expect(mocks.shiftStorages).toHaveBeenCalledWith([2, 3, 4]);
  });

  it('does not migrate a duplicate to a replacement account written during auth logout', async() => {
    writeSlot('account2', {userId: '9', dcId: 2, dc2_auth_key: 'ab'.repeat(256)});
    writeSlot('account4', {userId: '9', dcId: 2});
    const manager = createManager(2, 9) as any;
    let finishAuthLogout!: () => void;
    manager.invokeApi = vi.fn(() => new Promise<void>((resolve) => { finishAuthLogout = resolve; }));

    const originalSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: TimerHandler, delay?: number, ...args: any[]) => {
      if(delay === 1e3 && typeof callback === 'function') return 0 as any;
      return originalSetTimeout(callback as any, delay, ...args);
    }) as typeof globalThis.setTimeout);

    const loggingOut = manager.logOut(4);
    await vi.waitFor(() => expect(finishAuthLogout).toBeDefined());
    writeSlot('account4', {userId: '8', dcId: 2});
    finishAuthLogout();
    await loggingOut;

    const event = manager.rootScope.dispatchEvent.mock.calls.find(([name]: [string]) => name === 'logging_out')?.[1];
    expect(event).toEqual({eventId: expect.any(String), accountNumber: 2, moves: {3: 2, 4: 3}});
    expect((await AccountController.get(3, true)).userId).toBe(8);
    expect((await AccountController.get(4, true)).userId).toBeUndefined();
  });

  it('still dispatches and broadcasts sign-out when checking the migration source fails', async() => {
    writeSlot('account2', {userId: '9', dcId: 2});
    writeSlot('account4', {userId: '9', dcId: 2});
    const manager = createManager(2, 9);
    const lookupError = new Error('migration source read failed');
    const holdsCalls: number[] = [];
    vi.spyOn(AccountController, 'holds').mockImplementation(async(accountNumber) => {
      holdsCalls.push(accountNumber);
      if(accountNumber === 4) throw lookupError;
      return true;
    });

    await manager.logOut(4);

    expect(holdsCalls).toContain(4);
    expect(manager.log.error).toHaveBeenCalledWith('failed to verify migration source slot 4 before account cleanup', lookupError);
    const loggingOut = manager.rootScope.dispatchEvent.mock.calls.find(([event]) => event === 'logging_out');
    expect(loggingOut?.[1]).toMatchObject({
      accountNumber: 2,
      migrateTo: undefined,
      moves: {3: 2, 4: 3}
    });
    expect(mocks.broadcastEmit).toHaveBeenCalledWith('logging_out', loggingOut?.[1]);
  });

  it('keeps a duplicate in its original earlier slot when that slot is outside the shift', async() => {
    writeSlot('account1', {userId: '9', dcId: 2});
    writeSlot('account3', {userId: '9', dcId: 2});

    const manager = createManager(3, 9);
    await manager.logOut(1);

    const loggingOut = manager.rootScope.dispatchEvent.mock.calls.find(([event]) => event === 'logging_out');
    expect(loggingOut?.[1]).toMatchObject({accountNumber: 3, migrateTo: 1, moves: {4: 3}});
    expect((await AccountController.get(1, true)).userId).toBe(9);
    expect((await AccountController.get(3, true)).userId).toBeUndefined();
    expect(mocks.shiftStorages).toHaveBeenCalledWith([3, 4]);
  });

  it('clears stale guest credentials and shifts the next signed-in account into an empty slot', async() => {
    writeSlot('account2', {userId: '9', dcId: 2});
    expect((await AccountController.get(1, true)).userId).toBeUndefined();
    expect((await AccountController.get(2, true)).userId).toBe(9);
    await saveGuestCredentials([{
      version: 1,
      serverId: identity.serverId,
      keyFingerprint: identity.keyFingerprint,
      username: `guest_${'a'.repeat(16)}`,
      password: 'P'.repeat(43),
      status: 'committed',
      accountUserId: 42,
      accountNumber: 1
    }]);

    const manager = createManager(1);
    await manager.clearInvalidatedGuestAccount(1, 42, undefined);

    expect(await sessionStorage.get('guestCredentials', false)).toBeUndefined();
    expect((await AccountController.get(1, true)).userId).toBe(9);
    expect((await AccountController.get(2, true)).userId).toBeUndefined();
    expect(mocks.shiftStorages).toHaveBeenCalledWith([1, 2, 3, 4]);
  });

  it('logs a local cleanup failure when the timeout clears before auth logout finishes', async() => {
    writeSlot('account1', {userId: '42', dcId: 2, dc2_auth_key: 'ab'.repeat(256)});
    const manager = createManager(1, 42);
    const cleanupError = new Error('account slot changed');
    vi.spyOn(AccountController, 'whenUpdated').mockRejectedValue(cleanupError);

    let finishAuthLogout!: () => void;
    manager.invokeApi = vi.fn(() => new Promise<void>((resolve) => { finishAuthLogout = resolve; })) as any;

    const originalSetTimeout = globalThis.setTimeout;
    let clearOnTimeout: (() => void) | undefined;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: TimerHandler, delay?: number, ...args: any[]) => {
      if(delay === 1e3 && typeof callback === 'function') {
        clearOnTimeout = () => { void callback(...args); };
        return 0 as any;
      }
      return originalSetTimeout(callback as any, delay, ...args);
    }) as typeof globalThis.setTimeout);

    const loggingOut = manager.logOut();
    await vi.waitFor(() => expect(clearOnTimeout).toBeDefined());
    clearOnTimeout!();
    await vi.waitFor(() => expect(manager.log.error).toHaveBeenCalledWith('failed to clear account locally', cleanupError));

    finishAuthLogout();
    await expect(loggingOut).rejects.toBe(cleanupError);
  });

  it.each(['remote logout', 'local logout'])('does not clear a replacement account after %s waits for snapshots', async(path) => {
    writeSlot('account1', {userId: '42', dcId: 2, dc2_auth_key: 'ab'.repeat(256)});
    const manager = createManager(1, 42) as any;
    manager.invokeApi = vi.fn().mockResolvedValue(undefined);

    let finishSnapshotShift!: (held: never[]) => void;
    mocks.beginSnapshotShift.mockImplementationOnce(() => new Promise((resolve) => {
      finishSnapshotShift = resolve;
    }));

    const loggingOut = path === 'remote logout' ? manager.logOut() : manager.logOutLocally();
    await vi.waitFor(() => expect(finishSnapshotShift).toBeDefined());

    // * another tab replaces the initiating user while the snapshot worker is still holding the shift
    localStorage.setItem('account1', JSON.stringify({userId: '9', dcId: 2, dc2_auth_key: 'cd'.repeat(256)}));
    finishSnapshotShift([]);

    await expect(loggingOut).rejects.toMatchObject({type: 'GUEST_ACCOUNT_SLOT_CHANGED'});
    expect(manager.invokeApi).not.toHaveBeenCalled();
    expect((await AccountController.get(1, true)).userId).toBe(9);
    expect(mocks.shiftStorages).not.toHaveBeenCalled();
    expect(manager.rootScope.dispatchEvent).not.toHaveBeenCalledWith('logging_out', expect.anything());
  });

  it('starts session restore before its guarded account write', async() => {
    writeSlot('account1', {userId: '42', dcId: 2});
    const manager = createManager(1, 42) as any;
    let finishBaseDcId!: (dcId: number) => void;
    manager.getBaseDcId = vi.fn(() => new Promise((resolve) => {
      finishBaseDcId = resolve;
    }));

    const restoring = manager.setUserAuth(42, false, 42, true);
    await vi.waitFor(() => expect(finishBaseDcId).toBeDefined());
    const dispatchedBeforeWrite = manager.rootScope.dispatchEvent.mock.calls.some(([event]: [string]) => event === 'user_auth');

    writeSlot('account1', {userId: '9', dcId: 2, dc2_auth_key: 'cd'.repeat(256)});
    finishBaseDcId(2);

    await expect(restoring).rejects.toMatchObject({type: 'GUEST_ACCOUNT_SLOT_CHANGED'});
    expect(dispatchedBeforeWrite).toBe(true);
    expect((await AccountController.get(1, true)).userId).toBe(9);
    expect((await AccountController.get(1, true)).dc2_auth_key).toBe('cd'.repeat(256));
    expect(manager.appAccountManager.saveSessionUser).not.toHaveBeenCalled();
  });

  it.each([
    ['a replacement production account', {userId: '9', dcId: 2, dc2_auth_key: 'cd'.repeat(256)}],
    ['a replacement foreign account', {userId: '9', isTest: true, dcId: 2, dc2_auth_key: 'cd'.repeat(256)}]
  ])('rejects sign-in when another tab fills Add Account slot with %s', async(_name, replacement) => {
    const manager = createManager(2) as any;
    let finishBaseDcId!: (dcId: number) => void;
    manager.getBaseDcId = vi.fn(() => new Promise((resolve) => {
      finishBaseDcId = resolve;
    }));

    const dispatchEvent = vi.spyOn(rootScope, 'dispatchEvent');
    const signingIn = manager.setUser({_: 'user', id: 42} as any, true);
    await vi.waitFor(() => expect(finishBaseDcId).toBeDefined());
    writeSlot('account2', replacement);
    finishBaseDcId(2);

    await expect(signingIn).rejects.toMatchObject({type: 'GUEST_ACCOUNT_SLOT_CHANGED'});
    expect(manager.rootScope.dispatchEvent).not.toHaveBeenCalledWith('user_auth', expect.anything());
    expect(dispatchEvent).not.toHaveBeenCalledWith('account_logged_in', expect.anything());
    expect((await AccountController.get(2, true)).userId).toBe(9);
    expect((await AccountController.get(2, true)).dc2_auth_key).toBe('cd'.repeat(256));
  });
});
