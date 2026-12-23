import {getCommonDatabaseState} from '@config/databases/state';
import {getServerStoragePrefix} from '@config/serverContext';
import type {StateSettings} from '@config/state'; // * only the type: the module needs a `document`, workers have none
import IDBStorage from '@lib/files/idb';
import {log} from '@lib/passcode/storageLock';
import sessionStorage from '@lib/sessionStorage';

async function flagCustomServerPasscode() {
  if(!getServerStoragePrefix()) return;

  await new IDBStorage(getCommonDatabaseState(), 'session').save([], [], undefined, (store) => {
    const request: IDBRequest<StateSettings> = store.get('settings');
    request.onsuccess = () => {
      const settings = request.result;
      store.put({...settings, passcode: {...settings?.passcode, enabled: true}}, 'settings');
    };
  });
}

/**
 * The last step of enabling a passcode. The caller holds the passcode storage lock. \
 * A custom server has nothing but the flag in its settings to tell that the accounts next to them are encrypted, see
 * `getPasscodeMode`. It says nothing without them, so it is set first: wherever a setup stops, encrypted accounts do not
 * pass for missing ones, and it need not be taken off when they could not be encrypted
 */
export default async function encryptAccounts() {
  await flagCustomServerPasscode();
  await sessionStorage.encryptEncryptable();
  // * a tab that has saved its settings meanwhile took it off. Not a reason to fail: the accounts are encrypted
  await flagCustomServerPasscode().catch((error) => log.error('flag', error));
}
