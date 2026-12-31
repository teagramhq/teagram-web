import {afterEach, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import '@helpers/peerIdPolyfill';

// * the settings search and its recents offer only what the Language screen has

const mocks = vi.hoisted(() => {
  vi.stubGlobal('Worker', class Worker {});
  return {languages: [] as any[], appConfig: {} as any};
});

vi.mock('@lib/rootScope', () => ({default: {
  managers: {apiManager: {invokeApiCacheable: async() => mocks.languages}},
  addEventListener: vi.fn(),
  removeEventListener: vi.fn()
}}));
vi.mock('@lib/accounts/bindManagersToAccount', () => ({bindManagersToSession: (managers: any) => managers}));
vi.mock('@stores/appState', () => ({useAppConfig: () => mocks.appConfig}));
vi.mock('@components/emptySearchPlaceholder', () => ({default: class {}}));
vi.mock('@components/toast', () => ({toastNew: vi.fn()}));
vi.mock('@components/section', () => ({default: (props: any) => props.children}));
vi.mock('@components/rowTsx', () => {
  const Row: any = (props: any) => <div>{props.children}</div>;
  Row.Title = (props: any) => <div class="row-title">{props.children}</div>;
  Row.Subtitle = (): null => null;
  Row.Icon = (): null => null;
  return {default: Row};
});

const items = [
  {id: 'section:AppLanguageTab', sectionId: 'AppLanguageTab', titleLangKey: 'Telegram.LanguageViewController'},
  {id: 'AppSettingsTab:LanguageName', sectionId: 'AppSettingsTab', titleLangKey: 'LanguageName', anchorLangKey: 'LanguageName'},
  ...['ShowTranslateButton', 'ShowTranslateChatButton', 'DoNotTranslate', 'TranslateMessages'].map((key) => ({
    id: 'AppLanguageTab:' + key, sectionId: 'AppLanguageTab', titleLangKey: key, anchorLangKey: key
  })),
  {id: 'AppSettingsTab:Teagram.Invite.Title', sectionId: 'AppSettingsTab', titleLangKey: 'Teagram.Invite.Title', anchorLangKey: 'Teagram.Invite.Title'},
  {id: 'section:AppNotificationsTab', sectionId: 'AppNotificationsTab', titleLangKey: 'AccountSettings.Notifications'}
];

vi.mock('@lib/settingsSearch', () => ({
  searchSettings: () => items,
  getSettingsSearchSuggestions: () => items,
  getSettingsSearchTitle: (item: {titleLangKey: string}) => item.titleLangKey,
  getSettingsSearchPath: () => ''
}));
vi.mock('@lib/settingsSearch/link', () => ({getSettingsLink: (): string => undefined}));
vi.mock('@lib/settingsSearch/recent', () => ({getRecentSettingsSearch: () => items.map((item) => item.id), removeRecentSettingsSearch: vi.fn()}));
vi.mock('@lib/settingsSearch/registry', () => ({settingsSearchVersion: () => 0}));

import SettingsSearchResults from '@components/sidebarLeft/settingsSearchResults';
import {getWebLanguages} from '@lib/languageScreen';

let dispose: VoidFunction;

afterEach(() => {
  dispose();
  document.body.replaceChildren();
});

const notifications = 'AccountSettings.Notifications';
const screen = ['Telegram.LanguageViewController', 'LanguageName'];
const manual = ['ShowTranslateButton', 'DoNotTranslate', 'TranslateMessages'];
const english = {lang_code: 'en'};

const cases: [string, any[], object, string[]][] = [
  ['neither a language nor translation', [], {}, [notifications]],
  ['a web language pack', [english], {}, [...screen, notifications]],
  ['translation by hand', [], {translations_manual_enabled: 'enabled'}, [...screen, ...manual, notifications]],
  ['translation of whole chats too', [], {translations_manual_enabled: 'enabled', translations_auto_enabled: 'enabled'}, [...screen, ...manual, 'ShowTranslateChatButton', notifications]],
  ['translation of whole chats alone', [], {translations_auto_enabled: 'enabled'}, [...screen, 'ShowTranslateChatButton', 'DoNotTranslate', 'TranslateMessages', notifications]],
  ['invites', [], {user_invites_enabled: true}, ['Teagram.Invite.Title', notifications]]
];

it.each(cases.flatMap((test) => [['search', 'language', ...test], ['recents', '', ...test]] as const))(
  '%s with %#: offers what the server does',
  async(_, query, __, languages, appConfig, expected) => {
    mocks.languages = languages;
    mocks.appConfig = appConfig;
    const root = document.createElement('div');
    document.body.append(root);

    dispose = render(() => <SettingsSearchResults query={query} onSelect={() => {}} />, root);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const titles = Array.from(root.querySelectorAll('.row-title'), (title) => title.textContent);
    expect(titles.sort()).toEqual([...expected].sort());
  }
);

it('results drop the Language screen when a later answer says the server has no language', async() => {
  mocks.languages = [english];
  mocks.appConfig = {};
  const root = document.createElement('div');
  document.body.append(root);
  dispose = render(() => <SettingsSearchResults query="language" onSelect={() => {}} />, root);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(root.textContent).toContain('Telegram.LanguageViewController');

  // * the screen's retry asks again
  mocks.languages = [];
  await getWebLanguages();

  expect(root.textContent).not.toContain('Telegram.LanguageViewController');
});
