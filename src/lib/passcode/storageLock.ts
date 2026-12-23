import {getCommonDatabaseState} from '@config/databases/state';
import {getServerStoragePrefix} from '@config/serverContext';
import type {StateSettings} from '@config/state';
import type {PasscodeStorageValue} from '@lib/commonStateStorage';
import noop from '@helpers/noop';
import IDBStorage from '@lib/files/idb';
import {logger} from '@lib/logger';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';

export class PasscodeStorageError extends Error {
  constructor(cause?: unknown, message = cause ? 'The passcode storage is unavailable' : 'The passcode was changed or removed') {
    super(message);
    this.name = 'PasscodeStorageError';
    (this as any).cause = cause;
  }
}

export const log = logger('passcode-storage');
let fallbackQueue: Promise<unknown>;

/**
 * The one cross-tab lock over everything the passcode protects: every write to the encrypted or the unencrypted
 * store, and every passcode transition. Writes to the unencrypted store share it, everything else is exclusive. \
 * It is the innermost lock and is not reentrant: never wait for an account slot lock or for the key while holding it. \
 * Rejects with `PasscodeStorageError` when the lock is refused, so a write that was not made does not pass for a stored one
 */
export function withPasscodeStorageLock<T>(callback: () => Promise<T>, mode: LockMode = 'exclusive'): Promise<T> {
  if(typeof navigator !== 'undefined' && navigator.locks) {
    let granted = false;
    return navigator.locks.request(`${getServerStoragePrefix()}passcode-storage`, {mode}, () => {
      granted = true;
      return callback();
    }).catch((error) => {
      throw granted ? error : new PasscodeStorageError(error);
    });
  }

  if(!fallbackQueue) {
    log.warn('Web Locks are unavailable');
    fallbackQueue = Promise.resolve();
  }

  const result = fallbackQueue.then(callback);
  fallbackQueue = result.then(noop, noop);
  return result;
}

/**
 * The passcode mode of what is on disk. The encrypted record of the accounts is written when the passcode is enabled
 * and removed with it. \
 * The page of a custom server keeps the passcode itself in the database of the default one, so in its own database the
 * settings tell that there is one: `isFlagged`
 */
export function getPasscodeMode(passcode: PasscodeStorageValue, hasRecord: boolean, isFlagged?: boolean) {
  // * a setup that has not finished may have encrypted stores already, before the record of the accounts
  // * a record left behind without the passcode itself is dead
  return !!(passcode?.recoveryPending || passcode?.loggingOut || ((passcode || isFlagged) && hasRecord));
}

/** Whether the passcode is on, or being set up, according to the disk: this tab might not have heard of a change */
export async function isPasscodeStoragePersisted() {
  const db = getCommonDatabaseState();
  let passcode: PasscodeStorageValue;
  try {
    const session = new IDBStorage(db, 'session');
    passcode = await session.get('passcode', undefined, true) as PasscodeStorageValue;
    const isFlagged = getServerStoragePrefix() && (await session.get('settings') as StateSettings)?.passcode?.enabled;
    return getPasscodeMode(passcode, (!!passcode || isFlagged) && !!(await new IDBStorage(db, 'localStorage__encrypted').getAllKeys()).length, isFlagged);
  } catch(error) {
    // * not every caller fails with it. The record of the accounts is read only once there is a passcode
    log.error('mode', passcode ? 'accounts' : 'passcode', error);
    // * without the mode nothing may be written, and the write must not pass for a stored one
    throw new PasscodeStorageError(error);
  }
}

/** Writes to the unencrypted store that wait for the same lock */
let batch: {writes: (() => Promise<unknown>)[], done: Promise<void>};

/**
 * Writes to the store the passcode mode asks for. A tab that still believes the passcode is off, while
 * another one has enabled it, writes nothing. \
 * Writes made together share the lock and the check: a batch of messages is saved to several stores at once
 */
export async function writePasscodeStorage<T>(writePlain: () => Promise<T>, writeEncrypted: () => Promise<T>) {
  if(!await DeferredIsUsingPasscode.isUsingPasscode()) {
    if(!batch) {
      const writes: (typeof batch)['writes'] = [];
      const close = () => {
        batch = undefined;
      };
      batch = {writes, done: withPasscodeStorageLock(async() => {
        close();
        // * this very worker has enabled the passcode while the writes were waiting for the lock
        if(DeferredIsUsingPasscode.isUsingPasscodeUndeferred() !== false) return;
        if(await isPasscodeStoragePersisted()) throw new PasscodeStorageError();
        await Promise.allSettled(writes.map((write) => write()));
      }, 'shared')};
      batch.done.catch(close); // * the lock can be refused
    }

    let written: Promise<T>;
    batch.writes.push(() => written = writePlain());
    await batch.done;
    if(written) return written;
  }

  return writeEncrypted();
}
