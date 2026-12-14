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

/**
 * The sign-out found its slot changed (Web A took it for its own account) before anything was removed
 */
export function createSlotChangedError() {
  return Object.assign(new Error('Account slot changed before local cleanup'), {type: 'GUEST_ACCOUNT_SLOT_CHANGED'});
}

export async function clearGuestAccountLocalState(
  accountNumber: ActiveAccountNumber,
  totalAccounts: number,
  migrateAccountTo?: ActiveAccountNumber,
  beforeClose?: () => Promise<void>
): Promise<SlotMoves> {
  let moves: SlotMoves = {};
  // * the full wipe clears what every slot shares, so only a sign-out with no other account left in any slot takes it.
  // * A Web A account of the test servers in another slot is not signed in here, but its slot is kept all the same
  if(
    totalAccounts <= 1 &&
    accountNumber === 1 &&
    !migrateAccountTo &&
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
  } else {
    // * the slots are read under the write locks from this one on, after the writes already asked for have landed, and
    // * the shift runs under them too: a Web A account that takes a slot while this waits is seen by the check below
    moves = await AccountController.withSlotsLocked(accountNumber, async() => {
      // * the plan is only for a slot still this client's: a Web A account in it means the slots read are not the ones to shift
      const ownSlots = await AccountController.getOwnSlotsFrom(accountNumber);
      if(ownSlots[0] !== accountNumber) throw createSlotChangedError();
      await AccountController.shiftAccounts(accountNumber, ownSlots);
      // * the databases move with the accounts they were shifted with
      await AppStoragesManager.shiftStorages(ownSlots);
      return AccountController.getSlotMoves(ownSlots);
    });

    if(await DeferredIsUsingPasscode.isUsingPasscode()) {
      // Keep the screen unlocked even if the user logs out: tab scoped, never on disk.
      await saveEncryptionKeyForHandoff();
    }
  }

  await beforeClose?.();
  IDB.closeDatabases();
  return moves;
}

export async function clearInvalidatedGuestAccount(
  accountNumber: ActiveAccountNumber,
  userId?: PeerId,
  beforeClose?: () => Promise<void>
): Promise<SlotMoves> {
  const totalAccounts = await AccountController.getTotalAccounts();
  const accountNumberOnlyCredentialCleanup = userId === undefined ? false :
    await AccountController.hasUserIdInOtherAccounts(accountNumber, userId);
  const [, moves] = await Promise.all([
    clearGuestCredentialsForAccount(userId, accountNumber, accountNumberOnlyCredentialCleanup),
    clearGuestAccountLocalState(accountNumber, totalAccounts, undefined, beforeClose)
  ]);
  return moves;
}
