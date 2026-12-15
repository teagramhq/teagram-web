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

/**
 * Where the accounts that stayed signed in moved to when the slots shifted (see AccountController.getSlotMoves)
 */
export type SlotMoves = Partial<Record<ActiveAccountNumber, ActiveAccountNumber>>;

export type GuestAccountLocalCleanupOptions = {
  expectedSlotUserId?: PeerId,
  migrateAccountFrom?: ActiveAccountNumber,
  beforeClear?: () => Promise<void>,
  beforeClose?: () => Promise<void>
};

/**
 * The sign-out found its slot changed (Web A took it for its own account) before anything was removed
 */
export function createSlotChangedError() {
  return Object.assign(new Error('Account slot changed before local cleanup'), {type: 'GUEST_ACCOUNT_SLOT_CHANGED'});
}

export async function clearGuestAccountLocalState(
  accountNumber: ActiveAccountNumber,
  {expectedSlotUserId, migrateAccountFrom, beforeClear, beforeClose}: GuestAccountLocalCleanupOptions = {}
): Promise<SlotMoves> {
  let fullWipe = false;
  const moves = await AccountController.withSlotsLocked(accountNumber, async() => {
    // * the slot can move while this tab waits for the locks: only clear the account captured by its caller
    if(!(await AccountController.holds(accountNumber, expectedSlotUserId))) throw createSlotChangedError();
    await beforeClear?.();

    // * The shared wipe is safe only while every slot is locked and still empty of another account's data.
    // * Recheck here because another tab can sign in after the caller counted accounts.
    if(
      accountNumber === 1 &&
      !migrateAccountFrom &&
      !(await AccountController.hasForeignAccount()) &&
      !(await AccountController.hasOtherAccounts(accountNumber))
    ) {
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
      fullWipe = true;
      return {};
    }

    // * A Web A account in the slot is not this client's to shift.
    const ownSlots = await AccountController.getOwnSlotsFrom(accountNumber);
    if(ownSlots[0] !== accountNumber) throw createSlotChangedError();
    await AccountController.shiftAccounts(accountNumber, ownSlots);
    // * the databases move with the accounts they were shifted with
    await AppStoragesManager.shiftStorages(ownSlots);
    return AccountController.getSlotMoves(ownSlots);
  }, migrateAccountFrom === undefined ? [] : [migrateAccountFrom]);

  if(!fullWipe && await DeferredIsUsingPasscode.isUsingPasscode()) {
    // Keep the screen unlocked even if the user logs out: tab scoped, never on disk.
    await saveEncryptionKeyForHandoff();
  }

  await beforeClose?.();
  IDB.closeDatabases();
  return moves;
}

export async function clearInvalidatedGuestAccount(
  accountNumber: ActiveAccountNumber,
  userId: PeerId | undefined,
  expectedSlotUserId: PeerId | undefined,
  beforeClose?: () => Promise<void>
): Promise<SlotMoves> {
  const accountNumberOnlyCredentialCleanup = userId === undefined ? false :
    await AccountController.hasUserIdInOtherAccounts(accountNumber, userId);
  const moves = await clearGuestAccountLocalState(accountNumber, {
    expectedSlotUserId,
    beforeClear: () => clearGuestCredentialsForAccount(userId, accountNumber, accountNumberOnlyCredentialCleanup),
    beforeClose
  });
  return moves;
}
