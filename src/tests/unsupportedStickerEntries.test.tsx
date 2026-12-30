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
vi.mock('@components/emoticonsDropdown/tabs/SuperStickerRenderer', () => ({
  default: class {
    renderSticker() { return document.createElement('div'); }
    observeAnimated() {}
    unobserveAnimated() {}
    destroy() {}
  }
}));

import MediaEditorStickersTab from '@components/mediaEditor/tabs/stickersTab';
import {AppStickersManager} from '@appManagers/appStickersManager';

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

it('nothing can send the refused sticker methods', () => {
  const manager = AppStickersManager.prototype as any;

  expect(manager.saveRecentSticker).toBeUndefined();
  expect(manager.faveSticker).toBeUndefined();
  expect(manager.getRecentStickers).toBeUndefined();
  expect(manager.getFavedStickers).toBeUndefined();
});
