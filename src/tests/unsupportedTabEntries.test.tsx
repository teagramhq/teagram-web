import {afterEach, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import '@helpers/peerIdPolyfill';

// * what the Contacts and folder screens offer of the things the server cannot do

const mocks = vi.hoisted(() => {
  vi.stubGlobal('Worker', class Worker {});
  return {tab: undefined as any};
});

vi.mock('@lib/rootScope', () => ({default: {myId: 1, managers: {}, addEventListener: vi.fn()}}));
vi.mock('@lib/apiManagerProxy', () => ({default: {isPremiumPurchaseBlocked: async() => false}}));
vi.mock('@lib/appImManager', () => ({default: {}}));
vi.mock('@components/sidebarLeft', () => ({default: {}}));
vi.mock('@components/sidebarRight', () => ({default: {}}));
vi.mock('@stores/premium', () => ({default: () => () => false}));
vi.mock('@stores/folderTags', () => ({getFolderTagColor: (): undefined => undefined, useFolderTagsShown: () => () => false}));
vi.mock('@components/solidJsTabs/superTabProvider', () => ({useSuperTab: () => [mocks.tab]}));
vi.mock('@components/solidJsTabs/promiseCollector', () => ({usePromiseCollector: () => ({collect: (): void => undefined})}));
vi.mock('@lib/solidjs/hotReloadGuard', () => ({useHotReloadGuard: () => ({})}));
vi.mock('@components/sidebarLeft/tabs/editFolderInput', () => ({
  default: class {
    constructor() {
      return Object.assign(document.createElement('div'), {feedProps: (): void => undefined});
    }
  }
}));

import ListenerSetter from '@helpers/listenerSetter';
import {getMiddleware} from '@helpers/middleware';
import Contacts from '@components/sidebarLeft/tabs/contacts';
import EditFolder from '@components/sidebarLeft/tabs/editFolder';

let dispose: VoidFunction;

afterEach(() => {
  dispose();
  document.body.replaceChildren();
});

const show = (screen: () => any, payload?: any) => {
  const [container, header, title, content, scrollable] = [0, 1, 2, 3, 4].map(() => document.createElement('div'));
  header.append(title);
  content.append(scrollable);
  container.append(header, content);
  document.body.append(container);
  mocks.tab = {
    container, header, title, content,
    scrollable: Object.assign(scrollable, {onScrolledBottom: undefined}),
    payload,
    shown: new Promise(() => {}),
    listenerSetter: new ListenerSetter(),
    middlewareHelper: getMiddleware(),
    slider: {},
    managers: {appUsersManager: {getContactsPeerIds: () => new Promise(() => {})}, apiManager: {getLimit: async() => 1}}
  };
  const root = document.createElement('div');
  dispose = render(screen, root);
  return container;
};

it('Contacts has no button that adds a contact by phone number', () => {
  const container = show(() => <Contacts />);

  expect(container.querySelector('[aria-label="AccDescrContactSorting"]')).not.toBeNull();
  expect(container.querySelector('.btn-corner, [aria-label="AddContact"]')).toBeNull();
});

it('a folder has no invite link or tag colour section', async() => {
  const container = show(() => <EditFolder />, {
    animationData: new Promise(() => {}),
    initFilter: {
      _: 'dialogFilter', id: 2, title: {_: 'textWithEntities', text: 'Work', entities: []}, pFlags: {},
      pinned_peers: [], include_peers: [], exclude_peers: [], pinnedPeerIds: [], includePeerIds: [], excludePeerIds: []
    }
  });

  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(container.querySelector('.folder-list')).not.toBeNull();
  expect(container.querySelector('.folder-list-links')).toBeNull();
  expect(container.textContent).not.toContain('FolderTagColor');
});
