import {MOUNT_CLASS_TO} from '@config/debug';
import App from '@config/app';
import {logger} from '@lib/logger';
import sessionStorage from '@lib/sessionStorage';
import StaticUtilityClass from '@lib/staticUtilityClass';

import {AccountSessionData, ActiveAccountNumber} from '@lib/accounts/types';
import {MAX_ACCOUNTS} from '@lib/accounts/constants';
import bytesToHex from '@helpers/bytes/bytesToHex';
import randomize from '@helpers/array/randomize';
import {getServerStoragePrefix} from '@config/serverContext';

const log = logger('AccountController');

export class AccountController extends StaticUtilityClass {
  private static accountWriteQueues = new Map<string, Promise<void>>();

  static withAccountWriteLock<T>(accountNumber: ActiveAccountNumber, callback: () => Promise<T>) {
    const lockName = `${getServerStoragePrefix()}account-write:${accountNumber}`;
    if(typeof navigator !== 'undefined' && navigator.locks) {
      return navigator.locks.request(lockName, callback);
    }

    const previous = this.accountWriteQueues.get(lockName) || Promise.resolve();
    let release: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const queued = previous.then(() => current);
    this.accountWriteQueues.set(lockName, queued);
    return previous.then(callback).finally(() => {
      release();
      if(this.accountWriteQueues.get(lockName) === queued) this.accountWriteQueues.delete(lockName);
    });
  }

  static async getTotalAccounts() {
    const promises = ([1, 2, 3, 4] as const).map((accountNumber) => this.get(accountNumber));
    const allAccountsData = await Promise.all(promises);
    return allAccountsData.filter((accountData) => !!accountData.userId).length;
  }

  static async getUnencryptedTotalAccounts() {
    return sessionStorage.get('number_of_accounts');
  }

  static async getUserIds() {
    const promises = ([1, 2, 3, 4] as const).map((accountNumber) => this.get(accountNumber));
    const allAccountsData = await Promise.all(promises);
    return allAccountsData.map((accountData) => accountData.userId).filter(Boolean);
  }

  static async hasUserIdInOtherAccounts(accountNumber: ActiveAccountNumber, userId: PeerId) {
    const otherAccounts = await Promise.all(([1, 2, 3, 4] as ActiveAccountNumber[])
    .filter((otherAccountNumber) => otherAccountNumber !== accountNumber)
    .map((otherAccountNumber) => this.get(otherAccountNumber)));
    return otherAccounts.some((otherAccountData) => String(otherAccountData.userId) === String(userId));
  }

  static async get(accountNumber: ActiveAccountNumber, updating?: boolean) {
    const key = `account${accountNumber}` as `account${ActiveAccountNumber}`;
    let data: AccountSessionData = await sessionStorage.get(key) as AccountSessionData || {} as AccountSessionData;

    if(!updating && this.hasMissingData(data)) {
      data = await this.fillMissingDataForAccount(accountNumber) || data;
    }

    return data;
  }

  private static hasMissingData(data: AccountSessionData) {
    return (!data.auth_key_fingerprint && !!data[`dc${App.baseDcId}_auth_key`]) ||
      (!data.push_key && !!data.userId);
  }

  static fillMissingData(data: AccountSessionData) {
    return [
      this.fillFingerprint(data),
      this.fillPushKey(data)
    ].some(Boolean);
  }

  private static async fillMissingDataForAccount(accountNumber: ActiveAccountNumber) {
    return this.withAccountWriteLock(accountNumber, async() => {
      const key = `account${accountNumber}` as `account${ActiveAccountNumber}`;
      const data = await sessionStorage.getFresh(key) as AccountSessionData | undefined;
      if(!data || !this.fillMissingData(data)) return data;

      await this.saveAccountData(accountNumber, data);
      return data;
    });
  }

  static fillFingerprint(data: AccountSessionData) {
    if(!data.auth_key_fingerprint) {
      const authKey = data[`dc${App.baseDcId}_auth_key`];
      if(!authKey) {
        return false;
      }

      data.auth_key_fingerprint = authKey ? authKey.slice(0, 8) : undefined;
      return true;
    }

    return false;
  }

  static fillPushKey(data: AccountSessionData) {
    if(!data.push_key && data.userId) {
      data.push_key = bytesToHex(randomize(new Uint8Array(256)));
      return true;
    }

    return false;
  }

  static async update(accountNumber: ActiveAccountNumber, data: Partial<AccountSessionData>, overrideAll = false) {
    const updatedData = await this.withAccountWriteLock(accountNumber, async() => {
      const prevData = await sessionStorage.getFresh(`account${accountNumber}`) || {} as AccountSessionData;

      const updatedData = {
        ...(overrideAll ? {} : prevData),
        ...data
      };

      this.fillMissingData(updatedData);

      await this.saveAccountData(accountNumber, updatedData);
      return updatedData;
    });

    void this.getTotalAccounts()
    .then((number_of_accounts) => sessionStorage.set({number_of_accounts}))
    .catch((error) => log.error('failed to refresh number_of_accounts', error));

    return updatedData;
  }

  /** Called with the account write lock held. */
  static async saveAccountData(accountNumber: ActiveAccountNumber, data: AccountSessionData) {
    const syncLegacy = accountNumber === 1 ? () => this.updateStorageForLegacy(data, true) : undefined;
    await sessionStorage.set({[`account${accountNumber}`]: data}, false, syncLegacy);
    await sessionStorage.flush();
  }

  /**
   * Shifts 4 -> 3, 3 -> 2 ... depending on which account you need to delete
   * @param upTo Account to delete basically
   */
  static async shiftAccounts(upTo: ActiveAccountNumber) {
    for(let i = upTo; i <= MAX_ACCOUNTS; i++) {
      const accountNumber = i as ActiveAccountNumber;
      await sessionStorage.delete(`account${accountNumber}`);

      if(i < MAX_ACCOUNTS) {
        const nextAccountNumber = (i + 1) as ActiveAccountNumber;
        const toMove = await this.get(nextAccountNumber);
        toMove.userId && (await this.update(i as ActiveAccountNumber, toMove, true));
      }
    }

    await sessionStorage.flush();
  }

  /**
   * Use `null` when needing to remove the values (e.g. when enabling passcode)
   */
  static async updateStorageForLegacy(accountData: Partial<AccountSessionData> | null, migrationLockHeld = false) {
    const {updateLegacyStorage} = await import('@lib/accounts/legacyStorage');
    return updateLegacyStorage(accountData, migrationLockHeld, sessionStorage);
  }
}

MOUNT_CLASS_TO.AccountController = AccountController;

export default AccountController;
