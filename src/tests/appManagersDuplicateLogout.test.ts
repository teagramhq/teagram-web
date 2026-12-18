import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({logError: vi.fn(), loadStorages: vi.fn(), createManagers: vi.fn()}));

// * The real AccountController and rootScope run here: the accounts are written to localStorage the way Web A keeps
// * them, and the duplicate's logout goes to the manager the listener picks for the account that signed in again.
vi.mock('@lib/mainWorker/mainMessagePort', () => ({default: {getInstance: () => ({addEventListener: vi.fn(), invokeVoid: vi.fn()})}}));
vi.mock('@appManagers/appStoragesManager', () => ({
  AppStoragesManager: class {
    loadStorages() {
      return mocks.loadStorages();
    }
  }
}));
vi.mock('@appManagers/createManagers', () => ({default: (...args: unknown[]) => mocks.createManagers(...args)}));
vi.mock('@lib/logger', async(importOriginal) => {
  const actual = await importOriginal<typeof import('@lib/logger')>();
  return {
    ...actual,
    logger: (...args: Parameters<typeof actual.logger>) => {
      const log = actual.logger(...args);
      log.error = mocks.logError;
      return log;
    }
  };
});

import '@helpers/peerIdPolyfill';
import deferredPromise from '@helpers/cancellablePromise';
import AccountController from '@lib/accounts/accountController';
import {AppManagersManager} from '@appManagers/appManagersManager';
import rootScope from '@lib/rootScope';

const AUTH_KEY = 'ab'.repeat(256);

// * the raw JSON of a key, written the way Web A keeps it, and the cache of the account slots dropped after it
function writeSlot(key: string, value: unknown) {
  localStorage.setItem(key, JSON.stringify(value));
  window.dispatchEvent(new StorageEvent('storage', {key: null}));
}

beforeEach(() => {
  localStorage.clear();
  window.dispatchEvent(new StorageEvent('storage', {key: null}));
});

