import {afterEach, expect, it, vi} from 'vitest';

import {SETTINGS_INIT} from '@config/state';
import themeController from '@helpers/themeController';
import {setAppSettingsSilent} from '@stores/appSettings';

afterEach(() => {
  vi.restoreAllMocks();
});

it('listens for the theme of the system once, however many points of a start set it up', () => {
  setAppSettingsSilent(structuredClone(SETTINGS_INIT));
  const addEventListener = vi.fn();
  // * every call answers with a list of its own, as the browser does
  vi.stubGlobal('matchMedia', () => ({matches: true, addEventListener}));
  const setTheme = vi.spyOn(themeController, 'setTheme').mockImplementation(() => {});

  themeController.setThemeListener();
  themeController.setThemeListener();

  expect(addEventListener).toHaveBeenCalledOnce();
  // * the theme is applied at each all the same
  expect(setTheme).toHaveBeenCalledTimes(2);
});
