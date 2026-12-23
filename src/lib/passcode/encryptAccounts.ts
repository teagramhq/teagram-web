import {getCommonDatabaseState} from '@config/databases/state';
import {getServerStoragePrefix} from '@config/serverContext';
import type {StateSettings} from '@config/state'; // * only the type: the module needs a `document`, workers have none
import IDBStorage from '@lib/files/idb';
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
  // * a tab of the previous build that has saved its settings meanwhile took it off
  await flagCustomServerPasscode().catch((cause) => {
    // * the accounts stay encrypted. `rollbackErrors` tells the worker so: it tries again and keeps the key until then
    throw Object.assign(new Error('Could not flag the passcode of a custom server'), {cause, rollbackErrors: [cause]});
  });
}
