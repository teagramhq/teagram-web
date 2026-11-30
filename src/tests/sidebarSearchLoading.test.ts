import {afterEach, describe, expect, it, vi} from 'vitest';
import AppSharedMediaTab from '@components/sidebarRight/tabs/sharedMediaTab';
import {SliderSuperTab} from '@components/slider';
import {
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
vi.mock('solid-js/web', () => ({render: vi.fn()}));

afterEach(() => {
  vi.restoreAllMocks();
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

  it.each(['open', 'openWithPeerId', 'close'] as const)(
    'reports a failed search import from %s', async(action) => {
      const error = new Error('chunk unavailable');
      const logError = vi.fn();
      const showError = vi.fn();
      const onLoadError = createSearchLoadErrorHandler(logError, showError);
      const search = createSearchInitResult(() => Promise.reject(error), onLoadError);

      if(action === 'open') search.open(false);
      else if(action === 'openWithPeerId') search.openWithPeerId(1 as PeerId);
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

  it('reuses the shared-media render for repeat story and gift links after tab init is consumed', async() => {
    const events: string[] = [];
    const setQuery = vi.fn(() => events.push('peer-query'));
    const storiesSetAlbum = vi.fn((albumId) => events.push(`album-${albumId}`));
    const setFilters = vi.fn(({chosenCollection}) => events.push(`collection-${chosenCollection}`));
    const tab = Object.assign(Object.create(AppSharedMediaTab.prototype), {
      slider: {selectTab: vi.fn()},
      init: null,
      peerId: 1 as PeerId,
      peerChanged: true,
      _impl: {setQuery},
      _renderPromise: Promise.resolve(),
      searchSuper: {storiesSetAlbum, stargiftsActions: {setFilters}},
      setSearchTab: vi.fn((type: string) => events.push(`tab-${type}`))
    }) as AppSharedMediaTab;
    const ensureRendered = vi.spyOn(tab, 'ensureRendered');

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

    expect(ensureRendered).toHaveBeenCalledTimes(4);
    expect(tab.setSearchTab).toHaveBeenNthCalledWith(1, 'stories');
    expect(tab.setSearchTab).toHaveBeenNthCalledWith(2, 'stories');
    expect(tab.setSearchTab).toHaveBeenNthCalledWith(3, 'gifts');
    expect(tab.setSearchTab).toHaveBeenNthCalledWith(4, 'gifts');
    expect(storiesSetAlbum).toHaveBeenNthCalledWith(1, 42);
    expect(storiesSetAlbum).toHaveBeenNthCalledWith(2, 43);
    expect(setFilters).toHaveBeenNthCalledWith(1, {chosenCollection: 101});
    expect(setFilters).toHaveBeenNthCalledWith(2, {chosenCollection: 102});
    expect(events).toEqual([
      'peer-query', 'tab-stories', 'album-42',
      'tab-stories', 'album-43',
      'tab-gifts', 'collection-101',
      'tab-gifts', 'collection-102'
    ]);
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
    await tab.open();

    expect(fillProfileElements).toHaveBeenCalledTimes(2);
    expect(profileWorkAttempts).toBe(2);
    expect(loadSidebarMedia).toHaveBeenCalledOnce();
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
});
