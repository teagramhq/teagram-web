import {afterEach, describe, expect, it, vi} from 'vitest';
import {toastNew} from '@components/toast';
import {replaceHistoryTab} from '@components/sidebarRight/tabs/sharedMediaTabHelpers';
import AppSharedMediaTab from '@components/sidebarRight/tabs/sharedMediaTab';
import {SliderSuperTab} from '@components/slider';
import {
  openSharedMediaTabIfNeeded,
  openStoryAlbumTab,
  openThenPrepareSharedMediaTab,
  prepareSharedMediaTabForSearch
} from '@components/sidebarRight/tabs/sharedMediaTabHelpers';
import {
  bindSearchInputFocus,
  createSearchInitResult,
  createSearchLoadErrorHandler,
  replaySearchQuery
} from '@components/sidebarLeft/searchLoading';
import type {SearchActions} from '@components/sidebarLeft/searchLoading';

vi.mock('@components/slider', () => {
  class SliderSuperTab {
    public init(..._args: any[]): any {}
    public slider: any;

    public async open(...args: any[]) {
      if(this.init) {
        const result = this.init(...args);
        this.init = null as any;
        if(result instanceof Promise) await result;
      }

      this.slider?.selectTab(this);
    }

    public onOpenAfterTimeout() {}
    public onCloseAfterTimeout() {}
  }

  return {default: class SidebarSlider {}, SliderSuperTab};
});
vi.mock('@lib/rootScope', () => ({default: {myId: 1}}));
vi.mock('@lib/solidjs/hotReloadGuardProvider', () => ({default: vi.fn()}));
vi.mock('@components/solidJsTabs/promiseCollector', () => ({PromiseCollector: {createHelper: vi.fn()}}));
vi.mock('@components/solidJsTabs/superTabProvider', () => ({SuperTabProvider: vi.fn()}));
vi.mock('@components/toast', () => ({toastNew: vi.fn()}));
vi.mock('solid-js/web', () => ({render: vi.fn()}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  document.body.replaceChildren();
});

