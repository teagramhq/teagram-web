import {afterEach, beforeEach, expect, it, vi} from 'vitest';

import {SETTINGS_INIT} from '@config/state';
import commonStateStorage from '@lib/commonStateStorage';
import {setAppSettingsSilent} from '@stores/appSettings';
import {persistSignInTheme} from '@/pages/backToPreviousAccount';

const saved = () => commonStateStorage.getStrict('settings');

beforeEach(async() => {
  window.sessionStorage.clear();
  await commonStateStorage.clear();
  setAppSettingsSilent(structuredClone(SETTINGS_INIT));
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('saves a theme of the sign-in card and keeps it in the tab, with the time it was picked', async() => {
  vi.spyOn(Date, 'now').mockReturnValue(7);

  await persistSignInTheme('night');

  expect(window.sessionStorage.getItem('cardTheme')).toBe('7 night');
  expect(await saved()).toMatchObject({theme: 'night', lastThemeNames: {dark: 'night'}});
});

it('saves it all the same where the browser refuses the tab storage', async() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
    throw new DOMException('denied', 'SecurityError');
  });

  await persistSignInTheme('night');

  expect(await saved()).toMatchObject({theme: 'night'});
  expect(console.error).toHaveBeenCalled();
});
