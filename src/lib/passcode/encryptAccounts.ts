import {getCommonDatabaseState} from '@config/databases/state';
import {getServerStoragePrefix} from '@config/serverContext';
import type {StateSettings} from '@config/state'; // * only the type: the module needs a `document`, workers have none
import IDBStorage from '@lib/files/idb';
import sessionStorage from '@lib/sessionStorage';

const flag: IDBStorage.Companion = {
  storeNames: ['localStorage__encrypted', 'session'],
  write: ({transaction}) => {
    const store = transaction.objectStore('session');
    const request: IDBRequest<StateSettings> = store.get('settings');
    request.onsuccess = () => {
      const settings = request.result;
      store.put({...settings, passcode: {...settings?.passcode, enabled: true}}, 'settings');
    };
  }
};

/**
 * The last step of enabling a passcode. The caller holds the passcode storage lock. \
 * A custom server has nothing but the flag in its settings to tell that the accounts next to them are encrypted, see
 * `getPasscodeMode`. Both are stored in one transaction: a settings save takes the flag off while there are no
 * encrypted accounts, and a setup that stops anywhere must not leave them without it, or they pass for missing ones
 */
export default async function encryptAccounts() {
  if(!getServerStoragePrefix()) return sessionStorage.encryptEncryptable();

  await sessionStorage.encryptEncryptable(flag);
  // * a tab of the previous build does take it off when it saves its settings, and might just have
  await new IDBStorage(getCommonDatabaseState(), 'session').save([], [], undefined, flag.write).catch((cause) => {
    // * the accounts stay encrypted. `rollbackErrors` tells the worker so: it tries again and keeps the key until then
    throw Object.assign(new Error('Could not flag the passcode of a custom server'), {cause, rollbackErrors: [cause]});
  });
}
