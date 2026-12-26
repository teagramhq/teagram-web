import {getCommonDatabaseState} from '@config/databases/state';
import {getActiveServerId} from '@config/serverContext';
import type {AppTheme, State, StateSettings} from '@config/state'; // * only the type: the module needs a `document`, workers have none
import noop from '@helpers/noop';
import validateInitObject from '@helpers/object/validateInitObject';
import type AppStateManager from '@appManagers/appStateManager';
import commonStateStorage from '@lib/commonStateStorage';
import IDBStorage from '@lib/files/idb';
import {logger} from '@lib/logger';

const log = logger('server-settings');
let queue: Promise<unknown> = Promise.resolve();

export function isCustomServer() {
  const serverId = getActiveServerId();
  return serverId !== 'default' && serverId !== 'server-selection';
}

/** A page keeps to the default server's common store: its name is fixed before the page knows its server */
function getPageStore() {
  return new IDBStorage({...getCommonDatabaseState(), name: 'tweb-common'}, 'session');
}

/** The theme of the sign-in card in what a tab has kept of it, unless a server has taken it */
async function readSignInTheme(kept: string) {
  if(!kept) return;
  const [when, theme] = kept.split(' ');
  const taken = await getPageStore().get('takenSignInThemes') as string[];
  if(!taken?.includes(when)) return theme as AppTheme['name'];
}

export async function takeSignInTheme(kept: string) {
  if(!await readSignInTheme(kept)) return;
  const store = getPageStore();
  const taken = await store.get('takenSignInThemes') as string[];
  // * a few tabs can have one each
  await store.save('takenSignInThemes', [...(taken || []).slice(-9), kept.split(' ')[0]]);
}

/**
 * What this custom server has saved, or what the default one has while it has saved none, with the passcode part of
 * the default one. Rejects when its own cannot be read, which is not the same as having saved none
 */
async function readSettings(pageSettings?: StateSettings): Promise<StateSettings> {
  const own = await commonStateStorage.getStrict('settings');
  const stored = await getPageStore().get('settings') as StateSettings;
  const settings = own ?? stored ?? pageSettings;
  return settings && {...settings, passcode: (pageSettings ?? stored)?.passcode};
}

function withSignInTheme(settings: StateSettings, theme: AppTheme['name']): StateSettings {
  if(!theme || !settings) return settings;
  const side = theme === 'night' || theme === 'tinted' ? 'dark' : 'light';
  return {...settings, theme, lastThemeNames: {...settings.lastThemeNames, [side]: theme}};
}

async function start(
  managers: AppStateManager[],
  pageSettings: StateSettings,
  defaults: StateSettings,
  signInTheme: string
) {
  const [manager] = managers;
  // * after a failed read what is in memory is not the server's: it is read again, and the changes made to it are lost
  let {settings} = manager.keepsSettingsUnsaved ? {} as State : await manager.getState();
  try {
    if(!settings) {
      settings = await readSettings(pageSettings);
      // * saved by an older version
      validateInitObject(defaults, settings, noop, undefined, new Set(['themes']));
    }

    settings = withSignInTheme(settings, await readSignInTheme(signInTheme));
  } catch(error) {
    log.error('failed to read the saved settings, none will be saved', error);
    managers.forEach((manager) => manager.keepsSettingsUnsaved = true);
    await manager.pushToState('settings', pageSettings);
    return;
  }

  managers.forEach((manager) => manager.keepsSettingsUnsaved = false);
  await manager.pushToState('settings', settings);
  // * a failure leaves the theme to be taken again, the start goes on
  signInTheme && await takeSignInTheme(signInTheme).catch((error) => log.error('failed to take the theme of the sign-in card', error));
  return settings;
}

/**
 * The push of a page at its start, for a custom server: the settings to use and keep from then on, given what the page
 * has read from the default server's store. `undefined` when the page is to stay with its own
 */
export default function startServerSettings(
  managers: AppStateManager[],
  pageSettings: StateSettings,
  defaults: StateSettings,
  signInTheme: string
) {
  // * several tabs can start at once
  const result = queue.then(() => start(managers, pageSettings, defaults, signInTheme));
  queue = result.catch(noop);
  return result;
}

/**
 * The page puts what it is sent over what it has loaded from the default server's store: a key this server has not set
 * has to go, not stay with the value of the other one
 */
export function replacingPageSettings(pageSettings: StateSettings, settings: StateSettings): StateSettings {
  const unset = Object.fromEntries(Object.keys(pageSettings).map((key): [string, undefined] => [key, undefined]));
  return {...unset, ...settings};
}

/** For what a page draws before its start push */
export async function readSettingsBeforeStart(signInTheme: string) {
  try {
    return withSignInTheme(await readSettings(), await readSignInTheme(signInTheme));
  } catch(error) {
    log.error('failed to read the saved settings', error);
  }
}
