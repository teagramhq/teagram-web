// * a Web A account is never published as the tab's identity
import {afterEach, expect, test, vi} from 'vitest';
import rootScope from '@lib/rootScope';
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

test('a Web A account of the test servers is never published as the identity of the tab', async() => {
  const proxy = (await import('@lib/apiManagerProxy')).default as any;
  const dispatch = vi.spyOn(rootScope, 'dispatchEvent').mockImplementation(() => {});

  await proxy.dispatchUserAuth(false, {userId: 777, isTest: true, dcId: 2});
  expect(dispatch).not.toHaveBeenCalledWith('user_auth', expect.anything());

  await proxy.dispatchUserAuth(false, {userId: 42, dcId: 2});
  expect(dispatch).toHaveBeenCalledWith('user_auth', expect.objectContaining({dcID: 2}));
});
