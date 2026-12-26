import {AppTheme, SETTINGS_INIT, StateSettings} from '@config/state';
import {CommonDatabase, getCommonDatabaseState} from '@config/databases/state';
import {getActiveServerId} from '@config/serverContext';
import copy from '@helpers/object/copy';
import commonStateStorage from '@lib/commonStateStorage';
import {logger} from '@lib/logger';
import AppStorage from '@lib/storage';

const log = logger('server-settings');

/** Kept by the tab over the reload that takes it from the sign-in card to the chosen server */
const SIGN_IN_THEME_KEY = 'teagram.sign-in-theme';

/** The database of the server's workers. Opened on first use: the server is not known when the module loads */
let ownStorage: AppStorage<{settings: StateSettings}, CommonDatabase>;

export type ServerSettings = {
  settings: StateSettings,
  /** The server's own could not be read: these are the default server's, not to be saved over them */
  isUnreadable?: boolean
};

export function getThemeSide(name: AppTheme['name']) {
  if(name === 'night' || name === 'tinted') return 'dark';
  if(name === 'day' || name === 'light') return 'light';
}

export function keepSignInTheme(name: AppTheme['name']) {
  try {
    window.sessionStorage.setItem(SIGN_IN_THEME_KEY, name);
  } catch(error) {
    log.error('failed to keep the theme of the sign-in card', error);
  }
}

function getSignInTheme() {
  try {
    return window.sessionStorage.getItem(SIGN_IN_THEME_KEY) as AppTheme['name'];
  } catch(error) {
    log.error('failed to read the theme of the sign-in card', error);
  }
}

/** Once the chosen server has it */
export function forgetSignInTheme() {
  try {
    window.sessionStorage.removeItem(SIGN_IN_THEME_KEY);
  } catch(error) {
    log.error('failed to forget the theme of the sign-in card', error);
  }
}

/**
 * The settings a page of a custom server starts with: what that server has saved, or what the default one has while it
 * has saved none. `commonStateStorage` of a page is the store of the default server (its name is fixed before the server
 * is known), and stays the place of the passcode part. \
 * `undefined` for the default server and while none is chosen: `commonStateStorage` is their own store
 */
export default async function readServerSettings(): Promise<ServerSettings> {
  const serverId = getActiveServerId();
  if(serverId === 'default' || serverId === 'server-selection') return;

  const common = await commonStateStorage.get('settings');
  let own: StateSettings;
  try {
    ownStorage ??= new AppStorage(getCommonDatabaseState(), 'session');
    own = await ownStorage.getStrict('settings');
  } catch(error) {
    log.error('failed to read the saved settings, none will be saved', error);
    return {settings: common, isUnreadable: true};
  }

  let settings = own ? {...own, passcode: common?.passcode ?? copy(SETTINGS_INIT.passcode)} : common;
  const theme = getSignInTheme();
  if(theme && settings) {
    const side = getThemeSide(theme);
    settings = {...settings, theme, lastThemeNames: {...settings.lastThemeNames, ...(side && {[side]: theme})}};
  }

  return {settings};
}
