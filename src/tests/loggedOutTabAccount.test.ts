// * a tab left on an account whose sign-out shifted the slots lands on the slot that account moved to, which the
// * sign-out's shift decides (Web A's slots can make it more than one down); and a Web A account is never published
// * as the tab's identity
import {afterEach, expect, test, vi} from 'vitest';
import rootScope from '@lib/rootScope';
import appNavigationController from '@components/appNavigationController';
import '@helpers/peerIdPolyfill';

const mocks = vi.hoisted(() => ({currentAccount: 4 as 1 | 2 | 3 | 4}));

vi.mock('@lib/accounts/getCurrentAccount', () => ({getCurrentAccount: () => mocks.currentAccount}));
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
  mocks.currentAccount = 4;
});

async function loggedOut(accountNumber: 1 | 2 | 3 | 4, migrateTo: 1 | 2 | 3 | 4 | undefined, moves?: Partial<Record<1 | 2 | 3 | 4, 1 | 2 | 3 | 4>>) {
  const proxy = (await import('@lib/apiManagerProxy')).default as any;
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  reload.mockClear();
  proxy.onLoggedOut(accountNumber, migrateTo, moves);
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect(reload).toHaveBeenCalledOnce();
  return new URL(String(reload.mock.calls[0][0])).searchParams.get('account');
}

test('a tab on the slot an account moved to reopens on that slot: 4 moves to 2 when 1 signs out', async() => {
  // * slots 1, 2 and 4 are production, 3 is Web A's: the shift moves 2 to 1 and 4 to 2
  mocks.currentAccount = 4;
  expect(await loggedOut(1, undefined, {2: 1, 4: 2})).toBe('2');
});

test('a tab on the account that moved down one reopens on its new slot, which is the first one with no account parameter', async() => {
  mocks.currentAccount = 2;
  expect(await loggedOut(1, undefined, {2: 1, 4: 2})).toBeNull();
});

test('a tab on the account signed out goes to the one it was migrated to, or to the app', async() => {
  mocks.currentAccount = 1;
  expect(await loggedOut(1, 2, {2: 1, 4: 2})).toBe('2');
  mocks.currentAccount = 1;
  expect(await loggedOut(1, undefined, {2: 1, 4: 2})).toBeNull();
});

test('a failed account transition load still follows the moved slot and closes the worker', async() => {
  mocks.currentAccount = 4;
  const proxy = (await import('@lib/apiManagerProxy')).default as any;
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  const closeWorker = vi.spyOn(proxy, 'closeMTProtoWorker').mockImplementation(() => {});
  vi.spyOn(proxy, 'loadAccountTransitionHandlers').mockRejectedValue(new Error('account transition chunk failed'));

  proxy.onLoggedOut(1, undefined, {2: 1, 4: 2});

  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect(new URL(String(reload.mock.calls[0][0])).searchParams.get('account')).toBe('2');
  expect(closeWorker).toHaveBeenCalledOnce();
});

test('a Web A account of the test servers is never published as the identity of the tab', async() => {
  const proxy = (await import('@lib/apiManagerProxy')).default as any;
  const dispatch = vi.spyOn(rootScope, 'dispatchEvent').mockImplementation(() => {});

  await proxy.dispatchUserAuth(false, {userId: 777, isTest: true, dcId: 2});
  expect(dispatch).not.toHaveBeenCalledWith('user_auth', expect.anything());

  await proxy.dispatchUserAuth(false, {userId: 42, dcId: 2});
  expect(dispatch).toHaveBeenCalledWith('user_auth', expect.objectContaining({dcID: 2}));
});
