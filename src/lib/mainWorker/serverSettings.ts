import {getCommonDatabaseState} from '@config/databases/state';
import {getActiveServerId} from '@config/serverContext';
import type {AppTheme, StateSettings} from '@config/state'; // * only the type: the module needs a `document`, workers have none
import noop from '@helpers/noop';
import validateInitObject from '@helpers/object/validateInitObject';
import type AppStateManager from '@appManagers/appStateManager';
import commonStateStorage from '@lib/commonStateStorage';
import IDBStorage from '@lib/files/idb';
import {logger} from '@lib/logger';
import {isPasscodeStoragePersisted} from '@lib/passcode/storageLock';

const log = logger('server-settings');
let queue: Promise<unknown> = Promise.resolve();

export function isCustomServer() {
  return getActiveServerId().startsWith('custom-');
}

/**
 * A page keeps to the default server's common store: its name is fixed before the page knows its server. Nothing where
 * that cannot be read, so what this server has saved is still used
 */
async function readPageStoreSettings(): Promise<StateSettings> {
  try {
    const store = new IDBStorage({...getCommonDatabaseState(), name: 'tweb-common'}, 'session');
    const settings = await store.get('settings') as StateSettings;
    // * the stored passcode flag can be old: as a page reads it, it goes by this server's mode
    return settings && {...settings, passcode: {...settings.passcode, enabled: await isPasscodeStoragePersisted().catch(() => settings.passcode?.enabled)}};
  } catch(error) {
    log.error('failed to read the settings of the default server', error);
  }
}

/**
 * Which themes of the sign-in card have been taken, for every server: a database of its own, which signing out of a
 * server does not clear while a tab still has such a theme
 */
function getTakenThemeStore() {
  return new IDBStorage({name: 'teagram-card-themes', version: 1, stores: [{name: 'taken'}]}, 'taken');
}

/** What a tab has kept of the card shown before its server was chosen, `<when> <theme>` */
export function parseSignInTheme(kept: string | null) {
  const [when, theme] = kept?.split(' ') || [];
  if(/^\d+$/.test(when) && (theme === 'day' || theme === 'night' || theme === 'light' || theme === 'tinted')) {
    return {when, theme: theme as AppTheme['name']} as const;
  }
}

export type SignInTheme = ReturnType<typeof parseSignInTheme>;

/** What a server saves: its settings with the card theme it has taken, one record, so neither is saved without the other */
type SettingsRecord = StateSettings & {takenSignInTheme?: string};

/** What a page is sent: which card theme the server has taken is for its own record, the page has no such setting */
export type PageSettings = StateSettings & {takenSignInTheme?: never};

function toPageSettings({takenSignInTheme, ...settings}: SettingsRecord): PageSettings {
  return settings;
}

/** When each theme of the sign-in card was picked that a server has taken while this worker runs, recorded or not */
const takenThemes = new Set<string>();

export function isSignInThemeTaken(picked: SignInTheme) {
  return takenThemes.has(picked?.when);
}

/**
 * The theme of the sign-in card a tab has, unless a server has taken it. This server's own settings say so too, where the
 * record for all servers has failed
 */
async function readSignInTheme(picked: SignInTheme, settings: SettingsRecord) {
  // * one given up on a failed read stays so, though the record can be read by the next push
  if(!picked || isSignInThemeTaken(picked) || settings?.takenSignInTheme === picked.when) return;
  // * a failure here is not one to read the server's settings: those go on as they are. The theme of the card then
  // * counts as taken, so the tab forgets it: kept for later, it would go over what the user has chosen meanwhile
  const isTaken = await getTakenThemeStore().get(picked.when).catch((error) => {
    log.error('failed to read which themes of the sign-in card are taken', error);
    takenThemes.add(picked.when);
    return true;
  });
  if(!isTaken) return picked;
}

/**
 * An entry of its own for each, written alone: without shared workers every tab has a worker, and those that start at
 * once would drop one another's from a list
 */
export function takeSignInTheme(picked: SignInTheme) {
  takenThemes.add(picked.when); // * the tab is told to forget it, whatever becomes of the record
  return getTakenThemeStore().save(picked.when, true);
}

/**
 * What this custom server has saved, or what the default one has while it has saved none, with the passcode part of
 * the default one. Rejects when its own cannot be read, which is not the same as having saved none
 */
