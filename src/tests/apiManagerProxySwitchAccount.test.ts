import {afterEach, expect, test, vi} from 'vitest';
import AccountController from '@lib/accounts/accountController';
import {setCurrentAccount} from '@lib/accounts/getCurrentAccount';

vi.mock('@lib/accounts/getCurrentAccount', () => ({getCurrentAccount: () => 1, setCurrentAccount: vi.fn()}));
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