describe('sidebar search loading', () => {
  it('opens on focus and replays input typed while the search chunk loads', async() => {
    const input = document.createElement('input');
    document.body.append(input);

    const replayedQuery = vi.fn();
    const open = vi.fn();
    let finishImport!: () => void;
    const importPending = new Promise<void>((resolve) => finishImport = resolve);
    const actions: SearchActions = {
      open,
      openWithPeerId: vi.fn(),
      openWithArchive: vi.fn(),
      close: vi.fn()
    };
    const loadSearch = vi.fn(() => importPending.then(() => {
      replaySearchQuery(input.value, replayedQuery);
      return actions;
    }));
    const search = createSearchInitResult(loadSearch, vi.fn());

    bindSearchInputFocus(input, () => search);
    input.focus();

    expect(loadSearch).toHaveBeenCalledOnce();

    input.value = 'album query';
    input.dispatchEvent(new Event('input', {bubbles: true}));
    finishImport();

    await vi.waitFor(() => expect(open).toHaveBeenCalledWith(false));
    expect(replayedQuery).toHaveBeenCalledWith('album query');
  });

  it.each(['open', 'openWithPeerId', 'openWithArchive', 'close'] as const)(
    'reports a failed search import from %s', async(action) => {
      const error = new Error('chunk unavailable');
      const logError = vi.fn();
      const showError = vi.fn();
      const onLoadError = createSearchLoadErrorHandler(logError, showError);
      const search = createSearchInitResult(() => Promise.reject(error), onLoadError);

      if(action === 'open') search.open(false);
      else if(action === 'openWithPeerId') search.openWithPeerId(1 as PeerId);
      else if(action === 'openWithArchive') search.openWithArchive();
      else search.close();

      await vi.waitFor(() => expect(logError).toHaveBeenCalledWith(error));
      expect(showError).toHaveBeenCalledOnce();
    }
  );

  it('retries loading search when input changes after a failed import', async() => {
    const input = document.createElement('input');
    document.body.append(input);

    const error = new Error('chunk unavailable');
    const showError = vi.fn();
    const open = vi.fn();
    const actions: SearchActions = {
      open,
      openWithPeerId: vi.fn(),
      openWithArchive: vi.fn(),
      close: vi.fn()
    };
    const loadSearch = vi.fn()
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce(actions);
    const search = createSearchInitResult(loadSearch, createSearchLoadErrorHandler(vi.fn(), showError));

    bindSearchInputFocus(input, () => search);
    input.focus();

    await vi.waitFor(() => expect(showError).toHaveBeenCalledOnce());
    input.value = 'retry query';
    input.dispatchEvent(new Event('input', {bubbles: true}));

    await vi.waitFor(() => expect(open).toHaveBeenCalledWith(false));
    expect(loadSearch).toHaveBeenCalledTimes(2);
  });

  it('prepares repeat story and gift links after tab init is consumed', async() => {
    const events: string[] = [];
    const setQuery = vi.fn(() => events.push('peer-query'));
    const storiesSetAlbum = vi.fn((albumId) => events.push(`album-${albumId}`));
    const setFilters = vi.fn(({chosenCollection}) => events.push(`collection-${chosenCollection}`));
    const tab = Object.assign(Object.create(AppSharedMediaTab.prototype), {
      slider: {selectTab: vi.fn()},
      init: null,
      peerId: 1 as PeerId,
      _preparedContext: {peerId: 1 as PeerId, threadId: undefined},
      peerChanged: false,
      _impl: {setQuery},
      _renderPromise: Promise.resolve(),
      searchSuper: {storiesSetAlbum, stargiftsActions: {setFilters}},
      open: vi.fn(),
      loadSidebarMedia: vi.fn(async() => { events.push('load'); }),
      setSearchTab: vi.fn((type: string) => events.push(`tab-${type}`))
    }) as AppSharedMediaTab;
    tab.open = vi.fn(async() => {
      await tab.ensureRendered();
      events.push('open');
    });
    await openStoryAlbumTab(
      async() => {},
      tab,
      42
    );
    await openStoryAlbumTab(async() => {}, tab, 43);
    await prepareSharedMediaTabForSearch(async() => {}, tab, 'gifts', (searchSuper) => {
      searchSuper.stargiftsActions?.setFilters({chosenCollection: 101});
    });
    await prepareSharedMediaTabForSearch(async() => {}, tab, 'gifts', (searchSuper) => {
      searchSuper.stargiftsActions?.setFilters({chosenCollection: 102});
    });

    expect(tab.open).toHaveBeenCalledTimes(4);
    expect(tab.setSearchTab).toHaveBeenNthCalledWith(1, 'stories');
    expect(tab.setSearchTab).toHaveBeenNthCalledWith(2, 'stories');
    expect(tab.setSearchTab).toHaveBeenNthCalledWith(3, 'gifts');
    expect(tab.setSearchTab).toHaveBeenNthCalledWith(4, 'gifts');
    expect(storiesSetAlbum).toHaveBeenNthCalledWith(1, 42);
    expect(storiesSetAlbum).toHaveBeenNthCalledWith(2, 43);
    expect(setFilters).toHaveBeenNthCalledWith(1, {chosenCollection: 101});
    expect(setFilters).toHaveBeenNthCalledWith(2, {chosenCollection: 102});
    expect(events).toEqual([
      'peer-query', 'open', 'tab-stories', 'load', 'album-42',
      'open', 'tab-stories', 'load', 'album-43',
      'open', 'tab-gifts', 'load', 'collection-101',
      'open', 'tab-gifts', 'load', 'collection-102'
    ]);
  });

  it.each(['stories', 'gifts'] as const)(
    'waits for profile and %s actions before applying a cold link', async(type) => {
      const events: string[] = [];
      let finishProfile!: () => void;
      let finishActions!: () => void;
      const profilePending = new Promise<void>((resolve) => finishProfile = resolve);
      const actionsPending = new Promise<void>((resolve) => finishActions = resolve);
      let storyAction: ((albumId: number) => void) | undefined;
      let giftActions: {setFilters: (filters: {chosenCollection: number}) => void} | undefined;
      let selectedType: string | undefined;
      let isPrepared = false;
      const searchSuper = {
        get storiesSetAlbum() {
          return storyAction;
        },
        get stargiftsActions() {
          return giftActions;
        }
      };
      const tab = {
        get isPrepared() {
          return isPrepared;
        },
        ensureRendered: vi.fn(async() => { events.push('render'); }),
        open: vi.fn(async() => {
          events.push('open-start');
          await profilePending;
          isPrepared = true;
          events.push('profile-ready');
        }),
        setSearchTab: vi.fn((nextType: string) => {
          selectedType = nextType;
          events.push(`select-${nextType}`);
        }),
        loadSidebarMedia: vi.fn(async() => {
          events.push(`load-${selectedType}`);
          await actionsPending;
          storyAction = vi.fn(() => { events.push('story-link'); });
          giftActions = {setFilters: vi.fn(() => { events.push('gift-link'); })};
          events.push('actions-ready');
        }),
        searchSuper
      } as unknown as AppSharedMediaTab;
      const toggleSidebar = vi.fn(async() => { events.push('toggle'); });
      const operation = type === 'stories'
        ? openStoryAlbumTab(toggleSidebar, tab, 42)
        : prepareSharedMediaTabForSearch(toggleSidebar, tab, 'gifts', (search) => {
          search.stargiftsActions?.setFilters({chosenCollection: 101});
        });
      const result: Promise<unknown> = operation.then((): undefined => undefined, (error: unknown): unknown => error);

      await vi.waitFor(() => expect(toggleSidebar).toHaveBeenCalledOnce());
      await Promise.resolve();
      await Promise.resolve();
      expect(tab.open).toHaveBeenCalledOnce();
      expect(tab.setSearchTab).not.toHaveBeenCalled();

      finishProfile();
      await vi.waitFor(() => expect(tab.loadSidebarMedia).toHaveBeenCalledOnce());
      expect(events).not.toContain('story-link');
      expect(events).not.toContain('gift-link');

      finishActions();
      await expect(result).resolves.toBeUndefined();
      expect(events).toEqual([
        'toggle', 'open-start', 'profile-ready', `select-${type}`, `load-${type}`,
        'actions-ready', type === 'stories' ? 'story-link' : 'gift-link'
      ]);
    }
  );

  it.each(['profile', 'media'] as const)(
    'retries failed %s preparation before applying the gift filter', async(failureStage) => {
      vi.spyOn(SliderSuperTab.prototype, 'open').mockImplementation(async function(this: SliderSuperTab) {
        this.init = null;
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const setFilters = vi.fn();
      let profileFailurePending = failureStage === 'profile';
      let mediaFailurePending = failureStage === 'media';
      const tabRef: {current?: AppSharedMediaTab} = {};
      const fillProfileElements = vi.fn(async() => {
        const tab = tabRef.current;
        if(!tab) return;
        if(!tab.peerChanged) return;
        tab.peerChanged = false;
        if(profileFailurePending) {
          profileFailurePending = false;
          throw new Error('profile request failed');
        }
        return () => {};
      });
      const loadSidebarMedia = vi.fn(async() => {
        if(mediaFailurePending) {
          mediaFailurePending = false;
          throw new Error('media request failed');
        }
      });
      const tab = Object.assign(Object.create(AppSharedMediaTab.prototype), {
        peerId: 1 as PeerId,
        threadId: 1,
        peerChanged: true,
        fillProfileElements,
        loadSidebarMedia,
        setSearchTab: vi.fn(),
        searchSuper: {stargiftsActions: {setFilters}}
      }) as AppSharedMediaTab;
      tabRef.current = tab;
      const open = vi.spyOn(tab, 'open');

      await prepareSharedMediaTabForSearch(async() => {}, tab, 'gifts', (search) => {
        search.stargiftsActions?.setFilters({chosenCollection: 101});
      });

      expect(open).toHaveBeenCalledTimes(2);
      expect(fillProfileElements).toHaveBeenCalledTimes(2);
      expect(tab.isPrepared).toBe(true);
      expect(tab.setSearchTab).toHaveBeenCalledWith('gifts');
      expect(loadSidebarMedia).toHaveBeenCalledTimes(failureStage === 'profile' ? 2 : 3);
      expect(setFilters).toHaveBeenCalledWith({chosenCollection: 101});
      expect(toastNew).not.toHaveBeenCalled();
    }
  );

  it('shows an error when link preparation still fails after retry', async() => {
    const storiesSetAlbum = vi.fn();
    const tab = {
      isPrepared: false,
      open: vi.fn().mockResolvedValue(undefined),
      setSearchTab: vi.fn(),
      loadSidebarMedia: vi.fn().mockResolvedValue(undefined),
      searchSuper: {storiesSetAlbum}
    } as unknown as AppSharedMediaTab;

    await openStoryAlbumTab(async() => {}, tab, 42);

    expect(tab.open).toHaveBeenCalledTimes(2);
    expect(tab.setSearchTab).not.toHaveBeenCalled();
    expect(storiesSetAlbum).not.toHaveBeenCalled();
    expect(toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
  });

  it('reopens a shared-media tab after hiding while profile preparation is incomplete', async() => {
    let attempts = 0;
    let isPrepared = false;
    const open = vi.fn(async(): Promise<void> => {
      attempts++;
      if(attempts > 1) isPrepared = true;
    });
    const tab = {
      get isPrepared() {
        return isPrepared;
      },
      open,
      openFromSidebarToggle: open
    };
    const historyTabIds = [tab];

    await openSharedMediaTabIfNeeded(true, historyTabIds, tab);
    await openSharedMediaTabIfNeeded(false, historyTabIds, tab);
    expect(open).toHaveBeenCalledOnce();
    expect(tab.isPrepared).toBe(false);

    await openSharedMediaTabIfNeeded(true, historyTabIds, tab);
    expect(open).toHaveBeenCalledTimes(2);
    expect(tab.isPrepared).toBe(true);
  });

  it('reselects a reopened profile without covering a concurrently opened statistics tab', async() => {
    const history: unknown[] = [];
    const slider = {
      selectTab: vi.fn((tab: unknown) => {
        if(history[history.length - 1] !== tab) history.push(tab);
      })
    };

    let finishMediaRender!: () => void;
    const mediaRender = new Promise<void>((resolve) => finishMediaRender = resolve);
    const sharedMediaTab = Object.assign(Object.create(AppSharedMediaTab.prototype), {
      slider,
      peerId: 1 as PeerId,
      threadId: 0,
      peerChanged: false,
      init: () => mediaRender,
      fillProfileElements: vi.fn().mockResolvedValue(() => {}),
      loadSidebarMedia: vi.fn().mockResolvedValue(undefined)
    }) as AppSharedMediaTab;

    let finishOtherInit!: () => void;
    const otherInit = new Promise<void>((resolve) => finishOtherInit = resolve);
    const statisticsTab = Object.assign(Object.create(SliderSuperTab.prototype), {
      slider,
      init: () => otherInit
    }) as SliderSuperTab;

    const statisticsOpening = statisticsTab.open();
    const firstProfileOpening = openSharedMediaTabIfNeeded(true, history, sharedMediaTab);

    history.pop(); // Escape closes the selected profile before its render finishes.
    expect(history).toEqual([]);
    const reopenedProfile = openSharedMediaTabIfNeeded(true, history, sharedMediaTab);
    expect(history).toEqual([sharedMediaTab]);

    finishOtherInit();
    await statisticsOpening;
    finishMediaRender();
    await Promise.all([firstProfileOpening, reopenedProfile]);

    expect(history).toEqual([sharedMediaTab, statisticsTab]);
  });

  it.each(['stories', 'gifts'] as const)(
    'reuses the existing shared-media history entry for a %s link before a chat switch', async(type) => {
      const history: unknown[] = [];
      const editTab = {};
      const nextSharedMediaTab = {};
      const tab = {
        isPrepared: true,
        slider: {
          getHistory: () => history,
          closeTabsUntilTab: vi.fn(async(target: unknown) => {
            while(history.length && history[history.length - 1] !== target) history.pop();
            return history.includes(target);
          })
        },
        open: vi.fn(async() => {
          if(history[history.length - 1] !== tab) history.push(tab);
        }),
        setSearchTab: vi.fn(),
        loadSidebarMedia: vi.fn().mockResolvedValue(undefined),
        searchSuper: {
          storiesSetAlbum: vi.fn(),
          stargiftsActions: {setFilters: vi.fn()}
        }
      } as unknown as AppSharedMediaTab;
      history.push(tab, editTab);

      if(type === 'stories') {
        await openStoryAlbumTab(async() => {}, tab, 42);
      } else {
        await prepareSharedMediaTabForSearch(async() => {}, tab, 'gifts', (search) => {
          search.stargiftsActions?.setFilters({chosenCollection: 42});
        });
      }
      expect(tab.slider.closeTabsUntilTab).toHaveBeenCalledWith(tab);
      expect(tab.open).toHaveBeenCalledOnce();
      replaceHistoryTab(history, tab, nextSharedMediaTab);
      expect(history).toEqual([nextSharedMediaTab]);
    }
  );

  it('silently leaves a link unopened when the user declines closing the current tab', async() => {
    const history: unknown[] = [];
    const tab = {
      isPrepared: true,
      slider: {
        getHistory: () => history,
        closeTabsUntilTab: vi.fn().mockResolvedValue(false)
      },
      open: vi.fn(),
      setSearchTab: vi.fn(),
      loadSidebarMedia: vi.fn(),
      searchSuper: {storiesSetAlbum: vi.fn()}
    } as unknown as AppSharedMediaTab;
    history.push(tab, {});

    await openStoryAlbumTab(async() => {}, tab, 42);

    expect(tab.slider.closeTabsUntilTab).toHaveBeenCalledWith(tab);
    expect(tab.open).not.toHaveBeenCalled();
    expect(tab.setSearchTab).not.toHaveBeenCalled();
    expect(toastNew).not.toHaveBeenCalled();
  });

  it('retries shared-media initial loading after a failed profile request', async() => {
    vi.spyOn(SliderSuperTab.prototype, 'open').mockImplementation(async function(this: SliderSuperTab) {
      this.init = null;
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const loadSidebarMedia = vi.fn().mockResolvedValue(undefined);
    const tab = Object.assign(Object.create(AppSharedMediaTab.prototype), {
      peerId: 1 as PeerId,
      peerChanged: true,
      loadSidebarMedia
    }) as AppSharedMediaTab;
    let profileWorkAttempts = 0;
    const fillProfileElements = vi.fn(async() => {
      if(!tab.peerChanged) return;
      tab.peerChanged = false;
      profileWorkAttempts++;
      if(profileWorkAttempts === 1) throw new Error('profile request failed');
      return () => {};
    });
    tab.fillProfileElements = fillProfileElements;

    await tab.open();
    expect(tab.isPrepared).toBe(false);
    await tab.open();

    expect(fillProfileElements).toHaveBeenCalledTimes(2);
    expect(profileWorkAttempts).toBe(2);
    expect(tab.isPrepared).toBe(true);
    expect(loadSidebarMedia).toHaveBeenCalledOnce();
  });

  it('restores pending peer profile state when a direct profile fill fails', async() => {
    const error = new Error('profile request failed');
    const tab = Object.create(AppSharedMediaTab.prototype) as AppSharedMediaTab;
    tab.peerId = 1 as PeerId;
    tab.threadId = 1;
    tab.peerChanged = false;
    const fillProfileElements = vi.fn()
    .mockImplementationOnce(async() => {
      tab.peerChanged = false;
      throw error;
    })
    .mockImplementationOnce(async() => {
      tab.peerChanged = false;
      return () => {};
    });
    const loadSidebarMedia = vi.fn().mockResolvedValue(undefined);
    Object.assign(tab, {
      _impl: {fillProfileElements},
      _initialLoadPromise: Promise.resolve(),
      _initialLoadContext: {peerId: tab.peerId, threadId: tab.threadId},
      _preparedContext: {peerId: tab.peerId, threadId: tab.threadId},
      loadSidebarMedia
    });

    expect(tab.isPrepared).toBe(true);
    await expect(tab.fillProfileElements()).rejects.toBe(error);
    expect(tab.peerChanged).toBe(true);
    expect(tab.isPrepared).toBe(false);
    expect((tab as any)._initialLoadPromise).toBeUndefined();

    vi.spyOn(SliderSuperTab.prototype, 'open').mockImplementation(async function(this: SliderSuperTab) {
      this.init = null;
    });
    await tab.open();
    expect(fillProfileElements).toHaveBeenCalledTimes(2);
    expect(loadSidebarMedia).toHaveBeenCalledOnce();
    expect(tab.isPrepared).toBe(true);
  });

  it('selects the shared-media tab before loading its profile and media', async() => {
    const events: string[] = [];
    await openThenPrepareSharedMediaTab(
      async() => { events.push('select'); },
      async() => {
        events.push('profile');
        events.push('apply-profile');
        events.push('media');
      }
    );

    expect(events).toEqual(['select', 'profile', 'apply-profile', 'media']);
  });

  it('shares an in-flight tab open between sidebar reveal and a link', async() => {
    let finishOpen!: () => void;
    const openPending = new Promise<void>((resolve) => finishOpen = resolve);
    const baseOpen = vi.spyOn(SliderSuperTab.prototype, 'open').mockImplementation(async() => {
      await openPending;
    });
    const fillProfileElements = vi.fn(async() => () => {});
    const loadSidebarMedia = vi.fn().mockResolvedValue(undefined);
    const slider = {selectTab: vi.fn()};
    const tab = Object.assign(Object.create(AppSharedMediaTab.prototype), {
      slider,
      peerId: 1 as PeerId,
      threadId: 1,
      peerChanged: false,
      fillProfileElements,
      loadSidebarMedia
    }) as AppSharedMediaTab;

    const sidebarOpen = tab.open();
    const linkOpen = tab.open();
    expect(baseOpen).toHaveBeenCalledOnce();
    expect(slider.selectTab).toHaveBeenCalledOnce();

    finishOpen();
    await Promise.all([sidebarOpen, linkOpen]);
    expect(fillProfileElements).toHaveBeenCalledOnce();
    expect(loadSidebarMedia).toHaveBeenCalledOnce();
    expect(tab.isPrepared).toBe(true);
  });
});
