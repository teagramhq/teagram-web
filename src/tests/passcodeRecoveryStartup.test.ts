import {beforeAll, expect, it} from 'vitest';
import {IDBKeyRange, indexedDB} from 'fake-indexeddb';

import {getCommonDatabaseState} from '@config/databases/state';
import IDBStorage from '@lib/files/idb';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';

beforeAll(() => {
  (globalThis as any).indexedDB = indexedDB;
  (globalThis as any).IDBKeyRange = IDBKeyRange;
  (globalThis as any).Uint8Array = new TextEncoder().encode('').constructor;
});

it('requires a passcode at startup while storage migration recovery is pending', async() => {
  DeferredIsUsingPasscode.resetDeferred();
  await new IDBStorage(getCommonDatabaseState(), 'session').save('passcode', {
    verificationHash: new Uint8Array([1]),
    verificationSalt: new Uint8Array([2]),
    encryptionSalt: new Uint8Array([3]),
    recoveryPending: true
  });

  await import('@lib/commonStateStorage');

  await expect(DeferredIsUsingPasscode.isUsingPasscode()).resolves.toBe(true);
});
