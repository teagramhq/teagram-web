import {expect, it, vi} from 'vitest';
import '@helpers/peerIdPolyfill';

// * the server has no story albums: a story's menu offers none, and a profile's stories ask for none

const mocks = vi.hoisted(() => {
  vi.stubGlobal('Worker', class Worker {
    addEventListener() {}
    removeEventListener() {}
    postMessage() {}
    start() {}
  });
  vi.stubGlobal('fetch', () => new Promise(() => {}));
  Object.defineProperty(window, 'matchMedia', {configurable: true, value: () => ({matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}})});

  const getAlbums = vi.fn(async(): Promise<any[]> => []);
  const getPinnedStories = vi.fn(async() => ({count: 0, stories: [] as any[]}));
  return {getAlbums, getPinnedStories, menus: [] as {text?: string}[][]};
});

vi.mock('@lib/rootScope', async() => {
  const {default: EventListenerBase} = await import('@helpers/eventListenerBase');
  const rootScope: any = new EventListenerBase();
  rootScope.myId = 1;
  const manager = (methods: Record<string, any>) => new Proxy(methods, {
    get: (target, name: string) => name in target ? target[name] : async(): Promise<undefined> => undefined
  });
  const appStoriesManager = manager({
    getAlbums: mocks.getAlbums,
    getPinnedStories: mocks.getPinnedStories,
    getStealthMode: async() => ({_: 'storiesStealthMode'}),
    getListPositions: async() => ({})
  });
  rootScope.managers = new Proxy({appStoriesManager} as Record<string, any>, {
    get: (target, name: string) => target[name] ??= manager({})
  });
  return {default: rootScope};
});
vi.mock('@components/buttonMenuToggle', () => ({
  default: ({buttons}: {buttons: {text?: string}[]}) => {
    mocks.menus.push(buttons);
    return document.createElement('button');
  }
}));
// * a submenu's item keeps its key here: the real one trades it for a built label
vi.mock('@components/createSubmenuTrigger', () => ({
  default: ({options}: {options: {text?: string}}) => ({...options})
}));
vi.mock('@lib/apiManagerProxy', () => {
  const apiManagerProxy = {
    addEventListener: vi.fn(),
    getState: vi.fn(async() => ({})),
    getPeer: (): undefined => undefined,
    isPremiumFeaturesHidden: async() => true
  };
  return {default: apiManagerProxy, apiManagerProxy};
});
vi.mock('@lib/appImManager', () => ({default: {}}));
vi.mock('@components/sidebarLeft', () => ({default: {}}));
vi.mock('@components/sidebarRight', () => ({default: {}}));

import {createRoot} from 'solid-js';
import {createStoriesStore} from '@components/stories/store';
import {createStoriesViewer} from '@components/stories/viewer';
import {profileStoriesButtonMenu} from '@components/stories/profileList';

it('the menu of my story offers no album', async() => {
  const story = {_: 'storyItem', id: 1, date: 1, expire_date: 2, pFlags: {}, media: {_: 'messageMediaEmpty'}} as any;
  // * the place the page keeps for the viewer
  document.body.innerHTML = '<div><div id="stories-viewer"></div></div>';
  // * without `onExit` the viewer makes its own store out of the peers
  createStoriesViewer({
    peers: [{peerId: 1 as PeerId, stories: [story], index: 0, count: 1}],
    index: 0
  } as any);

  await vi.waitFor(() => expect(mocks.menus.length).toBeGreaterThan(0));
  const texts = mocks.menus.flat().map((button) => button.text);
  expect(texts).toContain('Story.AddToProfile');
  expect(texts).not.toContain('Stories.Albums.AddToAlbum');
});

it('the menu of my stories offers no new album', () => {
  const texts = profileStoriesButtonMenu({
    peerId: 1 as PeerId,
    slider: {} as any,
    verify: () => true
  }).map((button) => button.text);

  expect(texts).toEqual(['MyStories.ShowArchive']);
});

it('the stories of a profile load without asking for albums', async() => {
  const {load, dispose} = createRoot((dispose) => {
    const [, actions] = createStoriesStore({peerId: 1 as PeerId, pinned: true, manualLoad: true});
    return {load: actions.load, dispose};
  });

  await load();
  expect(mocks.getPinnedStories).toHaveBeenCalled();
  expect(mocks.getAlbums).not.toHaveBeenCalled();
  dispose();
});
