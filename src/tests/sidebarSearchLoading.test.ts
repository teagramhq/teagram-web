import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  openStoryAlbumTab,
  openThenPrepareSharedMediaTab
} from '@components/sidebarRight/tabs/sharedMediaTabHelpers';
import {
  bindSearchInputFocus,
  createSearchInitResult,
  createSearchLoadErrorHandler,
  replaySearchQuery
} from '@components/sidebarLeft/searchLoading';
import type {SearchActions} from '@components/sidebarLeft/searchLoading';
import type AppSharedMediaTab from '@components/sidebarRight/tabs/sharedMediaTab';

afterEach(() => {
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

  it('initializes a hidden shared-media tab before applying a story album link', async() => {
    let sidebarHidden = true;
    const storiesSetAlbum = vi.fn();
    let searchSuper: {storiesSetAlbum: typeof storiesSetAlbum};
    const tab = {
      init: vi.fn(async() => {
        expect(sidebarHidden).toBe(false);
        searchSuper = {storiesSetAlbum};
      }),
      setSearchTab: vi.fn(),
      get searchSuper() {
        return searchSuper;
      }
    } as unknown as Pick<AppSharedMediaTab, 'init' | 'setSearchTab' | 'searchSuper'>;

    await openStoryAlbumTab(
      async() => {
        sidebarHidden = false;
      },
      tab,
      42
    );

    expect(tab.init).toHaveBeenCalledOnce();
    expect(tab.setSearchTab).toHaveBeenCalledWith('stories');
    expect(storiesSetAlbum).toHaveBeenCalledWith(42);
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
