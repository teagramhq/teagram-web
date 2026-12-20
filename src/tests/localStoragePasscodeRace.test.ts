import {afterEach, beforeAll, beforeEach, expect, test, vi} from 'vitest';
import {IDBKeyRange, indexedDB} from 'fake-indexeddb';

import {getCommonDatabaseState} from '@config/databases/state';
import AccountController from '@lib/accounts/accountController';
import IDBStorage from '@lib/files/idb';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import EncryptionKeyStore from '@lib/passcode/keyStore';
import LocalStorageController from '@lib/localStorage';
import sessionStorage from '@lib/sessionStorage';

const KEY = {id: 0x2b} as any as CryptoKey;

vi.mock('@config/modes', () => ({default: {test: false}}));
vi.mock('@lib/crypto/cryptoMessagePort', () => ({
  default: {
    invokeCryptoNew: async({method, args}: any) => {
      const {key, data, encryptedData} = args[0];
      const id: number = key?.id ?? 0;
      const bytes = new Uint8Array(method === 'aes-local-encrypt' ? data : encryptedData);
      return bytes.map((byte) => byte ^ id);
    }
  }
}));

async function setPersistedPasscodeMode(enabled: boolean, recoveryPending = false) {
  const commonStorage = new IDBStorage(getCommonDatabaseState(), 'session');
  await commonStorage.save('settings', {passcode: {enabled}});
  if(enabled || recoveryPending) await commonStorage.save('passcode', {recoveryPending});
  else await commonStorage.delete('passcode');
}

beforeAll(() => {
  (globalThis as any).indexedDB = indexedDB;
  (globalThis as any).IDBKeyRange = IDBKeyRange;
  (globalThis as any).Uint8Array = new TextEncoder().encode('').constructor;
});

beforeEach(async() => {
  localStorage.clear();
  DeferredIsUsingPasscode.resolveDeferred(false);
  EncryptionKeyStore.save(undefined);
  await setPersistedPasscodeMode(false);
  Object.defineProperty(navigator, 'locks', {configurable: true, value: {
    request: async(_name: string, callback: () => Promise<unknown>) => callback()
  }});
});

afterEach(() => {
  delete (navigator as any).locks;
  vi.resetModules();
});

test('account removal rejects when the browser cannot delete the plaintext slot', async() => {
  await sessionStorage.set({account4: {dc2_auth_key: 'original'}});
  const failure = new Error('removal denied');
  const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw failure; });
  try {
    await expect(AccountController.shiftAccounts(4)).rejects.toBe(failure);
    await expect(sessionStorage.getFresh('account4')).resolves.toEqual({dc2_auth_key: 'original'});
    await expect(sessionStorage.delete('dc2_auth_key')).rejects.toBe(failure);
  } finally {
    remove.mockRestore();
  }
});

test.each(['account2', 'dc2_auth_key', 'user_auth'] as const)('rejects malformed plaintext %s on cached and fresh read paths', async(key) => {
  localStorage.setItem(key, '{broken');
  await expect(sessionStorage.get(key)).rejects.toThrow(`Could not parse local storage value for ${key}`);
  await expect(sessionStorage.getFresh(key)).rejects.toThrow(`Could not parse local storage value for ${key}`);
});

test('a partial account update preserves malformed credentials for recovery', async() => {
  localStorage.setItem('account2', '{broken');
  await expect(AccountController.update(2, {dcId: 2})).rejects.toThrow('Could not parse local storage value for account2');
  expect(localStorage.getItem('account2')).toBe('{broken');
});

test('a stale worker cannot save account and legacy auth values after passcode setup', async() => {
  type SessionStorage = {account1?: {dc2_auth_key: string}, dc2_auth_key?: string};
  const staleWorker = new LocalStorageController<SessionStorage>(['account1']);
  await staleWorker.set({
    account1: {dc2_auth_key: 'before-setup-account'},
    dc2_auth_key: 'before-setup-legacy'
  });

  vi.resetModules();
  const {default: currentPasscodeState} = await import('@lib/passcode/deferredIsUsingPasscode');
  const {default: currentKeyStore} = await import('@lib/passcode/keyStore');
  const {default: EncryptedStorageLayer} = await import('@lib/encryptedStorageLayer');
  currentPasscodeState.resolveDeferred(true);
  currentKeyStore.save(KEY);
  await setPersistedPasscodeMode(false, true);

  const {getCommonDatabaseState: getCurrentCommonDatabaseState} = await import('@config/databases/state');
  const encryptedStorage = EncryptedStorageLayer.getInstance(
    getCurrentCommonDatabaseState(),
    'localStorage__encrypted' as any
  );
  await encryptedStorage.ensureLoaded();
  await encryptedStorage.save(
    ['account1', 'dc2_auth_key'],
    [{dc2_auth_key: 'before-setup-account'}, 'before-setup-legacy']
  );
  await encryptedStorage.flush();

  // Passcode setup's final plaintext scan has removed the legacy values.
  for(const key of ['account1', 'dc2_auth_key']) {
    const storedKey = Array.from({length: localStorage.length}, (_, index) => localStorage.key(index))
    .find((candidate) => candidate?.endsWith(key));
    if(storedKey) localStorage.removeItem(storedKey);
  }

  await AccountController.updateStorageForLegacy({dc2_auth_key: 'after-setup-legacy'});
  await expect(staleWorker.set({
    account1: {dc2_auth_key: 'after-setup-account'},
    dc2_auth_key: 'after-setup-legacy'
  })).rejects.toThrow(/passcode|encrypted|key/i);

  const remainingKeys = Array.from({length: localStorage.length}, (_, index) => localStorage.key(index));
  expect(remainingKeys.some((key) => key?.endsWith('account1') || key?.endsWith('dc2_auth_key'))).toBe(false);
  expect(await encryptedStorage.get(['account1', 'dc2_auth_key'])).toEqual([
    {dc2_auth_key: 'before-setup-account'},
    'before-setup-legacy'
  ]);
});
