import {afterEach, expect, test, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  resetLoadedURLCache: vi.fn(),
  resetPeers: vi.fn(),
  resetHistoryStorages: vi.fn(),
  iterateHistoryStorages: vi.fn()
}));

vi.mock('@helpers/dom/loadedUrlCache', () => ({resetLoadedURLCache: mocks.resetLoadedURLCache}));
vi.mock('@stores/peers', async(importOriginal) => ({
  ...await importOriginal<typeof import('@stores/peers')>(),
  resetPeers: mocks.resetPeers
}));
vi.mock('@stores/historyStorages', async(importOriginal) => ({
  ...await importOriginal<typeof import('@stores/historyStorages')>(),
  _resetHistoryStorages: mocks.resetHistoryStorages,
  _iterateHistoryStorages: mocks.iterateHistoryStorages
}));
vi.mock('@lib/singleInstance', () => ({default: {}}));
vi.mock('@lib/webPushApiManager', () => ({default: {}}));

import {resetAccountMirrors} from '@lib/apiManagerProxyAccountEvents';

afterEach(() => vi.clearAllMocks());

test('resets account caches without walking their entries', () => {
  const proxy: any = {
    appConfig: {cached: true},
    mirrors: {
      avatars: {peer: {small: 'blob:old-avatar'}},
      messages: {old: []},
      groupedMessages: {old: []},
      peers: {old: {}},
      availableReactions: []
    },
    clearHistoryStorage: vi.fn()
  };

  resetAccountMirrors(proxy);

  expect(mocks.resetLoadedURLCache).toHaveBeenCalledOnce();
  expect(proxy.mirrors.avatars).toEqual({});
  expect(proxy.mirrors.messages).toEqual({});
  expect(proxy.mirrors.groupedMessages).toEqual({});
  expect(proxy.mirrors.peers).toEqual({});
  expect(proxy.mirrors.availableReactions).toBeUndefined();
  expect(proxy.appConfig).toBeUndefined();
  expect(mocks.resetPeers).toHaveBeenCalledOnce();
  expect(mocks.resetHistoryStorages).toHaveBeenCalledOnce();
  expect(mocks.iterateHistoryStorages).not.toHaveBeenCalled();
  expect(proxy.clearHistoryStorage).not.toHaveBeenCalled();
});
