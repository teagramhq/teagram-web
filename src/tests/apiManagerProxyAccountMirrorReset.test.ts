import {afterEach, expect, test, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  resetLoadedURLCache: vi.fn(),
  resetPeers: vi.fn()
}));

vi.mock('@helpers/dom/loadedUrlCache', () => ({resetLoadedURLCache: mocks.resetLoadedURLCache}));
vi.mock('@stores/peers', async(importOriginal) => ({
  ...await importOriginal<typeof import('@stores/peers')>(),
  resetPeers: mocks.resetPeers
}));
vi.mock('@lib/singleInstance', () => ({default: {}}));
vi.mock('@lib/webPushApiManager', () => ({default: {}}));

import {resetAccountMirrors} from '@lib/apiManagerProxyAccountEvents';
import type {HistoryStorageKey} from '@appManagers/appMessagesManager';
import {_resetHistoryStorages, _useHistoryStorage} from '@stores/historyStorages';

afterEach(() => {
  _resetHistoryStorages();
  vi.clearAllMocks();
});

test('resets account caches and clears held history stores before dropping their cache', () => {
  const historyKey = 'history_1' as HistoryStorageKey;
  const [historyStorage, setHistoryStorage] = _useHistoryStorage(historyKey);
  const history = historyStorage.history!;
  history.insertSlice([9, 8, 7]);
  setHistoryStorage({
    count: 3,
    _maxId: 9,
    maxOutId: 8,
    replyMarkup: {} as any,
    readMaxId: 9,
    readOutboxMaxId: 8,
    triedToReadMaxId: 7
  });

  const proxy: any = {
    appConfig: {cached: true},
    mirrors: {
      avatars: {peer: {small: 'blob:old-avatar'}},
      messages: {old: []},
      groupedMessages: {old: []},
      peers: {old: {}},
      availableReactions: []
    }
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
  expect(historyStorage.history).toBe(history);
  expect(history.slices).toHaveLength(1);
  expect([...history.first]).toEqual([]);
  expect(historyStorage.count).toBeNull();
  expect(historyStorage._maxId).toBeUndefined();
  expect(historyStorage.maxOutId).toBeUndefined();
  expect(historyStorage.replyMarkup).toBeUndefined();
  expect(historyStorage.readMaxId).toBeUndefined();
  expect(historyStorage.readOutboxMaxId).toBeUndefined();
  expect(historyStorage.triedToReadMaxId).toBeUndefined();
  expect(_useHistoryStorage(historyKey)[0]).not.toBe(historyStorage);
});
