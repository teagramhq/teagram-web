import {afterEach, describe, expect, it, vi} from 'vitest';

import '@helpers/peerIdPolyfill';
import {ApiManager} from '@appManagers/apiManager';
import AccountController from '@lib/accounts/accountController';
import rootScope from '@lib/rootScope';
import sessionStorage from '@lib/sessionStorage';

afterEach(() => vi.restoreAllMocks());

describe('account reauthorization', () => {
  it('detects a user ID in another account slot', async() => {
    vi.spyOn(AccountController, 'get').mockImplementation(async(accountNumber) => ({
      userId: accountNumber === 2 ? 17 : 22
    }) as any);

    await expect(AccountController.hasUserIdInOtherAccounts(1, 17 as any)).resolves.toBe(true);
    await expect(AccountController.hasUserIdInOtherAccounts(1, 99 as any)).resolves.toBe(false);
  });

  it('persists the new-account marker through reauthorization', async() => {
    const accountData: Record<string, any> = {userId: 42, dcId: 2, newAccountUserId: 42};
    vi.spyOn(rootScope, 'dispatchEvent').mockImplementation(() => undefined as any);
    vi.spyOn(sessionStorage, 'get').mockImplementation(async(key: any) => {
      return key === 'account2' ? structuredClone(accountData) : undefined as any;
    });
    vi.spyOn(sessionStorage, 'getFresh').mockImplementation(async(key: any) => {
      return key === 'account2' ? structuredClone(accountData) : undefined as any;
    });
    vi.spyOn(sessionStorage, 'set').mockImplementation(async(data: any) => {
      if(data.account2) Object.assign(accountData, structuredClone(data.account2));
    });
    vi.spyOn(sessionStorage, 'flush').mockResolvedValue(undefined);
    vi.spyOn(AccountController, 'getTotalAccounts').mockResolvedValue(1);

    const manager = Object.create(ApiManager.prototype) as ApiManager;
    Object.assign(manager, {
      accountNumber: 2,
      baseDcId: 2,
      rootScope: {myId: 42, dispatchEvent: vi.fn()},
      appUsersManager: {saveApiUser: vi.fn()},
      appAccountManager: {saveSessionUser: vi.fn()}
    });

    await manager.setUserAuth({id: 42, dcID: 2, date: 2} as any);

    expect(accountData.newAccountUserId).toBe(42);
  });

  it('treats the null peer ID as an empty slot owner during sign-in', async() => {
    const accountData: Record<string, any> = {dcId: 2};
    const dispatchEvent = vi.fn();
    vi.spyOn(sessionStorage, 'get').mockImplementation(async(key: any) => {
      return key === 'account2' ? structuredClone(accountData) : undefined as any;
    });
    vi.spyOn(sessionStorage, 'getFresh').mockImplementation(async(key: any) => {
      return key === 'account2' ? structuredClone(accountData) : undefined as any;
    });
    vi.spyOn(sessionStorage, 'set').mockImplementation(async(data: any) => {
      if(data.account2) Object.assign(accountData, structuredClone(data.account2));
    });
    vi.spyOn(sessionStorage, 'flush').mockResolvedValue(undefined);
    vi.spyOn(AccountController, 'getTotalAccounts').mockResolvedValue(1);

    const manager = Object.create(ApiManager.prototype) as ApiManager;
    Object.assign(manager, {
      accountNumber: 2,
      baseDcId: 2,
      rootScope: {myId: 0, dispatchEvent},
      appAccountManager: {saveSessionUser: vi.fn()}
    });

    await manager.setUserAuth({id: 42, dcID: 2, date: 1} as any, true);

    expect(accountData.userId).toBe(42);
    expect(accountData.newAccountUserId).toBe(42);
    expect(dispatchEvent).toHaveBeenCalledWith('user_auth', expect.objectContaining({id: 42}));
  });

  it('passes the new-account status into auth persistence', async() => {
    const dispatchEvent = vi.spyOn(rootScope, 'dispatchEvent').mockImplementation(() => undefined as any);
    vi.spyOn(AccountController, 'get').mockResolvedValue({newAccountUserId: 42} as any);
    const manager = Object.create(ApiManager.prototype) as ApiManager;
    Object.assign(manager, {
      accountNumber: 2,
      appUsersManager: {saveApiUser: vi.fn()}
    });
    const setUserAuth = vi.spyOn(manager, 'setUserAuth').mockResolvedValue(undefined);

    await manager.setUser({_: 'user', id: 42} as any, true);
    await manager.setUser({_: 'user', id: 42} as any);

    expect(setUserAuth).toHaveBeenCalledWith(42, true);
    expect(setUserAuth).toHaveBeenCalledWith(42, false);
    expect(dispatchEvent).toHaveBeenLastCalledWith('account_logged_in', {
      accountNumber: 2,
      userId: 42,
      isNewAccount: true
    });
  });
});
