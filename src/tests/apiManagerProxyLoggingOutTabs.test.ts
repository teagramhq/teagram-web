import {afterEach, expect, test, vi} from 'vitest';
import appNavigationController from '@components/appNavigationController';
import {CURRENT_ACCOUNT_QUERY_PARAM} from '@lib/accounts/constants';

// * this tab shows account 4; another tab of the server signs out account 2, and account 4 moves down to slot 2
vi.mock('@lib/accounts/getCurrentAccount', () => ({getCurrentAccount: () => 4, setCurrentAccount: vi.fn()}));
vi.mock('@helpers/toggleStorages', () => ({default: vi.fn().mockResolvedValue(undefined)}));
vi.mock('@lib/telegramMeWebManager', () => ({default: {setAuthorized: vi.fn().mockResolvedValue(undefined)}}));
vi.mock('@lib/webPushApiManager', () => ({default: {unsubscribe: vi.fn().mockResolvedValue(undefined)}}));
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
});

test('a private tab whose account moved reloads into its new slot when another tab signs out', async() => {
  const proxy = (await import('@lib/apiManagerProxy')).default as any;
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  vi.spyOn(proxy, 'invokeVoid').mockResolvedValue(undefined);

  proxy.loggingOutHandled = false;
  // * the other tab's sign-out, as the main broadcast channel delivers it here
  proxy.onLoggingOut({accountNumber: 2, moves: {4: 2}});

  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect((reload.mock.calls[0][0] as URL).searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBe('2');
});

test('the same sign-out arriving from the worker and from the channel reloads the tab once', async() => {
  const proxy = (await import('@lib/apiManagerProxy')).default as any;
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  vi.spyOn(proxy, 'invokeVoid').mockResolvedValue(undefined);
  const payload = {accountNumber: 2, moves: {4: 2}};
  proxy.loggingOutHandled = false;

  proxy.onLoggingOut(payload);
  proxy.onLoggingOut(payload);

  await vi.waitFor(() => expect(reload).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(reload).toHaveBeenCalledOnce();
});
