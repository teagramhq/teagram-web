import {readdirSync, readFileSync} from 'fs';
import {join} from 'path';
import {afterEach, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import '@helpers/peerIdPolyfill';

// * the server keeps no recent or favourite stickers: neither is offered, asked for or saved

const mocks = vi.hoisted(() => {
  vi.stubGlobal('Worker', class Worker {});
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  const calls: string[] = [];
  const managers: any = new Proxy({}, {
    get: (_, manager: string) => new Proxy({}, {
      get: (_, method: string) => (..._args: any[]) => {
        calls.push(method);
        if(method === 'getAllStickers') return Promise.resolve({_: 'messages.allStickers', sets: []});
        // * a recent or favourite list, were one asked for, has something to show
        if(method.startsWith('get')) return Promise.resolve(method === 'getLimit' ? 5 : [{_: 'document', id: '1'}]);
        return Promise.resolve();
      }
    })
  });
  return {managers, calls};
});

vi.mock('@lib/rootScope', () => ({default: {myId: 1, premium: false, managers: mocks.managers, addEventListener: vi.fn(), addMultipleEventsListeners: vi.fn(), dispatchEvent: vi.fn(), removeEventListener: vi.fn()}}));
vi.mock('@lib/apiManagerProxy', () => ({default: {isPremiumFeaturesHidden: async() => false, addEventListener: vi.fn()}}));
vi.mock('@lib/appImManager', () => ({default: {}}));
vi.mock('@components/sidebarLeft', () => ({default: {}}));
vi.mock('@components/sidebarRight', () => ({default: {}}));
vi.mock('@lib/solidjs/hotReloadGuard', () => ({
  useHotReloadGuard: () => ({wrapStickerSetThumb: vi.fn(), EmoticonsSearch: (): null => null})
}));
vi.mock('@components/mediaEditor/context', () => ({
  HistoryItem: {},
  useMediaEditorContext: () => ({managers: mocks.managers, editorState: {}, mediaState: {}, actions: {}})
}));
vi.mock('@components/mediaEditor/tabs/tabContent', async() => {
  const {createContext} = await import('solid-js');
  return {TabContentContext: createContext({container: (): HTMLElement => document.body, scrollAmount: () => 0})};
});
vi.mock('@components/mediaEditor/canvas/useNormalizePoint', () => ({default: () => (point: any) => point}));
// * the dropdown around the panel pulls in the whole chat: only what the panel asks of it
vi.mock('@components/emoticonsDropdown', () => ({
  EmoticonsDropdown: {
    // * a group of the panel's own, Recent or Favorites, would hang its sticky title on this
    menuOnClick: () => ({setActive: vi.fn(), setActiveStatic: vi.fn(), stickyIntersector: {observeStickyHeaderChanges: vi.fn(), unobserve: vi.fn(), disconnect: vi.fn()}})
  }
}));
vi.mock('@components/emoticonsDropdown/search', () => ({default: (): null => null}));
vi.mock('@components/emoticonsDropdown/groupSet', () => ({GROUP_SET_CATEGORY_ID: 'group', default: class { update() { return Promise.resolve(); } clear() {} }}));
vi.mock('@components/mediaPeek', () => ({default: vi.fn()}));
vi.mock('@helpers/dom/createStickersContextMenu', () => ({default: vi.fn()}));
vi.mock('@components/emoticonsDropdown/tabs/SuperStickerRenderer', () => ({
  default: class {
    renderSticker() { return document.createElement('div'); }
    observeAnimated() {}
    unobserveAnimated() {}
    destroy() {}
  }
}));

import MediaEditorStickersTab from '@components/mediaEditor/tabs/stickersTab';
import StickersTab from '@components/emoticonsDropdown/tabs/stickers';

let dispose: VoidFunction;

afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  mocks.calls.length = 0;
});

it('the media editor has no recently used stickers', async() => {
  const container = document.createElement('div');
  document.body.append(container);
  dispose = render(() => <MediaEditorStickersTab />, container);
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(mocks.calls).toContain('getAllStickers');
  expect(mocks.calls).not.toContain('getRecentStickersStickers');
  expect(container.textContent).not.toContain('MediaEditor.RecentlyUsed');
});

it('the sticker panel has no Recent or Favorites group', async() => {
  const tab = new StickersTab(mocks.managers);
  tab.emoticonsDropdown = {
    intersectionOptions: {},
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addLazyLoadQueueRepeat: vi.fn(),
    getElement: () => document.body,
    isActive: () => false
  } as any;
  document.body.append(tab.container);
  tab.init();
  dispose = () => tab.destroy();
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(mocks.calls).toContain('getAllStickers');
  expect(mocks.calls).not.toContain('getRecentStickersStickers');
  expect(mocks.calls).not.toContain('getFavedStickersStickers');
  expect(tab.container.textContent).not.toContain('Stickers.Recent');
  expect(tab.container.textContent).not.toContain('FavoriteStickers');
});

// * a request names its method, whichever way it is made: through a manager or straight from a screen
it('no source names a refused sticker method', () => {
  const sources = (dir: string): string[] => readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
    const path = join(dir, entry.name);
    if(entry.isDirectory()) return entry.name === 'tests' ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
  // * the generated schema knows every method of the protocol
  const generated = ['src/layer.d.ts', 'src/lib/mtproto/schema.ts'];
  const refused = /['"`]messages\.(saveRecentSticker|faveSticker|getRecentStickers|getFavedStickers)['"`]/;

  expect(sources('src').filter((path) => !generated.includes(path) && refused.test(readFileSync(path, 'utf8')))).toEqual([]);
});
