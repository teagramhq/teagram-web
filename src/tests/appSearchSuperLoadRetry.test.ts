import {describe, expect, it, vi} from 'vitest';
import AppSearchSuper from '@components/appSearchSuper';

vi.mock('@environment/webpSupport', () => ({default: false}));
vi.mock('@lib/apiManagerProxy', () => ({default: {}, apiManagerProxy: {}}));
vi.mock('@lib/appImManager', () => ({default: {}, APP_TABS: {CHAT: 'chat', PROFILE: 'profile'}}));
vi.mock('@components/sidebarLeft', () => ({default: {}}));
vi.mock('@components/sidebarRight', () => ({default: {}}));
vi.mock('@stores/contentSettings', () => ({default: () => ({})}));
vi.mock('@stores/stars', () => ({default: () => () => 0, hasTonTransactions: () => false}));

vi.hoisted(() => {
  class TestIntersectionObserver {
    constructor(_callback: IntersectionObserverCallback) {}
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  Object.assign(globalThis, {
    IntersectionObserver: TestIntersectionObserver,
    matchMedia: (media: string): MediaQueryList => ({
      matches: false,
      media,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false
    }) as MediaQueryList
  });
});

describe('AppSearchSuper initial loading', () => {
  it('retries the real first-load counter request after a transient failure', async() => {
    const error = new Error('counter request failed');
    const getSearchCounters = vi.fn()
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce([]);
    const peerId = {isUser: () => true} as unknown as PeerId;
    const search = Object.assign(Object.create(AppSearchSuper.prototype), {
      searchContext: {peerId},
      mediaTabs: [],
      mediaTabsMap: new Map(),
      counters: {},
      hideEmptyTabs: true,
      firstLoad: true,
      loadFirstTimePromise: undefined,
      loadPromises: {},
      middleware: {get: () => () => true},
      log: vi.fn(),
      managers: {appMessagesManager: {getSearchCounters}},
      canViewSavedDialogs: vi.fn().mockResolvedValue(false),
      canViewSaved: vi.fn().mockResolvedValue(false),
      canViewMembers: vi.fn().mockResolvedValue(false),
      canViewGroups: vi.fn().mockResolvedValue(false),
      canViewStories: vi.fn().mockResolvedValue(false),
      canViewSimilar: vi.fn().mockResolvedValue(false),
      canViewGifts: vi.fn().mockResolvedValue(false),
      getProfileTabsData: vi.fn().mockResolvedValue({}),
      setMainMediaTab: vi.fn(),
      toggleContainerHidden: vi.fn()
    }) as AppSearchSuper;

    await expect(search.load()).rejects.toBe(error);
    await expect(search.load()).resolves.toBeUndefined();

    expect(getSearchCounters).toHaveBeenCalledTimes(2);
  });
});
