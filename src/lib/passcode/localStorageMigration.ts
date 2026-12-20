import type {CommonDatabase} from '@config/databases/state';
import type EncryptedStorageLayer from '@lib/encryptedStorageLayer';
import type LocalStorageController from '@lib/localStorage';
import type {logger} from '@lib/logger';

type MigrationContext<Storage extends Record<string, any>> = {
  encryptableKeys: ReadonlySet<keyof Storage>,
  localStorageProxy: LocalStorageController<Storage>['localStorageProxy'],
  getEncryptedStorage: () => Promise<EncryptedStorageLayer<CommonDatabase>>,
  log: ReturnType<typeof logger>
};

export async function encrypt<Storage extends Record<string, any>>(context: MigrationContext<Storage>) {
  const encryptableKeys = Array.from(context.encryptableKeys.values());
  const values = await Promise.all(encryptableKeys.map((key) => context.localStorageProxy('getStrict', key)));

  const filteredEntries = encryptableKeys
  /*                    */.map((key, idx) => [key, values[idx]] as const)
  /*                    */.filter((entry) => entry[1]);

  const data = Object.fromEntries(filteredEntries);

  const encryptedStorage = await context.getEncryptedStorage();
  let mergeReceipt: Awaited<ReturnType<typeof encryptedStorage.mergeDecrypted>> | undefined;
  const removedKeys = new Set<keyof Storage>();

  try {
    mergeReceipt = await encryptedStorage.mergeDecrypted(data);

    // Let window clients have the values in cache while we delete them, they might not have the values yet tho
    for(const [key, value] of filteredEntries) {
      await context.localStorageProxy('set', {[key]: value}, /* onlyLocal = */true);
    }

    const staleKeys: string[] = [];
    const changedKeys: string[] = [];
    for(const [key, value] of filteredEntries) {
      const result = await context.localStorageProxy<'deleted' | 'missing' | 'changed'>('deleteIfValueMatches', key, value);
      if(result === 'deleted') {
        removedKeys.add(key as keyof Storage);
      } else {
        staleKeys.push(key as string);
        if(result === 'changed') changedKeys.push(key as string);
      }
    }

    if(staleKeys.length) await encryptedStorage.removeMergedEntriesMissingFromPlain(mergeReceipt, staleKeys);
    if(changedKeys.length) {
      throw new Error(`Local storage keys changed during encryption migration: ${changedKeys.join(', ')}`);
    }

    const remainingValues = await Promise.all(encryptableKeys.map((key) => context.localStorageProxy('getStrict', key)));
    const remainingKeys = encryptableKeys.filter((_, index) => remainingValues[index] !== undefined);
    if(remainingKeys.length) {
      throw new Error(`Local storage keys remain in plaintext after encryption migration: ${remainingKeys.join(', ')}`);
    }
  } catch(error) {
    const rollbackErrors: unknown[] = [];
    const failedRestoreNames = new Set<string>();

    for(let i = 0; i < encryptableKeys.length; ++i) {
      const key = encryptableKeys[i];
      if(!removedKeys.has(key)) continue;

      try {
        const restored = await context.localStorageProxy<boolean>(
          'restoreIfValueMatches',
          key,
          {present: false, value: undefined},
          {present: true, value: values[i]}
        );
        if(!restored) {
          // Roll back our copied snapshot so a later retry can migrate the newer plaintext value.
          context.log.warn(`skipped restoring local storage key ${String(key)} because it changed during migration rollback`);
        }
      } catch(rollbackError) {
        failedRestoreNames.add(key as string);
        rollbackErrors.push(rollbackError);
      }
    }

    if(mergeReceipt) {
      try {
        await encryptedStorage.rollbackMergeDecrypted(mergeReceipt, [], failedRestoreNames);
      } catch(rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }

    if(rollbackErrors.length) {
      const rollbackFailure = new Error('Could not roll back local storage encryption');
      (rollbackFailure as any).cause = error;
      (rollbackFailure as any).rollbackErrors = rollbackErrors;
      throw rollbackFailure;
    }

    throw error;
  }
}

export async function decrypt<Storage extends Record<string, any>>(context: MigrationContext<Storage>) {
  const encryptedStorage = await context.getEncryptedStorage();

  const encryptedSnapshot = await encryptedStorage.readDecryptedSnapshot();
  const entries = Object.entries(encryptedSnapshot.data);
  const filteredEntries = entries.filter((entry) => context.encryptableKeys.has(entry[0] as any)); // just in case
  const keys = filteredEntries.map(([key]) => key as keyof Storage);
  const previousValues = await Promise.all(keys.map((key) => context.localStorageProxy('get', key)));
  const data = Object.fromEntries(filteredEntries) as Partial<Storage>;
  const copiedEntries: {key: keyof Storage, value: any, previousValue: any}[] = [];

  try {
    for(let i = 0; i < keys.length; ++i) {
      const key = keys[i];
      const value = data[key];
      await context.localStorageProxy('set', {[key]: value});
      copiedEntries.push({key, value, previousValue: previousValues[i]});
    }
    await encryptedStorage.clearIfUnchanged(encryptedSnapshot);
  } catch(error) {
    const rollbackErrors: unknown[] = [];

    for(const {key, value, previousValue} of copiedEntries) {
      try {
        const restored = await context.localStorageProxy<boolean>(
          'restoreIfValueMatches',
          key,
          {present: true, value},
          {present: previousValue !== undefined, value: previousValue}
        );
        if(!restored) context.log.warn(`skipped restoring local storage key ${String(key)} because it changed during rollback`);
      } catch(rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }

    if(rollbackErrors.length) {
      const rollbackFailure = new Error('Could not roll back local storage decryption');
      (rollbackFailure as any).cause = error;
      (rollbackFailure as any).rollbackErrors = rollbackErrors;
      throw rollbackFailure;
    }

    throw error;
  }
}
