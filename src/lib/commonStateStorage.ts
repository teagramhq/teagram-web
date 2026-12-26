import type {BroadcastEvents} from '@lib/rootScope';
import {LangPackDifference} from '@layer';
import {CommonDatabase, getCommonDatabaseState} from '@config/databases/state';
import {MOUNT_CLASS_TO} from '@config/debug';
import {getServerStoragePrefix} from '@config/serverContext';
import {AppTheme, StateSettings} from '@config/state';

import AppStorage from '@lib/storage';
import IDBStorage from '@lib/files/idb';
import {ActiveAccountNumber} from '@lib/accounts/types';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import {getPasscodeMode, isPasscodeStoragePersisted, log} from '@lib/passcode/storageLock';

export type PasscodeStorageValue = {
  /**
   * Have different random hash salt per user to prevent precomputed attacks
   *
   * Used to randomize the verification hash
   */
  verificationSalt: Uint8Array;
  /**
   * Hash used just to verify whether the passcode is correct, the hash for encryption will not be stored anywhere except in memory
   */
  verificationHash: Uint8Array;
  /**
   * Salt used for getting a cryptographic key derived from passcode that will be used for encryption (instead of passing raw passcode between processes)
   *
   * Used to randomize the encryption per user
   */
  encryptionSalt: Uint8Array;
  /**
   * Startup must require the passcode and retry encryption until a cross-worker transition commits
   */
  recoveryPending?: boolean;
  /** A logout of everything has not finished: the mode stays on with the record of the accounts gone already */
  loggingOut?: boolean;
};

type AppStorageValue = {
  langPack: LangPackDifference;
  settings: StateSettings;
  /**
   * Keys of the notifications that haven't been read yet, per account. Shared by every tab, so the
   * badge survives a reload and can be cancelled by whichever tab learns about the read first
   */
  pendingNotifications: Partial<Record<ActiveAccountNumber, BroadcastEvents['notification_cancel'][]>>;
  passcode: PasscodeStorageValue;
  /** A theme changed on the sign-in card, until a server takes it */
  signInTheme: AppTheme['name'];
};

/**
 * Chosen when the module loads. A page loads it before it learns that it is for a custom server, so it keeps these
 * values in the database of the default one, while the workers of that server have them in its own
 */
const db = getCommonDatabaseState();
const isCustomServer = !!getServerStoragePrefix();

const setPasscodeMode = (settings: StateSettings, enabled: boolean): StateSettings =>
  ({...settings, passcode: {...settings.passcode, enabled}});

/**
 * `settings.passcode.enabled` only repeats the persisted passcode mode. A tab that has not heard of a change saves
 * its settings with the old value, so it is taken from the mode on every read and write
 */
class CommonIDBStorage extends IDBStorage<CommonDatabase> {
  public async get(keys: any, ...args: any[]): Promise<any> {
    const values = await super.get<any>(keys, ...args);
    const index = keys.indexOf('settings');
    const settings: StateSettings = values[index];
    // * without the mode the copy has to do: the startup, the notifications and the auto-lock timeout need the rest of
    // * the settings. The copy can be old, and is only shown then: the lock button and shortcut, and the passcode
    // * settings. Whether to ask for the passcode, to auto-lock, to write or to enable it is up to the mode itself
    if(settings) values[index] = setPasscodeMode(settings, await isPasscodeStoragePersisted().catch(() => {
      log.error('using the stored copy'); // * follows the error itself
      return settings.passcode?.enabled;
    }));
    return values;
  }

  public save(keys: string[], values: any[]) {
    const settings: StateSettings = values[keys.indexOf('settings')];
    // * one transaction, so no change of the mode gets between reading it and writing the settings
    return super.save(keys, values, settings && ['session', 'localStorage__encrypted'] as any, settings && ((store) => {
      const previous: IDBRequest<StateSettings> = store.get('settings');
      // * after the values have been put
      previous.onsuccess = () => {
        const passcode = store.get('passcode');
        const record = store.transaction.objectStore('localStorage__encrypted').count('data');
        record.onsuccess = () => {
          store.put(setPasscodeMode(settings, getPasscodeMode(
            passcode.result, !!record.result, isCustomServer && previous.result?.passcode?.enabled
          )), 'settings');
        };
      };
    }));
  }
}

class CommonStateStorage extends AppStorage<AppStorageValue, CommonDatabase> {
  constructor() {
    super(db, 'session', ['passcode']);
  }

  protected getPlainStorage() {
    return new CommonIDBStorage(db, 'session');
  }
}

const commonStateStorage = new CommonStateStorage();

// * the same mode every write is checked against
DeferredIsUsingPasscode.load = () => {
  DeferredIsUsingPasscode.load = undefined;
  isPasscodeStoragePersisted().then((isUsingPasscode) => {
    DeferredIsUsingPasscode.resolveDeferred(isUsingPasscode);
  }).catch((error) => {
    console.error('failed to load passcode state; storage access remains blocked', error);
  });
};

MOUNT_CLASS_TO.commonStateStorage = commonStateStorage;
export default commonStateStorage;
