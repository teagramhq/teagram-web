import {afterEach, expect, test, vi} from 'vitest';
import appNavigationController from '@components/appNavigationController';
import '@helpers/peerIdPolyfill';
import AccountController from '@lib/accounts/accountController';
import {setCurrentAccount} from '@lib/accounts/getCurrentAccount';
import rootScope from '@lib/rootScope';

vi.mock('@lib/accounts/getCurrentAccount', () => ({getCurrentAccount: () => 1, setCurrentAccount: vi.fn(), setAccountSwitchingTo: vi.fn()}));
vi.mock('@environment/webpSupport', () => ({default: true}));
vi.mock('@helpers/setWorkerProxy', () => ({makeWorkerURL: (url: string) => new URL(url, location.href)}));
vi.mock('@components/animationIntersector', () => ({default: {}}));
vi.stubGlobal('IntersectionObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
});
vi.stubGlobal('Worker', class Worker extends EventTarget {
  postMessage() {}
  terminate() {}
});
vi.stubGlobal('fetch', () => new Promise(() => {}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(setCurrentAccount).mockClear();
});

test('the proxy refuses a replaced notification slot before switching or reloading', async() => {
  const proxy = (await import('@lib/apiManagerProxy')).default;
  vi.spyOn(AccountController, 'get').mockResolvedValue({userId: (300).toPeerId()});
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  const invoke = vi.spyOn(proxy, 'invoke').mockResolvedValue(200 as any);
  await expect(proxy.switchAccount(2, 200)).resolves.toBe('stale');
  expect(invoke).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
  expect(setCurrentAccount).not.toHaveBeenCalled();
});

// * the menu of accounts was opened while the slot still held this client's account; by the click Web A has
// * taken it, or the sign-out emptied it
test.each([
  ['a Web A account of the test servers', {userId: 9, isTest: true}],
  ['an empty slot', {}]
])('switching to %s from a stale menu entry never makes it current', async(_name, accountData) => {
  const proxy = (await import('@lib/apiManagerProxy')).default as any;
  vi.spyOn(AccountController, 'get').mockResolvedValue(accountData as any);
  const tabAccount = vi.fn();
  proxy.serviceMessagePort = {invokeVoid: tabAccount};
  const updateTabState = vi.spyOn(proxy, 'updateTabState').mockImplementation(() => {});

  await expect(proxy.switchAccount(2)).rejects.toMatchObject({type: 'ACCOUNT_NOT_SIGNED_IN'});

  expect(setCurrentAccount).not.toHaveBeenCalled();
  expect(tabAccount).not.toHaveBeenCalled();
  expect(updateTabState).not.toHaveBeenCalled();
});

test('switching ignores a cached production account after Web A takes the slot before its storage event', async() => {
  localStorage.clear();
  window.dispatchEvent(new StorageEvent('storage', {key: null}));
  localStorage.setItem('account2', JSON.stringify({userId: '42', dcId: 2}));
  window.dispatchEvent(new StorageEvent('storage', {key: null}));
  expect((await AccountController.get(2)).userId).toBe(42);

  // * Web A has written its account, but the storage event has not arrived to invalidate the cache
  localStorage.setItem('account2', JSON.stringify({userId: '9', isTest: true, dcId: 2}));

  const proxy = (await import('@lib/apiManagerProxy')).default as any;
  const tabAccount = vi.fn();
  proxy.serviceMessagePort = {invokeVoid: tabAccount};
  const updateTabState = vi.spyOn(proxy, 'updateTabState').mockImplementation(() => {});
  await expect(proxy.switchAccount(2)).rejects.toMatchObject({type: 'ACCOUNT_NOT_SIGNED_IN'});

  expect(setCurrentAccount).not.toHaveBeenCalled();
  expect(tabAccount).not.toHaveBeenCalled();
  expect(updateTabState).not.toHaveBeenCalled();
});

test('a worker account mismatch reloads before publishing the new tab account', async() => {
  localStorage.clear();
  window.dispatchEvent(new StorageEvent('storage', {key: null}));
  localStorage.setItem('account2', JSON.stringify({userId: '42', dcId: 2}));
  window.dispatchEvent(new StorageEvent('storage', {key: null}));
  expect((await AccountController.get(2)).userId).toBe(42);
  // * Web A replaces the production user before this tab receives its storage event
  localStorage.setItem('account2', JSON.stringify({userId: '9', dcId: 2}));

  const proxy = (await import('@lib/apiManagerProxy')).default as any;
  const previousMyId = rootScope.myId;
  rootScope.myId = 42 as any;
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  const invoke = vi.spyOn(proxy, 'invoke').mockResolvedValue(42 as any);
  const invokeVoid = vi.spyOn(proxy, 'invokeVoid').mockResolvedValue(undefined);
  const tabAccount = vi.fn();
  proxy.serviceMessagePort = {invokeVoid: tabAccount};
  proxy.closeMTProtoWorker = vi.fn();
  const updateTabState = vi.spyOn(proxy, 'updateTabState').mockImplementation(() => {});

  try {
    await proxy.switchAccount(2);

    expect(invoke).toHaveBeenCalledWith('getAccountUserId', {accountNumber: 2});
    expect(reload).toHaveBeenCalledOnce();
    expect((reload.mock.calls[0][0] as URL).searchParams.get('account')).toBe('2');
    expect(invokeVoid).toHaveBeenCalledWith('terminate', undefined);
    expect(tabAccount).not.toHaveBeenCalled();
    expect(updateTabState).not.toHaveBeenCalled();
    expect(setCurrentAccount).not.toHaveBeenCalled();
  } finally {
    rootScope.myId = previousMyId;
  }
});

test('refreshes the worker user id when the current account authenticates after hello', async() => {
  const proxy = (await import('@lib/apiManagerProxy')).default as any;
  const previousMyId = rootScope.myId;
  rootScope.myId = undefined as any;
  const tabAccount = vi.fn();
  proxy.serviceMessagePort = {invokeVoid: tabAccount};

  try {
    (proxy as any).sendCurrentTabAccount();
    expect(tabAccount).toHaveBeenLastCalledWith('tabAccount', {accountNumber: 1, userId: undefined});

    rootScope.dispatchEvent('user_auth', {
      dcID: 2,
      date: 0,
      id: (200).toPeerId(false)
    });

    expect(tabAccount).toHaveBeenLastCalledWith('tabAccount', {accountNumber: 1, userId: 200});
    expect(tabAccount).toHaveBeenCalledTimes(2);
    expect(setCurrentAccount).not.toHaveBeenCalled();
  } finally {
    rootScope.myId = previousMyId;
  }
});
