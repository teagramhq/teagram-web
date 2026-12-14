import type {ActiveAccountNumber} from '@lib/accounts/types';
import AccountController from '@lib/accounts/accountController';
import {AppStoragesManager} from '@appManagers/appStoragesManager';
import commonStateStorage from '@lib/commonStateStorage';
import EncryptedStorageLayer from '@lib/encryptedStorageLayer';
import {getCommonDatabaseState} from '@config/databases/state';
import CacheStorageController from '@lib/files/cacheStorage';
import {IDB} from '@lib/files/idb';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import {saveEncryptionKeyForHandoff} from '@lib/passcode/keyHandoff';
import sessionStorage from '@lib/sessionStorage';
import type {TrueDcId} from '@types';
import {clearGuestCredentialsForAccount} from '@lib/guestCredentialStorage';

export async function clearGuestAccountLocalState(
  accountNumber: ActiveAccountNumber,
  totalAccounts: number,
  migrateAccountTo?: ActiveAccountNumber,
  beforeClose?: () => Promise<void>
) {
  if(totalAccounts <= 1 && accountNumber === 1 && !migrateAccountTo) {
    const keys: Parameters<typeof sessionStorage['delete']>[0][] = [
      'account1',
      'dc',
      'server_time_offset',
      'xt_instance',
      'user_auth',
      // 'state_id',
      'k_build',
      'auth_key_fingerprint'
    ];
    for(let i = 1; i <= 5; ++i) {
      keys.push(`dc${i as TrueDcId}_server_salt`);
      keys.push(`dc${i as TrueDcId}_auth_key`);
      keys.push(`dc${i as TrueDcId}_hash`); // WebA only
    }

    await Promise.all(keys.map((key) => sessionStorage.delete(key)));
    await sessionStorage.flush();
    await Promise.all([
      AppStoragesManager.clearAllStoresForAccount(1),
      AppStoragesManager.clearSessionStores(),
      commonStateStorage.clear(),
      EncryptedStorageLayer.getInstance(getCommonDatabaseState(), 'localStorage__encrypted').clear(),
      CacheStorageController.deleteAllStorages()
    ]);
  } else {
    // * the slots are read before either shifts: the databases move with the accounts they were shifted with
    const ownSlots = await AccountController.getOwnSlotsFrom(accountNumber);
    await AccountController.shiftAccounts(accountNumber, ownSlots);
    await AppStoragesManager.shiftStorages(ownSlots);

    if(await DeferredIsUsingPasscode.isUsingPasscode()) {
      // Keep the screen unlocked even if the user logs out: tab scoped, never on disk.
      await saveEncryptionKeyForHandoff();
    }
  }

  await beforeClose?.();
  IDB.closeDatabases();
}

export async function clearInvalidatedGuestAccount(accountNumber: ActiveAccountNumber, userId?: PeerId, beforeClose?: () => Promise<void>) {
  const totalAccounts = await AccountController.getTotalAccounts();
  const accountNumberOnlyCredentialCleanup = userId === undefined ? false :
    await AccountController.hasUserIdInOtherAccounts(accountNumber, userId);
  await Promise.all([
    clearGuestCredentialsForAccount(userId, accountNumber, accountNumberOnlyCredentialCleanup),
    clearGuestAccountLocalState(accountNumber, totalAccounts, undefined, beforeClose)
  ]);
}
