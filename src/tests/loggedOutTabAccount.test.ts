// * a tab left on an account whose sign-out shifted the slots lands on the slot the shift decides; and a Web A
// * account is never published as the tab's identity
import {afterEach, expect, test, vi} from 'vitest';
import appNavigationController from '@components/appNavigationController';
import '@helpers/peerIdPolyfill';
import {CURRENT_ACCOUNT_QUERY_PARAM} from '@lib/accounts/constants';
import rootScope from '@lib/rootScope';

const mocks = vi.hoisted(() => ({
  currentAccount: 4 as 1 | 2 | 3 | 4,
  pause: (_duration: number) => Promise.resolve()
}));

vi.mock('@lib/accounts/getCurrentAccount', () => ({getCurrentAccount: () => mocks.currentAccount, setCurrentAccount: vi.fn()}));
vi.mock('@helpers/toggleStorages', () => ({default: vi.fn().mockResolvedValue(undefined)}));
vi.mock('@helpers/schedulers/pause', () => ({default: (duration: number) => mocks.pause(duration)}));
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
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(window.history.state, '', '/');
  mocks.currentAccount = 4;
  mocks.pause = () => Promise.resolve();
});

async function loggedOut(initialAccount: 1 | 2 | 3 | 4, payload: {
  eventId: string,
  accountNumber?: 1 | 2 | 3 | 4,
  migrateTo?: 1 | 2 | 3 | 4,
  moves?: Partial<Record<1 | 2 | 3 | 4, 1 | 2 | 3 | 4>>
}) {
  const [accountEvents, apiManagerProxy] = await Promise.all([
    import('@lib/apiManagerProxyAccountEvents'),
    import('@lib/apiManagerProxy')
  ]);
  mocks.currentAccount = initialAccount;
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  accountEvents.handleLoggingOut({}, payload, initialAccount, {
    log: {error: vi.fn()},
    setAuthorized: async() => {},
    terminate: () => undefined,
    unregister: async() => undefined,
    closeWorker: vi.fn(),
    foldLoggingOutEvents: apiManagerProxy.foldLoggingOutEvents
  });
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  return reload.mock.calls[0][0] as URL;
}

test('a tab on the slot an account moved to reopens on that slot', async() => {
  // * slots 1, 2 and 4 are production, 3 is Web A's: the shift moves 2 to 1 and 4 to 2
  expect((await loggedOut(4, {eventId: 'moves-slot-4-to-2', accountNumber: 1, moves: {2: 1, 4: 2}}))
  .searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBe('2');
});

test('a tab moved into the default slot reopens without an account parameter', async() => {
  expect((await loggedOut(2, {eventId: 'moves-slot-2-to-1', accountNumber: 1, moves: {2: 1, 4: 2}}))
  .searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBeNull();
});

test('a signed-out tab reopens on its migrate-to slot', async() => {
  expect((await loggedOut(1, {eventId: 'migrate-slot-1-to-2', accountNumber: 1, migrateTo: 2}))
  .searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBe('2');
});

test('a self sign-out without a migration clears the account parameter', async() => {
  window.history.replaceState(window.history.state, '', `/?${CURRENT_ACCOUNT_QUERY_PARAM}=2&keep=1`);
  window.location.hash = '#open-chat';

  const destination = await loggedOut(2, {eventId: 'sign-out-slot-2', accountNumber: 2});

  expect(destination.searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBeNull();
  expect(destination.hash).toBe('');
});

test('a normal sign-out reloads after three seconds when authorization cleanup hangs', async() => {
  vi.useFakeTimers();
  mocks.pause = (duration) => new Promise<void>((resolve) => {
    setTimeout(resolve, duration);
  });
  const [accountEvents, apiManagerProxy] = await Promise.all([
    import('@lib/apiManagerProxyAccountEvents'),
    import('@lib/apiManagerProxy')
  ]);
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  const setAuthorized = vi.fn(() => new Promise<void>(() => {}));

  accountEvents.handleLoggingOut({}, {eventId: 'hung-authorization-cleanup', accountNumber: 4}, 4, {
    log: {error: vi.fn()},
    setAuthorized,
    terminate: () => undefined,
    unregister: async() => undefined,
    closeWorker: vi.fn(),
    foldLoggingOutEvents: apiManagerProxy.foldLoggingOutEvents
  });

  await vi.advanceTimersByTimeAsync(2999);
  expect(setAuthorized).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(1);
  expect(reload).toHaveBeenCalledOnce();
});

test('a failed normal sign-out reload logs the error and falls back to the app root', async() => {
  const [accountEvents, apiManagerProxy] = await Promise.all([
    import('@lib/apiManagerProxyAccountEvents'),
    import('@lib/apiManagerProxy')
  ]);
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  const log = {error: vi.fn()};
  const closeError = new Error('worker close failed');

  accountEvents.handleLoggingOut({}, {eventId: 'normal-reload-failure', accountNumber: 4}, 4, {
    log,
    setAuthorized: async() => {},
    terminate: () => undefined,
    unregister: async() => undefined,
    closeWorker: () => { throw closeError; },
    foldLoggingOutEvents: apiManagerProxy.foldLoggingOutEvents
  });

  await vi.waitFor(() => expect(log.error).toHaveBeenCalledWith('sign-out reload failed', closeError));
  expect(reload).toHaveBeenCalledOnce();
  expect((reload.mock.calls[0][0] as URL).href).toBe(new URL('/', location.href).href);
});

test('a Web A account of the test servers is never published as the identity of the tab', async() => {
  const proxy = (await import('@lib/apiManagerProxy')).default as any;
  const dispatch = vi.spyOn(rootScope, 'dispatchEvent').mockImplementation(() => {});

  await proxy.dispatchUserAuth(false, {userId: 777, isTest: true, dcId: 2});
  expect(dispatch).not.toHaveBeenCalledWith('user_auth', expect.anything());

  await proxy.dispatchUserAuth(false, {userId: 42, dcId: 2});
  expect(dispatch).toHaveBeenCalledWith('user_auth', expect.objectContaining({dcID: 2}));
});
