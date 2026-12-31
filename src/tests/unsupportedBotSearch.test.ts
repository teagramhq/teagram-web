import {expect, it, vi} from 'vitest';

// * no bot is ever connected to an account here, so the settings search offers no row for one

vi.hoisted(() => {
  vi.stubGlobal('Worker', class Worker {});
});

import I18n from '@lib/langPack';
import {getSettingsSearchSuggestions, searchSettings} from '@lib/settingsSearch';
import lang from '../lang';

const BOT_ROW = 'AppActiveSessionsTab:ChatAutomation.Session';

// * a result is listed only where the pack has its title
for(const key of ['SessionsTitle', 'ChatAutomation.Session', 'TerminateAllSessions'] as const) {
  I18n.strings.set(key, {_: 'langPackString', key, value: lang[key] as string});
}

it('the search finds a row of Devices and not the connected bot', () => {
  const find = (query: string) => searchSettings(query).map((item) => item.id);

  expect(find(lang['TerminateAllSessions'] as string)).toContain('AppActiveSessionsTab:TerminateAllSessions');
  expect(find(lang['ChatAutomation.Session'] as string)).not.toContain(BOT_ROW);
});

it('a recent pick of the connected bot is not offered again', () => {
  const recents = getSettingsSearchSuggestions([BOT_ROW, 'section:AppActiveSessionsTab']);

  expect(recents.map((item) => item.id)).toEqual(['section:AppActiveSessionsTab']);
});