async function readSettings(pageSettings?: StateSettings): Promise<SettingsRecord> {
  const own: SettingsRecord = await commonStateStorage.getStrict('settings');
  // * the default one's are read here only where no page has given them
  const page = pageSettings ?? await readPageStoreSettings();
  const settings = own ?? page;
  if(!settings) return;
  const {passcode, ...rest} = settings;
  // * no key rather than an empty one where there is no such part: what a page is sent goes over what it has
  return (page ? {...rest, passcode: page.passcode} : rest) as SettingsRecord;
}

function withSignInTheme(settings: StateSettings, picked: SignInTheme): SettingsRecord {
  if(!picked || !settings) return settings;
  const {theme, when} = picked;
  const side = theme === 'night' || theme === 'tinted' ? 'dark' : 'light';
  const lastThemeNames = {...settings.lastThemeNames, [side]: theme};
  return {...settings, theme, lastThemeNames, takenSignInTheme: when};
}

async function start(
  managers: AppStateManager[],
  pageSettings: StateSettings,
  defaults: StateSettings,
  signInTheme: SignInTheme
) {
  const [manager] = managers;
  // * after a failed read what is in memory is not the server's: it is read again, and the changes made to it are lost
  let settings: SettingsRecord = manager.isSavingSettings() ? (await manager.getState()).settings : undefined;
  try {
    const isKept = !!settings;
    if(!isKept) {
      settings = await readSettings(pageSettings);
      // * saved by an older version
      validateInitObject(defaults, settings, noop, undefined, new Set(['themes']));
      settings.themes ??= defaults.themes; // * which that one leaves out
    }

    const picked = await readSignInTheme(signInTheme, settings);
    // * a later push brings nothing to save: without shared workers what this one holds may be behind what the worker of
    // * another tab has saved since
    if(isKept && !picked) return settings;
    settings = withSignInTheme(settings, picked);
  } catch(error) {
    log.error('failed to read the saved settings, none will be saved', error);
    managers.forEach((manager) => manager.setSettingsSaving(false));
    await manager.pushToState('settings', pageSettings); // * in memory only
    return;
  }

  managers.forEach((manager) => manager.setSettingsSaving(true));
  manager.pushToState('settings', settings);
  try {
    // * the same write, made to say when it fails: a plain one only logs it
    await commonStateStorage.setDurably({settings});
    // * only once it is saved, so a theme that is not stays to be taken again
    signInTheme && settings.takenSignInTheme === signInTheme.when && await takeSignInTheme(signInTheme);
  } catch(error) {
    log.error('failed to save the settings at the start', error); // * which goes on with them all the same
  }
  return settings;
}

/**
 * The page puts what it is sent over what it has loaded from the default server's store: a key this server has not set
 * has to go, not stay with the value of the other one
 */
function replacingPageSettings(pageSettings: StateSettings, settings: StateSettings): StateSettings {
  const unset = Object.fromEntries(Object.keys(pageSettings).map((key): [string, undefined] => [key, undefined]));
  return {...unset, ...settings};
}

/**
 * The push of a page at its start, for a custom server: the settings to use and keep from then on, as the page is to be
 * sent them, given what it has pushed. `undefined` when the page is to stay with its own
 */
export default function startServerSettings(
  managers: AppStateManager[],
  pushed: StateSettings,
  defaults: StateSettings,
  signInTheme: SignInTheme
) {
  // * several tabs can start at once
  const result = queue.then(async() => {
    // * what the page has loaded is what the default server's store holds. What it pushes is not, where no account is
    // * in the first slot: those are the defaults
    const pageSettings = {...pushed, ...await readPageStoreSettings()};
    const settings = await start(managers, pageSettings, defaults, signInTheme);
    return settings && toPageSettings(replacingPageSettings(pageSettings, settings));
  });
  queue = result.catch(noop);
  return result;
}

/** For what a page draws before its start push */
export async function readSettingsBeforeStart(signInTheme: SignInTheme) {
  try {
    let settings = await readSettings();
    settings = withSignInTheme(settings, await readSignInTheme(signInTheme, settings));
    // * what the first paint reads, where a record has neither: the default theme, and no themes, for which the page takes
    // * its built-in ones. A worker cannot load the defaults before the start push brings them
    return settings && toPageSettings({theme: 'system' as const, themes: [] as StateSettings['themes'], ...settings});
  } catch(error) {
    log.error('failed to read the saved settings', error);
  }
}
