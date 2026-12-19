import bytesCmpConstTime from '@helpers/bytes/bytesCmpConstTime';
import {joinDeepPath} from '@helpers/object/setDeepProperty';
import {setAppSettingsSilent, useAppSettings} from '@stores/appSettings';
import {SETTINGS_INIT} from '@config/state';

import AccountController from '@lib/accounts/accountController';
import commonStateStorage from '@lib/commonStateStorage';
import CacheStorageController from '@lib/files/cacheStorage';
import PasscodeLockScreenController from '@components/passcodeLock/passcodeLockScreenController';
import {useLockScreenHotReloadGuard} from '@lib/solidjs/hotReloadGuard';

import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import EncryptionKeyStore from '@lib/passcode/keyStore';
import {isPasscodeStorageEnabledPersisted, withPasscodeStorageMigrationLock} from '@lib/passcode/storageMigrationLock';
import {createEncryptionArtifactsForPasscode, deriveEncryptionKey, hashPasscode} from '@lib/passcode/utils';
import {blockSnapshotReads, snapshotReadGuard, unblockSnapshotReads, withPasscodeSnapshotLock} from '@lib/chatPageSnapshot';

export type PasscodeActions = ReturnType<typeof usePasscodeActions>;

export function usePasscodeActions() {
  const {rootScope, apiManagerProxy} = useLockScreenHotReloadGuard();


  async function disableCacheStorages() {
    CacheStorageController.temporarilyToggle(false);
    await apiManagerProxy.invoke('toggleCacheStorage', false);
    await apiManagerProxy.serviceMessagePort.invoke('toggleCacheStorage', false);
  }

  async function enableCacheStorages() {
    CacheStorageController.temporarilyToggle(true);
    await apiManagerProxy.invoke('toggleCacheStorage', true);
    await apiManagerProxy.serviceMessagePort.invoke('toggleCacheStorage', true);
  }

  async function clearCacheStorages() {
    await CacheStorageController.clearEncryptableStorages();

    CacheStorageController.resetOpenEncryptableCacheStorages();
    await Promise.all([
      apiManagerProxy.invoke('resetEncryptableCacheStorages', void 0),
      apiManagerProxy.serviceMessagePort.invoke('resetEncryptableCacheStorages', void 0)
    ]);
  }

  async function lockForPasscodeRecovery() {
    const errors: unknown[] = [];
    try {
      await apiManagerProxy.invoke('toggleLockOthers', true);
    } catch(error) {
      errors.push(error);
    }

    try {
      await PasscodeLockScreenController.lock();
    } catch(error) {
      errors.push(error);
    }

    return errors;
  }

  async function enablePasscode(passcode: string) {
    return withPasscodeSnapshotLock(() =>
      withPasscodeStorageMigrationLock(() => enablePasscodeLocked(passcode))
    );
  }

  async function enablePasscodeLocked(passcode: string) {
    if(await isPasscodeStorageEnabledPersisted()) throw new Error('A passcode is already enabled');

    const {verificationHash, verificationSalt, encryptionSalt, encryptionKey} =
      await createEncryptionArtifactsForPasscode(passcode);

    passcode = ''; // forget

    const passcodeData = {verificationHash, verificationSalt, encryptionSalt, recoveryPending: true};

    const snapshotGuard = blockSnapshotReads();
    try {
      await apiManagerProxy.invoke('preparePasscodeSnapshots', snapshotGuard);
      await commonStateStorage.set({passcode: passcodeData});
    } catch(error) {
      try {
        await apiManagerProxy.invoke('resumePasscodeSnapshots', snapshotGuard);
        unblockSnapshotReads(snapshotGuard);
      } catch(cleanupError) {
        console.error('failed to resume chat page snapshots', cleanupError);
      }
      throw error;
    }

    await disableCacheStorages();
    await clearCacheStorages();

    const togglePayload = {
      isUsingPasscode: true,
      encryptionKey
    };
    let mainWorkerAttempted = false;
    let serviceWorkerAttempted = false;
    try {
      mainWorkerAttempted = true;
      await apiManagerProxy.invoke('toggleUsingPasscode', {...togglePayload, migrationLockHeld: true});
      serviceWorkerAttempted = true;
      await apiManagerProxy.serviceMessagePort.invoke('toggleUsingPasscode', {type: 'full', ...togglePayload});
    } catch(error) {
      const rollbackErrors: unknown[] = [];

      if(mainWorkerAttempted) {
        try {
          await apiManagerProxy.invoke('toggleUsingPasscode', {isUsingPasscode: false, migrationLockHeld: true});
        } catch(rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }

      if(serviceWorkerAttempted) {
        try {
          await apiManagerProxy.serviceMessagePort.invoke('toggleUsingPasscode', {type: 'full', isUsingPasscode: false});
        } catch(rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }

      if(rollbackErrors.length) {
        const recoveryErrors: unknown[] = [];

        try {
          await apiManagerProxy.invoke('toggleUsingPasscode', {...togglePayload, migrationLockHeld: true});
        } catch(recoveryError) {
          recoveryErrors.push(recoveryError);
        }

        try {
          await apiManagerProxy.serviceMessagePort.invoke('toggleUsingPasscode', {type: 'full', ...togglePayload});
        } catch(recoveryError) {
          recoveryErrors.push(recoveryError);
        }

        EncryptionKeyStore.save(encryptionKey);

        if(recoveryErrors.length) {
          recoveryErrors.push(...await lockForPasscodeRecovery());
          DeferredIsUsingPasscode.resetDeferred();

          const recoveryFailure = new Error('Passcode enable recovery failed');
          (recoveryFailure as any).cause = error;
          (recoveryFailure as any).rollbackErrors = rollbackErrors;
          (recoveryFailure as any).recoveryErrors = recoveryErrors;
          throw recoveryFailure;
        }

        DeferredIsUsingPasscode.resolveDeferred(true);
      } else {
        const cleanupErrors: unknown[] = [];

        try {
          await commonStateStorage.delete('passcode');
        } catch(cleanupError) {
          cleanupErrors.push(cleanupError);
        }

        try {
          await enableCacheStorages();
        } catch(cleanupError) {
          cleanupErrors.push(cleanupError);
        }

        try {
          await apiManagerProxy.invoke('resumePasscodeSnapshots', snapshotGuard);
        } catch(cleanupError) {
          cleanupErrors.push(cleanupError);
        } finally {
          unblockSnapshotReads(snapshotGuard);
        }

        if(cleanupErrors.length) {
          const rollbackFailure = new Error('Passcode enable was rolled back but cleanup did not finish');
          (rollbackFailure as any).cause = error;
          (rollbackFailure as any).cleanupErrors = cleanupErrors;
          throw rollbackFailure;
        }

        throw error;
      }
    }

    const [, setAppSettings] = useAppSettings();
    try {
      await setAppSettings('passcode', 'enabled', true);
      const state = await rootScope.managers.appStateManager.getState();
      if(!state.settings) throw new Error('Passcode settings are unavailable for durable persistence');
      await commonStateStorage.setDurably({settings: state.settings});
      EncryptionKeyStore.save(encryptionKey);
      DeferredIsUsingPasscode.resolveDeferred(true);
      await AccountController.updateStorageForLegacy(null, true); // remove access keys from unencrypted local storage
      await commonStateStorage.set({passcode: {...passcodeData, recoveryPending: false}});
    } catch(error) {
      const lockErrors = await lockForPasscodeRecovery();

      EncryptionKeyStore.save(encryptionKey);
      DeferredIsUsingPasscode.resetDeferred();

      const recoveryFailure = new Error('Passcode recovery state could not be committed; startup recovery remains enabled');
      (recoveryFailure as any).cause = error;
      if(lockErrors.length) (recoveryFailure as any).lockErrors = lockErrors;
      throw recoveryFailure;
    }

    rootScope.dispatchEvent('toggle_using_passcode', true);

    await enableCacheStorages();
  }

  async function verifyPasscode(passcode: string, passcodeData: {
    verificationHash?: Uint8Array,
    verificationSalt?: Uint8Array
  } | undefined) {
    if(!passcodeData?.verificationHash || !passcodeData?.verificationSalt) return false;

    const hashed = await hashPasscode(passcode, passcodeData.verificationSalt);
    return bytesCmpConstTime(hashed, passcodeData.verificationHash);
  }

  async function isMyPasscode(passcode: string) {
    const passcodeData = await commonStateStorage.get('passcode', false);
    const isPasscodeCorrect = await verifyPasscode(passcode, passcodeData);
    passcode = ''; // forget
    return isPasscodeCorrect;
  }

  async function disablePasscode() {
    return withPasscodeSnapshotLock(() =>
      withPasscodeStorageMigrationLock(disablePasscodeLocked)
    );
  }

  async function disablePasscodeLocked() {
    const snapshotGuard = snapshotReadGuard();
    if(snapshotGuard === undefined) throw new Error('Chat page snapshot guard is unavailable');

    await disableCacheStorages();
    await clearCacheStorages();

    await apiManagerProxy.invoke('toggleUsingPasscode', {isUsingPasscode: false, migrationLockHeld: true});
    await apiManagerProxy.serviceMessagePort.invoke('toggleUsingPasscode', {type: 'full', isUsingPasscode: false});

    const [, setAppSettings] = useAppSettings();
    await setAppSettings('passcode', 'enabled', false);
    rootScope.dispatchEvent('toggle_using_passcode', false);

    EncryptionKeyStore.save(null);
    DeferredIsUsingPasscode.resolveDeferred(false);

    await enableCacheStorages();

    try {
      await commonStateStorage.delete('passcode');

      // Reverse the legacy-storage strip performed when enabling the passcode.
      // Skip account backfill here; it takes account-write while this flow holds the migration lock.
      await AccountController.updateStorageForLegacy(await AccountController.get(1, true), true);
    } finally {
      try {
        await apiManagerProxy.invoke('resumePasscodeSnapshots', snapshotGuard);
      } finally {
        unblockSnapshotReads(snapshotGuard);
      }
    }
  }

  /**
   * Note: Re-encrypts everything with a different hash even if the passcode is the same
   */
  async function changePasscode(passcode: string) {
    return withPasscodeStorageMigrationLock(() => changePasscodeLocked(passcode));
  }

  async function changePasscodeLocked(passcode: string) {
    const {verificationHash, verificationSalt, encryptionSalt, encryptionKey} =
      await createEncryptionArtifactsForPasscode(passcode);
    passcode = ''; // forget

    const toStore = {
      verificationHash,
      verificationSalt,
      encryptionSalt
    }

    await disableCacheStorages();
    await clearCacheStorages();

    await apiManagerProxy.invoke('changePasscode', {
      toStore,
      encryptionKey,
      migrationLockHeld: true
    });
    await apiManagerProxy.serviceMessagePort.invoke('saveEncryptionKey', encryptionKey);

    EncryptionKeyStore.save(encryptionKey);

    await enableCacheStorages();
    // Just to set local cache, not really needed)
    await commonStateStorage.set({
      passcode: toStore
    }, true);
  }

  /**
   * Warning! don't call on an unverified password
   */
  async function unlockWithPasscode(passcode: string) {
    return withPasscodeStorageMigrationLock(() => unlockWithPasscodeLocked(passcode));
  }

  async function unlockWithPasscodeLocked(passcode: string) {
    const passcodeData = await commonStateStorage.get('passcode', false);
    if(!passcodeData?.encryptionSalt) throw new Error('No encryption salt found in storage');

    if(!await verifyPasscode(passcode, passcodeData)) {
      passcode = ''; // forget
      throw new Error('Incorrect passcode');
    }

    const encryptionKey = await deriveEncryptionKey(passcode, passcodeData.encryptionSalt);
    passcode = ''; // forget

    if(passcodeData.recoveryPending) {
      try {
        await apiManagerProxy.invoke('toggleUsingPasscode', {isUsingPasscode: true, encryptionKey, migrationLockHeld: true});
        await apiManagerProxy.serviceMessagePort.invoke('toggleUsingPasscode', {type: 'full', isUsingPasscode: true, encryptionKey});

        const settings = await commonStateStorage.getStrict('settings');
        const currentSettings = settings === undefined ? SETTINGS_INIT : settings;
        const recoveredSettings = {...currentSettings, passcode: {...currentSettings.passcode, enabled: true}};
        await commonStateStorage.setDurably({settings: recoveredSettings});
        setAppSettingsSilent(recoveredSettings);
        if(apiManagerProxy.hasSentAllStates) {
          const [, setAppSettings] = useAppSettings();
          await setAppSettings('passcode', 'enabled', true);
        }
        EncryptionKeyStore.save(encryptionKey);
        DeferredIsUsingPasscode.resolveDeferred(true);
        await AccountController.updateStorageForLegacy(null, true); // remove access keys from unencrypted local storage
        await enableCacheStorages();
        await commonStateStorage.set({passcode: {...passcodeData, recoveryPending: false}});
      } catch(error) {
        const lockErrors = await lockForPasscodeRecovery();

        EncryptionKeyStore.save(encryptionKey);
        DeferredIsUsingPasscode.resetDeferred();

        const recoveryFailure = new Error('Passcode startup recovery did not finish');
        (recoveryFailure as any).cause = error;
        if(lockErrors.length) (recoveryFailure as any).lockErrors = lockErrors;
        throw recoveryFailure;
      }
      rootScope.dispatchEvent('toggle_using_passcode', true);
    } else {
      EncryptionKeyStore.save(encryptionKey);
      await apiManagerProxy.invoke('saveEncryptionKey', encryptionKey);
      // Make sure we resolve the DeferredIsUsingPasscode as there is no storage available in SW to get the value
      await apiManagerProxy.serviceMessagePort.invoke('toggleUsingPasscode', {type: 'full', isUsingPasscode: true, encryptionKey});
    }

    apiManagerProxy.invokeVoid('toggleLockOthers', false);
  }

  return {
    enablePasscode,
    isMyPasscode,
    disablePasscode,
    changePasscode,
    unlockWithPasscode
  };
}
