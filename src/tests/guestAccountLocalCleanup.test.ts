// * The sign-out of a guest slot runs on the real session storage (localStorage here), so a slot holds what the
// * other tab would read there. The databases and caches are stubbed: only which of them are touched is checked.
vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {isUsingPasscode: async() => false, isUsingPasscodeUndeferred: () => false, resolveDeferred: () => {}}}));
// * a write reads the passcode mode from IndexedDB, which this environment has not got: nothing is stored there
vi.mock('@lib/files/idb', () => ({
  default: class {
    public async get(): Promise<undefined> { return undefined; }
  },
  IDB: {closeDatabases: () => {}}
}));

import '@helpers/peerIdPolyfill';
import AccountController from '@lib/accounts/accountController';
import {clearGuestAccountLocalState} from '@lib/guestAccountLocalCleanup';
import {AppStoragesManager} from '@appManagers/appStoragesManager';
import commonStateStorage from '@lib/commonStateStorage';
import EncryptedStorageLayer from '@lib/encryptedStorageLayer';
import CacheStorageController from '@lib/files/cacheStorage';
import {IDB} from '@lib/files/idb';

const AUTH_KEY = 'ab'.repeat(256);

function signedIn(userId: number) {
  return {userId: String(userId), dcId: 2, dc2_auth_key: AUTH_KEY};
}

function dropCache() {
  window.dispatchEvent(new StorageEvent('storage', {key: null}));
}

describe('sign-out of a guest slot', () => {
  let wipedStores: ReturnType<typeof vi.spyOn>;
  let wipedCommonState: ReturnType<typeof vi.spyOn>;
  let shifted: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    localStorage.clear();
    dropCache();
    wipedStores = vi.spyOn(AppStoragesManager, 'clearAllStores').mockResolvedValue(undefined);
    wipedCommonState = vi.spyOn(commonStateStorage, 'clear').mockResolvedValue(undefined);
    vi.spyOn(commonStateStorage, 'get').mockResolvedValue(undefined);
    vi.spyOn(EncryptedStorageLayer, 'getInstance').mockReturnValue({clearLocked: vi.fn().mockResolvedValue(undefined)} as any);
    vi.spyOn(CacheStorageController, 'deleteAllStorages').mockResolvedValue(undefined);
    vi.spyOn(AppStoragesManager, 'clearAllStoresForAccount').mockResolvedValue(undefined);
    shifted = vi.spyOn(AppStoragesManager, 'shiftStorages').mockResolvedValue(undefined);
    vi.spyOn(IDB, 'closeDatabases').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('with only slot 2 signed in, a failed guest in empty slot 1 wipes nothing and slot 2 moves down', async() => {
    await AccountController.update(2, {});
    localStorage.setItem('account2', JSON.stringify(signedIn(2)));

    const moves = await clearGuestAccountLocalState(1);

    expect(wipedStores).not.toHaveBeenCalled();
    expect(wipedCommonState).not.toHaveBeenCalled();
    expect(shifted).toHaveBeenCalledWith([1, 2, 3, 4]);
    expect(moves).toMatchObject({2: 1});
    expect((await AccountController.get(1)).userId).toBe(2);
    expect((await AccountController.get(2)).userId).toBeUndefined();
  });

  test('a slot Web A replaced with a test account while the sign-out waited aborts the shift', async() => {
    localStorage.setItem('account1', JSON.stringify({dcId: 2, dc2_auth_key: AUTH_KEY, userId: '99', isTest: true}));
    localStorage.setItem('account2', JSON.stringify(signedIn(2)));
    localStorage.setItem('account3', JSON.stringify(signedIn(3)));
    localStorage.setItem('account4', JSON.stringify(signedIn(4)));
    dropCache();

    await expect(clearGuestAccountLocalState(1)).rejects.toMatchObject({type: 'GUEST_ACCOUNT_SLOT_CHANGED'});

    expect(shifted).not.toHaveBeenCalled();
    expect(wipedStores).not.toHaveBeenCalled();
    expect((await AccountController.get(2)).userId).toBe(2);
    expect((await AccountController.get(3)).userId).toBe(3);
    expect((await AccountController.get(4)).userId).toBe(4);
  });

  test('a slot Web A takes while the shift waits for pending writes is not shifted before the storage event', async() => {
    localStorage.setItem('account1', JSON.stringify(signedIn(1)));
    localStorage.setItem('account2', JSON.stringify(signedIn(2)));
    dropCache();
    await AccountController.get(1);
    const realWhenUpdated = AccountController.whenUpdated.bind(AccountController);
    let takenOver = false;
    vi.spyOn(AccountController, 'whenUpdated').mockImplementation(async(accountNumber) => {
      if(!takenOver) {
        takenOver = true;
        localStorage.setItem('account1', JSON.stringify({dcId: 2, dc2_auth_key: AUTH_KEY, userId: '99', isTest: true}));
      }
      return realWhenUpdated(accountNumber);
    });

    await expect(clearGuestAccountLocalState(1, {expectedSlotUserId: 1})).rejects.toMatchObject({type: 'GUEST_ACCOUNT_SLOT_CHANGED'});

    expect(shifted).not.toHaveBeenCalled();
    expect((await AccountController.get(1, true)).userId).toBe(99);
    expect((await AccountController.get(2, true)).userId).toBe(2);
  });

  test('a sign-in racing the full wipe writes its account after the stores are cleared', async() => {
    localStorage.setItem('account1', JSON.stringify(signedIn(1)));
    dropCache();

    let startClear!: () => void;
    let finishClear!: () => void;
    const clearStarted = new Promise<void>((resolve) => { startClear = resolve; });
    const clearGate = new Promise<void>((resolve) => { finishClear = resolve; });
    let accountStore: 'old' | 'cleared' | 'new' = 'old';
    vi.spyOn(AppStoragesManager, 'clearAllStores').mockImplementation(async() => {
      startClear();
      await clearGate;
      accountStore = 'cleared';
    });

    const cleanup = clearGuestAccountLocalState(1, {expectedSlotUserId: 1});
    await clearStarted;
    const signIn = AccountController.update(1, {userId: 2, dcId: 2}).then(() => {
      accountStore = 'new';
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const storeDuringWipe = accountStore;
    finishClear();

    await Promise.all([cleanup, signIn]);

    expect(storeDuringWipe).toBe('old');
    expect(accountStore).toBe('new');
    expect((await AccountController.get(1, true)).userId).toBe(2);
  });

  test('holds tells whether a slot still has the account a sign-out began with', async() => {
    localStorage.setItem('account1', JSON.stringify(signedIn(7)));
    dropCache();

    const onMismatch = vi.fn();
    expect(await AccountController.holds(1, 7, onMismatch)).toBe(true);
    expect(onMismatch).not.toHaveBeenCalled();
    expect(await AccountController.holds(1, 8, onMismatch)).toBe(false);
    expect(onMismatch).toHaveBeenCalledExactlyOnceWith(7);

    localStorage.setItem('account1', JSON.stringify({dcId: 2, dc2_auth_key: AUTH_KEY, userId: '7', isTest: true}));
    dropCache();

    expect(await AccountController.holds(1, 7)).toBe(false);
  });
});
