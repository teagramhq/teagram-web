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
const moreMenus = vi.hoisted(() => [] as any[][]);
vi.mock('@components/buttonMenu', async(importOriginal) => ({
  ...await importOriginal<typeof import('@components/buttonMenu')>(),
  default: async(options: {buttons: any[]}) => {
    moreMenus.push(options.buttons);
    const menu = document.createElement('div');
    options.buttons.forEach((button) => {
      button.element = document.createElement('div');
    });
    return menu;
  }
}));
vi.mock('@components/searchGroup', async(importOriginal) => ({
  ...await importOriginal<typeof import('@components/searchGroup')>(),
  createSearchGroup: () => ({list: document.createElement('div'), setNameRight: (): void => undefined})
}));

import {AppSidebarLeft} from '@components/sidebarLeft';
import {getMiddleware} from '@helpers/middleware';
import themeController from '@helpers/themeController';
import App from '@config/app';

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

test('More has no Telegram Features, and Report Bug opens the tracker of Teagram Web in a new tab', async() => {
  moreMenus.length = 0;
  vi.spyOn(themeController, 'isNight').mockReturnValue(false);
  await sidebar().createMoreSubmenu({middleware: () => true}, () => {});

  const buttons = moreMenus[0];
  expect(texts(buttons)).not.toContain('TelegramFeatures');
  expect(buttons.find((button) => button.icon === 'help')).toBeUndefined();

  // * one divider opens the help entries, and none is left at the end
  const reportBug = buttons.find((button) => button.text === 'ReportBug');
  expect(reportBug.separator).toBe(true);
  expect(buttons.filter((button) => button.separator)).toEqual([reportBug]);

  let opened: HTMLAnchorElement;
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function(this: HTMLAnchorElement) {
    opened = this;
  });
  reportBug.onClick();
  click.mockRestore();

  expect(opened.href).toBe('https://github.com/teagramhq/teagram-web/issues');
  expect(opened.target).toBe('_blank');
});

test('on the main domain, More keeps its one divider on the switch to Web A, ahead of Report Bug', async() => {
  moreMenus.length = 0;
  vi.spyOn(themeController, 'isNight').mockReturnValue(false);
  const {isMainDomain} = App;
  App.isMainDomain = true;
  try {
    await sidebar().createMoreSubmenu({middleware: () => true}, () => {});
  } finally {
    App.isMainDomain = isMainDomain;
  }

  const buttons = moreMenus[0];
  const switchToA = texts(buttons).indexOf('ChatList.Menu.SwitchTo.A');
  expect(switchToA).toBeGreaterThanOrEqual(0);
  expect(buttons.filter((button) => button.separator)).toEqual([buttons[switchToA]]);
  expect(texts(buttons).indexOf('ReportBug')).toBeGreaterThan(switchToA);
});
