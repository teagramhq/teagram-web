import {beforeAll, describe, expect, it, vi} from 'vitest';
import AppSearchSuper from '@components/appSearchSuper';
import {FOLDER_ID_ARCHIVE} from '@appManagers/constants';
import appDialogsManager from '@lib/appDialogsManager';
import I18n from '@lib/langPack';
import rootScope from '@lib/rootScope';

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

describe('AppSearchSuper archive search failures', () => {
  beforeAll(async() => {
    vi.spyOn(rootScope, 'dispatchEvent').mockImplementation((() => {}) as any);
    await I18n.loadLocalLangPackAndApply();
  });

  const searchArchive = async(searchFolderDialogs: () => Promise<unknown>) => {
    const container = document.createElement('div');
    container.classList.add('hide');
    const list = document.createElement('div');
    const group = {
      container,
      list,
      autonomous: true,
      clear: vi.fn(() => {
        container.classList.add('hide');
        list.replaceChildren();
      }),
      setActive: vi.fn(() => container.classList.remove('hide')),
      toggle: vi.fn(() => list.childElementCount ? group.setActive() : group.clear())
    };
    const search = Object.assign(Object.create(AppSearchSuper.prototype), {
      searchContext: {query: 'needle', folderId: FOLDER_ID_ARCHIVE},
      tabs: {inputMessagesFilterEmpty: document.createElement('div')},
      searchGroups: {contacts: group},
      middleware: {get: () => () => true},
      managers: {
        dialogsStorage: {searchFolderDialogs},
        appPeersManager: {
          getPeer: vi.fn().mockResolvedValue({}),
          getPeerUsername: vi.fn().mockResolvedValue('archive-user')
        },
        appUsersManager: {getUser: vi.fn().mockResolvedValue(undefined)}
      },
      log: {error: vi.fn()}
    }) as AppSearchSuper;

    await (search as any).loadChats();
    return {group, search, searchFolderDialogs};
  };

  it('shows retry when an incomplete search has no cached matches', async() => {
    const {group} = await searchArchive(vi.fn().mockResolvedValue({peerIds: [], incomplete: true}));

    expect(group.container.classList.contains('hide')).toBe(false);
    expect(group.list.querySelector('[role="alert"] button')?.textContent).toBe('Try again');
  });

  it('shows retry when archive search rejects before finding matches', async() => {
    const {group} = await searchArchive(vi.fn().mockRejectedValue(new Error('search failed')));

    expect(group.container.classList.contains('hide')).toBe(false);
    expect(group.list.querySelector('[role="alert"] button')?.textContent).toBe('Try again');
  });

  it('retries an incomplete archive search and renders matches when it completes', async() => {
    const peerId = 101 as PeerId;
    const searchFolderDialogs = vi.fn()
    .mockResolvedValueOnce({peerIds: [], incomplete: true})
    .mockResolvedValueOnce({peerIds: [peerId], incomplete: false});
    const addDialogNew = vi.spyOn(appDialogsManager, 'addDialogNew').mockImplementation(((options: any) => {
      const row = document.createElement('div');
      row.className = 'chatlist-chat';
      row.dataset.peerId = String(options.peerId);
      options.container.append(row);
      return {dom: {lastMessageSpan: document.createElement('span')}} as any;
    }) as any);

    try {
      const {group} = await searchArchive(searchFolderDialogs);
      const retryButton = group.list.querySelector<HTMLButtonElement>('[role="alert"] button')!;

      retryButton.click();

      await vi.waitFor(() => {
        expect(searchFolderDialogs).toHaveBeenCalledTimes(2);
        expect(group.list.querySelector('[role="alert"]')).toBeNull();
        expect(group.list.querySelector('.chatlist-chat')?.getAttribute('data-peer-id')).toBe('101');
      });
      expect(addDialogNew).toHaveBeenCalledWith(expect.objectContaining({peerId}));
    } finally {
      addDialogNew.mockRestore();
    }
  });

  it('hides the empty archive results group after a retry completes without matches', async() => {
    const searchFolderDialogs = vi.fn()
    .mockResolvedValueOnce({peerIds: [], incomplete: true})
    .mockResolvedValueOnce({peerIds: [], incomplete: false});
    const {group} = await searchArchive(searchFolderDialogs);
    const retryButton = group.list.querySelector<HTMLButtonElement>('[role="alert"] button')!;

    retryButton.click();

    await vi.waitFor(() => {
      expect(searchFolderDialogs).toHaveBeenCalledTimes(2);
      expect(group.list.querySelector('[role="alert"]')).toBeNull();
    });
    expect(group.container.classList.contains('hide')).toBe(true);
    expect(group.list.childElementCount).toBe(0);
  });

  it('re-enables archive search retry after the retry request fails', async() => {
    const searchFolderDialogs = vi.fn()
    .mockResolvedValueOnce({peerIds: [], incomplete: true})
    .mockRejectedValueOnce(new Error('retry failed'));
    const {group} = await searchArchive(searchFolderDialogs);
    const retryButton = group.list.querySelector<HTMLButtonElement>('[role="alert"] button')!;

    retryButton.click();

    await vi.waitFor(() => expect(searchFolderDialogs).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(retryButton.disabled).toBe(false));
    expect(group.list.querySelector('[role="alert"]')).not.toBeNull();
  });
});
