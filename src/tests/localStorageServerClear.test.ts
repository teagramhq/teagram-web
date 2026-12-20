import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@config/modes', () => ({default: {test: false}}));

import LocalStorageController from '@lib/localStorage';

beforeEach(() => {
  localStorage.clear();
  delete (globalThis as any).__TEAGRAM_ACTIVE_SERVER_ID__;
});

describe('default server localStorage cleanup', () => {
  it('warns and returns undefined for malformed JSON instead of the raw string', async() => {
    const storage = new LocalStorageController<Record<string, unknown>>();
    const warn = vi.spyOn((storage as any).log, 'warn');
    await storage.localStorageProxy('set', {settings: {theme: 'night'}});
    const storageKey = Array.from({length: localStorage.length}, (_, index) => localStorage.key(index))
    .find((key) => key?.endsWith('settings'));
    expect(storageKey).toBeTruthy();
    localStorage.setItem(storageKey!, '{broken');

    await expect(storage.localStorageProxy('get', 'settings', false)).resolves.toBeUndefined();
    await expect(storage.localStorageProxy('get', 'settings')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith('could not parse local storage value', 'settings', expect.any(SyntaxError));
  });

  it('does not cache malformed JSON while restoring a changed value', async() => {
    const storage = new LocalStorageController<Record<string, unknown>>();
    const warn = vi.spyOn((storage as any).log, 'warn');
    await storage.localStorageProxy('set', {settings: {theme: 'night'}});
    const storageKey = Array.from({length: localStorage.length}, (_, index) => localStorage.key(index))
    .find((key) => key?.endsWith('settings'));
    expect(storageKey).toBeTruthy();
    localStorage.setItem(storageKey!, '{broken');

    await expect(storage.localStorageProxy(
      'restoreIfValueMatches',
      'settings',
      {present: true, value: {theme: 'other'}},
      {present: true, value: {theme: 'night'}}
    )).resolves.toBe(false);

    expect(Object.prototype.hasOwnProperty.call((storage as any).storage.cache, 'settings')).toBe(false);
    expect(warn).toHaveBeenCalledWith('could not parse local storage value', 'settings', expect.any(SyntaxError));
  });

  it('preserves local storage parse failures as causes for strict reads and conditional deletes', async() => {
    const storage = new LocalStorageController<Record<string, unknown>>();
    await storage.localStorageProxy('set', {settings: {theme: 'night'}});
    const storageKey = Array.from({length: localStorage.length}, (_, index) => localStorage.key(index))
    .find((key) => key?.endsWith('settings'));
    expect(storageKey).toBeTruthy();
    localStorage.setItem(storageKey!, '{broken');

    await expect(storage.localStorageProxy('getStrict', 'settings')).rejects.toMatchObject({
      message: 'Could not parse local storage value for settings',
      cause: expect.any(SyntaxError)
    });
    await expect(storage.localStorageProxy('deleteIfValueMatches', 'settings', {theme: 'night'})).rejects.toMatchObject({
      message: 'Could not parse local storage value for settings',
      cause: expect.any(SyntaxError)
    });
  });

  it('preserves custom server account, auth, and passcode values', async() => {
    const customServerPrefix = `teagram-custom-${'a'.repeat(64)}:`;
    localStorage.setItem(customServerPrefix + 'dc2_auth_key', JSON.stringify('custom-auth-key'));
    localStorage.setItem(customServerPrefix + 'account1', JSON.stringify({id: 'custom-account'}));
    localStorage.setItem(customServerPrefix + 'passcode', JSON.stringify('custom-passcode'));
    localStorage.setItem('dc2_auth_key', JSON.stringify('default-auth-key'));

    const storage = new LocalStorageController<Record<string, unknown>>();
    await storage.localStorageProxy('clear');

    expect(localStorage.getItem(customServerPrefix + 'dc2_auth_key')).toBe(JSON.stringify('custom-auth-key'));
    expect(localStorage.getItem(customServerPrefix + 'account1')).toBe(JSON.stringify({id: 'custom-account'}));
    expect(localStorage.getItem(customServerPrefix + 'passcode')).toBe(JSON.stringify('custom-passcode'));
    expect(localStorage.getItem('dc2_auth_key')).toBeNull();
  });

  it('propagates a browser localStorage clear failure', async() => {
    const storage = new LocalStorageController<Record<string, unknown>>();
    (storage as any).storage.prefix = '';
    const failure = new Error('injected browser clear failure');
    vi.stubGlobal('localStorage', {
      length: 0,
      key: vi.fn(() => null),
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(() => {
        throw failure;
      })
    });

    try {
      expect(() => (storage as any).storage.clear()).toThrow(failure);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('swallows normal delete failures and exposes strict delete failures', async() => {
    const storage = new LocalStorageController<Record<string, unknown>>();
    const failure = new Error('injected browser delete failure');
    const removeItem = vi.fn(() => {
      throw failure;
    });
    const logError = vi.spyOn((storage as any).log, 'error');
    vi.stubGlobal('localStorage', {
      length: 0,
      key: vi.fn(() => null),
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem,
      clear: vi.fn()
    });

    try {
      await expect(storage.localStorageProxy('delete', 'key')).resolves.toBeUndefined();
      expect(logError).toHaveBeenCalledWith('local storage delete error', failure, 'key');
      await expect(storage.localStorageProxy('deleteStrict', 'key')).rejects.toBe(failure);
      expect(removeItem).toHaveBeenCalledTimes(2);
      expect(logError).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('invalidates a cached key in another storage instance when its browser storage event arrives', async() => {
    type GuestStorage = {guestCredentials?: {username: string, password: string}[]};
    const firstTabStorage = new LocalStorageController<GuestStorage>();
    const secondTabStorage = new LocalStorageController<GuestStorage>();
    const savedCredentials = [{username: 'guest_saved', password: 'secret'}];

    await firstTabStorage.set({guestCredentials: savedCredentials});
    await secondTabStorage.get('guestCredentials', false);
    const storageKey = Array.from({length: localStorage.length}, (_, index) => localStorage.key(index))
    .find((key) => key?.endsWith('guestCredentials'));
    expect(storageKey).toBeTruthy();

    expect(await firstTabStorage.get('guestCredentials')).toEqual(savedCredentials);
    await secondTabStorage.delete('guestCredentials');
    expect(await firstTabStorage.get('guestCredentials')).toEqual(savedCredentials);
    expect(await firstTabStorage.get('guestCredentials', false)).toBeUndefined();

    window.dispatchEvent(new StorageEvent('storage', {
      key: 'guest-credential-lifecycle-clear.v1',
      oldValue: null,
      newValue: 'invalidation',
      storageArea: localStorage
    }));

    expect(await firstTabStorage.get('guestCredentials')).toBeUndefined();
  });

  it('refreshes a cached account value from storage without writing it back', async() => {
    type AccountStorage = {account1?: {dc2_auth_key: string}};
    const firstTabStorage = new LocalStorageController<AccountStorage>();
    const secondTabStorage = new LocalStorageController<AccountStorage>();
    const oldAccount = {dc2_auth_key: 'old-auth-key'};
    const newAccount = {dc2_auth_key: 'new-auth-key'};

    await firstTabStorage.set({account1: oldAccount});
    await secondTabStorage.set({account1: newAccount});

    await expect(firstTabStorage.get('account1')).resolves.toEqual(oldAccount);
    await expect(firstTabStorage.getFresh('account1')).resolves.toEqual(newAccount);
    await expect(firstTabStorage.get('account1')).resolves.toEqual(newAccount);
    expect(localStorage.getItem('account1')).toBe(JSON.stringify(newAccount));
  });
});
