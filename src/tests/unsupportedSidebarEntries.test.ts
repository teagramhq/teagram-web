vi.hoisted(() => {
  document.body.innerHTML = '<div id="main-columns"><div id="column-left"><div class="item-main"><div class="sidebar-header"></div></div><div class="sidebar-slider"><button class="sidebar-back-button"></button></div></div><div id="chatlist-container"></div></div>';
  if(!window.matchMedia) {
    window.matchMedia = ((query: string) => ({matches: false, media: query, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false})) as any;
  }
});

// * what the left sidebar offers of the things the server cannot do

const menus = vi.hoisted(() => [] as any[][]);
vi.mock('@components/buttonMenuToggle', async(importOriginal) => ({
  ...await importOriginal<typeof import('@components/buttonMenuToggle')>(),
  default: (options: {buttons: any[]}) => {
    menus.push(options.buttons);
    return document.createElement('button');
  }
}));
vi.mock('@lib/apiManagerProxy', () => ({default: {addEventListener: vi.fn(), getState: vi.fn(async() => ({}))}}));
vi.mock('@lib/appImManager', () => ({default: {}}));
vi.mock('@components/sidebarRight', () => ({default: {}}));
vi.mock('@components/searchGroup', async(importOriginal) => ({
  ...await importOriginal<typeof import('@components/searchGroup')>(),
  createSearchGroup: () => ({list: document.createElement('div'), setNameRight: (): void => undefined})
}));

import {AppSidebarLeft} from '@components/sidebarLeft';
import {getMiddleware} from '@helpers/middleware';

const sidebar = (fields: Record<string, any> = {}): any => Object.assign(Object.create(AppSidebarLeft.prototype), {
  managers: {},
  isCollapsed: () => false
}, fields);

const texts = (buttons: any[]) => buttons.map((button) => button.text ?? button.options?.text);

test('the main menu has no My Stories and no Calls', () => {
  menus.length = 0;
  sidebar().createToolsMenu();

  expect(texts(menus[0])).toContain('Contacts');
  expect(texts(menus[0])).not.toContain('MyStories.Title');
  expect(texts(menus[0])).not.toContain('Calls');
});

test('the new chat menu starts no group call', () => {
  expect(texts(sidebar().createNewChatsMenuOptions(false))).toEqual(['NewChannel', 'NewGroup', 'NewPrivateChat']);
});

test('the search has no Posts and no Apps tab', () => {
  let tabs: string[];
  // * the tabs are all that is looked at: the search stops once it has them
  class SearchSuper {
    constructor(options: {mediaTabs: {type: string}[]}) {
      tabs = options.mediaTabs.map((tab) => tab.type);
      throw new Error('enough');
    }
  }
  const sidebarEl = document.createElement('div');
  sidebarEl.innerHTML = '<div id="search-container"></div>';
  const search = sidebar({sidebarEl, backBtn: document.createElement('button'), middlewareHelper: getMiddleware()});

  expect(() => search.createSearch(SearchSuper)).toThrow('enough');
  expect(tabs).toEqual(['chats', 'channels', 'media', 'links', 'files', 'music', 'voice']);
});