describe('a duplicate account signed in again', () => {
  it('retries the real manager creation path after storage fails and crypto has connected', async() => {
    const manager = Object.create(AppManagersManager.prototype) as any;
    manager.managersByAccount = undefined;
    manager.resolveManagerCreation = (managers: unknown) => managers;
    manager.stateManagersByAccount = Object.fromEntries([1, 2, 3, 4].map((accountNumber) => [accountNumber, {
      resetStoragesPromise: {},
      userId: undefined as UserId | undefined
    }]));
    const cryptoReady = deferredPromise<void>();
    manager.threadedSharedWorkers = {crypto: {promise: cryptoReady}};
    cryptoReady.then(() => {
      manager.threadedSharedWorkers.crypto.promise = undefined;
    });

    const storageError = new Error('storage load failed');
    const failedStorageLoad = deferredPromise<unknown>();
    const managers = {appStateManager: {}};
    const pendingSlot3Managers = deferredPromise<typeof managers>();
    mocks.loadStorages.mockReset();
    mocks.loadStorages.mockImplementationOnce(() => failedStorageLoad).mockResolvedValue({});
    mocks.createManagers.mockReset().mockImplementation((_storage, _state, accountNumber) => {
      return accountNumber === 3 ? pendingSlot3Managers : Promise.resolve(managers);
    });

    const firstCreation = manager.getManagersByAccount();
    await vi.waitFor(() => expect(mocks.loadStorages).toHaveBeenCalledTimes(4));
    cryptoReady.resolve();
    await vi.waitFor(() => expect(manager.threadedSharedWorkers.crypto.promise).toBeUndefined());
    await vi.waitFor(() => expect(mocks.createManagers).toHaveBeenCalledTimes(3));
    failedStorageLoad.reject(storageError);

    await expect(firstCreation).rejects.toBe(storageError);
    const retry = manager.getManagersByAccount();
    await vi.waitFor(() => expect(mocks.loadStorages.mock.calls.length).toBeGreaterThanOrEqual(5));
    let retrySettled = false;
    void retry.then(() => {
      retrySettled = true;
    });
    await Promise.resolve();
    expect(retrySettled).toBe(false);
    pendingSlot3Managers.resolve(managers);

    await expect(retry).resolves.toEqual({
      1: managers,
      2: managers,
      3: managers,
      4: managers
    });
    const createdSlots = mocks.createManagers.mock.calls.map(([, , accountNumber]) => accountNumber);
    for(const accountNumber of [1, 2, 3, 4]) {
      expect(createdSlots.filter((createdAccountNumber) => createdAccountNumber === accountNumber)).toHaveLength(1);
    }
  });

  it('clears a rejected manager creation promise so a later request retries', async() => {
    const error = new Error('manager initialization failed');
    const managers = {1: {apiManager: {}}};
    const createManagers = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce(managers);
    const manager = Object.create(AppManagersManager.prototype) as any;
    manager.createManagers = createManagers;

    await expect(manager.getManagersByAccount()).rejects.toBe(error);
    expect(manager.managersByAccount).toBeUndefined();
    await expect(manager.getManagersByAccount()).resolves.toBe(managers);
    expect(createManagers).toHaveBeenCalledTimes(2);
  });

  it('passes the original duplicate slot so the locked shift determines the migration target', async() => {
    // * slot 2 is the duplicate, slot 3 is Web A's, and the original duplicate is in slot 4
    writeSlot('account2', {userId: '9', dcId: 2, dc2_auth_key: AUTH_KEY});
    writeSlot('account3', {userId: '5', isTest: true, dcId: 2, dc2_auth_key: AUTH_KEY});
    writeSlot('account4', {userId: '9', dcId: 2, dc2_auth_key: AUTH_KEY});
    expect(await AccountController.getSlotAfterSignOut(4, 2)).toBe(2);

    const logOut = vi.fn(async() => {});
    const manager = Object.create(AppManagersManager.prototype);
    manager.getManagersByAccount = async() => ({2: {apiManager: {logOut}}});
    manager.start();

    rootScope.dispatchEvent('account_logged_in', {accountNumber: 2, userId: 9, isNewAccount: false} as any);

    await vi.waitFor(() => expect(logOut).toHaveBeenCalledOnce());
    expect(logOut).toHaveBeenCalledWith(4);
  });

  it('logs a failed sign-out of the duplicate account', async() => {
    writeSlot('account2', {userId: '9', dcId: 2});
    writeSlot('account4', {userId: '9', dcId: 2});

    const error = new Error('duplicate sign-out failed');
    const logOut = vi.fn().mockRejectedValue(error);
    const manager = Object.create(AppManagersManager.prototype);
    manager.getManagersByAccount = async() => ({2: {apiManager: {logOut}}});
    manager.start();

    rootScope.dispatchEvent('account_logged_in', {accountNumber: 2, userId: 9, isNewAccount: false} as any);

    await vi.waitFor(() => expect(mocks.logError).toHaveBeenCalledWith('Could not sign out the duplicate account', error));
    expect(logOut).toHaveBeenCalledWith(4);
  });

  it('does not sign out a cached duplicate after its original slot was replaced before the storage event', async() => {
    writeSlot('account1', {userId: '9', dcId: 2});
    await AccountController.getAccounts();
    // * Web A replaced the account, but its storage event has not invalidated the worker cache yet
    localStorage.setItem('account1', JSON.stringify({userId: '8', dcId: 2}));
    localStorage.setItem('account2', JSON.stringify({userId: '9', dcId: 2}));

    const logOut = vi.fn(async() => {});
    const getManagersByAccount = vi.fn(async() => ({2: {apiManager: {logOut}}}));
    const manager = Object.create(AppManagersManager.prototype);
    manager.getManagersByAccount = getManagersByAccount;
    manager.start();

    rootScope.dispatchEvent('account_logged_in', {accountNumber: 2, userId: 9, isNewAccount: false} as any);

    await vi.waitFor(() => expect(getManagersByAccount).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(logOut).not.toHaveBeenCalled();
  });
});
