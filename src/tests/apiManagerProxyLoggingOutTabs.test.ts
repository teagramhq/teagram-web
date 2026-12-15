import {afterEach, expect, test, vi} from 'vitest';
import appNavigationController from '@components/appNavigationController';
import toggleStorages from '@helpers/toggleStorages';
import {CURRENT_ACCOUNT_QUERY_PARAM} from '@lib/accounts/constants';

const mocks = vi.hoisted(() => ({currentAccount: 4}));

// * this tab shows account 4; another tab of the server signs out account 2, and account 4 moves down to slot 2
vi.mock('@lib/accounts/getCurrentAccount', () => ({getCurrentAccount: () => mocks.currentAccount, setCurrentAccount: vi.fn()}));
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

async function resetLogoutState() {
  const proxy = (await import('@lib/apiManagerProxy')).default as any;
  proxy.loggingOutStateKey = {};
  vi.mocked(toggleStorages).mockClear();
  vi.mocked(toggleStorages).mockResolvedValue(undefined);
  return proxy;
}

test('a private tab whose account moved reloads into its new slot when another tab signs out', async() => {
  mocks.currentAccount = 4;
  const proxy = await resetLogoutState();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  vi.spyOn(proxy, 'invokeVoid').mockResolvedValue(undefined);

  // * the other tab's sign-out, as the main broadcast channel delivers it here
  proxy.onLoggingOut({accountNumber: 2, moves: {4: 2}});

  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect((reload.mock.calls[0][0] as URL).searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBe('2');
});

test('the same sign-out arriving from the worker and from the channel reloads the tab once', async() => {
  mocks.currentAccount = 4;
  const proxy = await resetLogoutState();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  vi.spyOn(proxy, 'invokeVoid').mockResolvedValue(undefined);
  const payload = {eventId: 'same-sign-out', accountNumber: 2, moves: {4: 2}};

  proxy.onLoggingOut(payload);
  proxy.onLoggingOut(payload);

  await vi.waitFor(() => expect(toggleStorages).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(reload).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(reload).toHaveBeenCalledOnce();
});

test('two distinct sign-outs queued before reload apply both slot moves', async() => {
  mocks.currentAccount = 3;
  const proxy = await resetLogoutState();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  vi.spyOn(proxy, 'invokeVoid').mockResolvedValue(undefined);

  let finishStorageToggle!: () => void;
  vi.mocked(toggleStorages).mockImplementation(() => new Promise((resolve) => {
    finishStorageToggle = resolve;
  }));

  proxy.onLoggingOut({eventId: 'sign-out-2', accountNumber: 2, moves: {3: 2, 4: 3}});
  proxy.onLoggingOut({eventId: 'sign-out-1', accountNumber: 1, moves: {2: 1, 3: 2}});

  await vi.waitFor(() => expect(toggleStorages).toHaveBeenCalledOnce());
  expect(reload).not.toHaveBeenCalled();
  finishStorageToggle();

  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect((reload.mock.calls[0][0] as URL).searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBeNull();
});
