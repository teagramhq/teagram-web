import {afterEach, expect, test, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  forgetLoadedURL: vi.fn(),
  resetPeers: vi.fn(),
  iterateHistoryStorages: vi.fn()
}));

vi.mock('@helpers/dom/loadedUrlCache', () => ({forgetLoadedURL: mocks.forgetLoadedURL}));
vi.mock('@stores/peers', async(importOriginal) => ({
  ...await importOriginal<typeof import('@stores/peers')>(),
  resetPeers: mocks.resetPeers
}));
vi.mock('@stores/historyStorages', async(importOriginal) => ({
  ...await importOriginal<typeof import('@stores/historyStorages')>(),
  _iterateHistoryStorages: mocks.iterateHistoryStorages
}));
vi.mock('@lib/singleInstance', () => ({default: {}}));
vi.mock('@lib/webPushApiManager', () => ({default: {}}));

import {resetAccountMirrors} from '@lib/apiManagerProxyAccountEvents';

afterEach(() => vi.clearAllMocks());

test('clears previous account mirrors and loaded avatar URLs', () => {
  const historyStorage = {history: {slices: [] as unknown[]}};
  const setHistoryStorage = vi.fn();
  const historyValue = [historyStorage, setHistoryStorage];
  mocks.iterateHistoryStorages.mockImplementation((callback) => callback('history-key', historyValue));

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

  expect(mocks.forgetLoadedURL).toHaveBeenCalledWith('blob:old-avatar');
  expect(proxy.mirrors.avatars).toEqual({});
  expect(proxy.mirrors.messages).toEqual({});
  expect(proxy.mirrors.groupedMessages).toEqual({});
  expect(proxy.mirrors.peers).toEqual({});
  expect(proxy.mirrors.availableReactions).toBeUndefined();
  expect(proxy.appConfig).toBeUndefined();
  expect(mocks.resetPeers).toHaveBeenCalledOnce();
  expect(proxy.clearHistoryStorage).toHaveBeenCalledWith('history-key', historyValue, true);
});
