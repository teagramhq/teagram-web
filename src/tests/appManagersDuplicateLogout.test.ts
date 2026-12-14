import {beforeEach, describe, expect, it, vi} from 'vitest';

// * The real AccountController and rootScope run here: the accounts are written to localStorage the way Web A keeps
// * them, and the duplicate's logout goes to the manager the listener picks for the account that signed in again.
vi.mock('@lib/mainWorker/mainMessagePort', () => ({default: {getInstance: () => ({addEventListener: vi.fn(), invokeVoid: vi.fn()})}}));

import '@helpers/peerIdPolyfill';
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
  it('is logged out to the slot the original moves to, past a Web A account in between', async() => {
    // * slot 1 is the duplicate of slot 3, and slot 2 is a Web A account of the test servers: the shift that a
    // * sign-out of slot 1 makes moves slot 3 to slot 1, not to slot 2
    writeSlot('account1', {userId: '9', dcId: 2, dc2_auth_key: AUTH_KEY});
    writeSlot('account2', {userId: '5', isTest: true, dcId: 2, dc2_auth_key: AUTH_KEY});
    writeSlot('account3', {userId: '9', dcId: 2, dc2_auth_key: AUTH_KEY});

    const logOut = vi.fn(async() => {});
    const manager = Object.create(AppManagersManager.prototype);
    manager.getManagersByAccount = async() => ({1: {apiManager: {logOut}}});
    manager.start();

    rootScope.dispatchEvent('account_logged_in', {accountNumber: 1, userId: 9, isNewAccount: false} as any);

    await vi.waitFor(() => expect(logOut).toHaveBeenCalledOnce());
    expect(logOut).toHaveBeenCalledWith(1);
  });
});
