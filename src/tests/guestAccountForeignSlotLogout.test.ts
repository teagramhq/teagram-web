import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

// * The real AccountController runs here, so the foreign slot is detected from what localStorage holds, the way Web A
// * writes it. Only the stores a logout would clear are replaced, to see whether they are cleared.
const mocks = vi.hoisted(() => ({
  clearAccountStores: vi.fn(async() => {}),
  clearAllStores: vi.fn(async() => {}),
  shiftStorages: vi.fn(async() => {}),
  commonClear: vi.fn(async() => {}),
  encryptedClear: vi.fn(async() => {}),
  cacheDeleteAll: vi.fn(async() => {}),
  closeDatabases: vi.fn(),
  isUsingPasscode: vi.fn(async() => false),
  saveEncryptionKey: vi.fn(async() => {})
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
  IDB: {closeDatabases: mocks.closeDatabases}
}));
vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {isUsingPasscode: mocks.isUsingPasscode, isUsingPasscodeUndeferred: () => false}}));
vi.mock('@lib/passcode/keyHandoff', () => ({saveEncryptionKeyForHandoff: mocks.saveEncryptionKey}));

import '@helpers/peerIdPolyfill';
import AccountController from '@lib/accounts/accountController';
import {clearInvalidatedGuestAccount} from '@lib/guestAccountLocalCleanup';
import * as guestCredentialStorage from '@lib/guestCredentialStorage';

const AUTH_KEY = 'ab'.repeat(256);

// * the raw JSON of a key, written the way Web A keeps it, and the cache of the account slots dropped after it
function writeSlot(key: string, value: unknown) {
  localStorage.setItem(key, JSON.stringify(value));
  window.dispatchEvent(new StorageEvent('storage', {key: null}));
}

beforeEach(() => {
  localStorage.clear();
  window.dispatchEvent(new StorageEvent('storage', {key: null}));
  vi.clearAllMocks();
  mocks.isUsingPasscode.mockResolvedValue(false);
});

afterEach(() => vi.restoreAllMocks());

describe('the last sign-out with a Web A account of the test servers in another slot', () => {
  it('detects the foreign slot from the stored data, and keeps every shared store', async() => {
    writeSlot('account1', {userId: '42', dcId: 2, dc2_auth_key: AUTH_KEY});
    writeSlot('account2', {userId: '5', isTest: true, dcId: 2, dc2_auth_key: AUTH_KEY});
    expect(await AccountController.hasForeignAccount()).toBe(true);
    const clearCredentials = vi.spyOn(guestCredentialStorage, 'clearGuestCredentialsForAccount').mockResolvedValue(undefined);

    const moves = await clearInvalidatedGuestAccount(1, 42, 42);

    // * the shift moves slot 3 to 1 and slot 4 to 3, and the slot 2 Web A account is not in the moves
    expect(moves).toEqual({3: 1, 4: 3});
    // * no full wipe: the sessions, the common and encrypted stores and the caches of slot 2 stay
    expect(mocks.clearAllStores).not.toHaveBeenCalled();
    expect(mocks.commonClear).not.toHaveBeenCalled();
    expect(mocks.encryptedClear).not.toHaveBeenCalled();
    expect(mocks.cacheDeleteAll).not.toHaveBeenCalled();
    expect(mocks.clearAccountStores).not.toHaveBeenCalled();
    // * the slots that are this client's from slot 1 on are shifted (slot 2 is Web A's and stays), the foreign account is still where Web A wrote it
    expect(mocks.shiftStorages).toHaveBeenCalledWith([1, 3, 4]);
    expect(localStorage.getItem('account1')).toBeNull();
    expect(JSON.parse(localStorage.getItem('account2')!)).toMatchObject({userId: '5', isTest: true});
    clearCredentials.mockRestore();
  });

  it('wipes the shared stores when no foreign slot is stored, so the guard is what keeps them', async() => {
    writeSlot('account1', {userId: '42', dcId: 2, dc2_auth_key: AUTH_KEY});
    expect(await AccountController.hasForeignAccount()).toBe(false);
    const clearCredentials = vi.spyOn(guestCredentialStorage, 'clearGuestCredentialsForAccount').mockResolvedValue(undefined);

    await clearInvalidatedGuestAccount(1, 42, 42);

    expect(mocks.clearAllStores).toHaveBeenCalledOnce();
    expect(mocks.commonClear).toHaveBeenCalledOnce();
    expect(mocks.encryptedClear).toHaveBeenCalledOnce();
    expect(mocks.cacheDeleteAll).toHaveBeenCalledOnce();
    clearCredentials.mockRestore();
  });

  it('only lets one concurrent sign-out clear account 1 while account 2 is still signed in', async() => {
    writeSlot('account1', {userId: '42', dcId: 2, dc2_auth_key: AUTH_KEY});
    writeSlot('account2', {userId: '9', dcId: 2, dc2_auth_key: AUTH_KEY});
    const clearCredentials = vi.spyOn(guestCredentialStorage, 'clearGuestCredentialsForAccount').mockResolvedValue(undefined);

    const results = await Promise.allSettled([
      clearInvalidatedGuestAccount(1, 42, 42),
      clearInvalidatedGuestAccount(1, 42, 42)
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(clearCredentials).toHaveBeenCalledOnce();
    expect(mocks.shiftStorages).toHaveBeenCalledOnce();
    expect(mocks.clearAllStores).not.toHaveBeenCalled();
    expect(mocks.commonClear).not.toHaveBeenCalled();
    expect(mocks.encryptedClear).not.toHaveBeenCalled();
    expect(mocks.cacheDeleteAll).not.toHaveBeenCalled();
    expect((await AccountController.get(1, true)).userId).toBe(9);
    expect((await AccountController.get(2, true)).userId).toBeUndefined();
  });
});
