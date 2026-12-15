import {afterEach, expect, test, vi} from 'vitest';
import AccountController from '@lib/accounts/accountController';
import {setCurrentAccount} from '@lib/accounts/getCurrentAccount';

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
