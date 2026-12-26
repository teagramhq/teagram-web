import bytesCmpConstTime from '@helpers/bytes/bytesCmpConstTime';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {joinDeepPath} from '@helpers/object/setDeepProperty';
import settleAll from '@helpers/settleAll';
import {setAppSettingsSilent, useAppSettings} from '@stores/appSettings';
import {SETTINGS_INIT} from '@config/state';
import {getActiveServerId} from '@config/serverContext';

import AccountController from '@lib/accounts/accountController';
import commonStateStorage, {type PasscodeStorageValue} from '@lib/commonStateStorage';
import CacheStorageController from '@lib/files/cacheStorage';
import PasscodeLockScreenController from '@components/passcodeLock/passcodeLockScreenController';
import {useLockScreenHotReloadGuard} from '@lib/solidjs/hotReloadGuard';

import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import EncryptionKeyStore from '@lib/passcode/keyStore';
import {isPasscodeStoragePersisted, PasscodeStorageError, withPasscodeStorageLock} from '@lib/passcode/storageLock';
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
    await settleAll([
      apiManagerProxy.invoke('toggleCacheStorage', true),
      apiManagerProxy.serviceMessagePort.invoke('toggleCacheStorage', true)
    ]);
  }

  async function clearCacheStorages() {
    await CacheStorageController.clearEncryptableStorages();

    CacheStorageController.resetOpenEncryptableCacheStorages();
    await Promise.all([
      apiManagerProxy.invoke('resetEncryptableCacheStorages', void 0),
      apiManagerProxy.serviceMessagePort.invoke('resetEncryptableCacheStorages', void 0)
    ]);
  }

  /**
   * The caches are given back however the callback ends: the service worker is shared, so left off they would hang
   * the reads and the saves of every tab. A change or a removal can be refused because another tab has made one first
   */
  async function withCacheStoragesDisabled(callback: () => Promise<void>) {
    try {
      await disableCacheStorages();
      await clearCacheStorages();
      await callback();
    } catch(error) {
      await enableCacheStorages().catch((enableError) => console.error('failed to enable cache storages', enableError));
      throw error;
    }

    await enableCacheStorages();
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

  /**
   * Ends the recovery of this very setup. Another tab might have removed or replaced the passcode meanwhile: what it
   * has stored stays, and this tab, left with a key that opens nothing, must not pass for one that has set it up
   */
  function finishPasscodeSetup(setup: PasscodeStorageValue) {
    return withPasscodeStorageLock(async() => {
      const stored = await commonStateStorage.get('passcode', false);
      if(!stored || !bytesCmpConstTime(stored.encryptionSalt, setup.encryptionSalt)) throw new PasscodeStorageError();
      if(!stored.recoveryPending) {
        console.info('another tab has ended the passcode setup');
        return;
      }

      await commonStateStorage.set({passcode: {...stored, recoveryPending: false}});
    });
  }

  async function enablePasscode(passcode: string) {
    return withPasscodeSnapshotLock(() => enablePasscodeLocked(passcode));
  }

  async function enablePasscodeLocked(passcode: string) {
    const managers = bindManagersToSession(rootScope.managers);
    const {verificationHash, verificationSalt, encryptionSalt, encryptionKey} =
      await createEncryptionArtifactsForPasscode(passcode);

    passcode = ''; // forget

    const passcodeData = {verificationHash, verificationSalt, encryptionSalt, recoveryPending: true};

    // * another tab has enabled it already: replacing its salts would lock its data away
    if(await isPasscodeStoragePersisted()) throw new PasscodeStorageError();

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
      await apiManagerProxy.invoke('toggleUsingPasscode', togglePayload);
      serviceWorkerAttempted = true;
      await apiManagerProxy.serviceMessagePort.invoke('toggleUsingPasscode', {type: 'full', ...togglePayload});
    } catch(error) {
      const rollbackErrors: unknown[] = [];

      if(mainWorkerAttempted) {
        try {
          await apiManagerProxy.invoke('toggleUsingPasscode', {isUsingPasscode: false});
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
          await apiManagerProxy.invoke('toggleUsingPasscode', togglePayload);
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
      const state = await managers.appStateManager.getState();
      if(!state.settings) throw new Error('Passcode settings are unavailable for durable persistence');
      // * on a custom server this store is the default one's: its other settings are not this server's to replace
      const stored = await commonStateStorage.getStrict('settings');
      // * whole where it holds none: a record of the passcode alone would start a new server with no themes
      await commonStateStorage.setDurably({settings: {...(stored ?? SETTINGS_INIT), passcode: state.settings.passcode}});
      EncryptionKeyStore.save(encryptionKey);
      DeferredIsUsingPasscode.resolveDeferred(true);
      await AccountController.updateStorageForLegacy(null); // remove access keys from unencrypted local storage
      // * before the end: with no setup left to recover nothing would give them back
      await enableCacheStorages();
      await finishPasscodeSetup(passcodeData);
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
  }

  async function isMyPasscode(passcode: string) {
    const passcodeData = await commonStateStorage.get('passcode', false);
    if(!passcodeData?.verificationHash || !passcodeData?.verificationSalt) return false;

    const hashed = await hashPasscode(passcode, passcodeData.verificationSalt);
    passcode = ''; // forget

    return bytesCmpConstTime(hashed, passcodeData.verificationHash);
  }

  async function disablePasscode() {
    return withPasscodeSnapshotLock(disablePasscodeLocked);
  }

  async function disablePasscodeLocked() {
    const snapshotGuard = snapshotReadGuard();
    if(snapshotGuard === undefined) throw new Error('Chat page snapshot guard is unavailable');

    await withCacheStoragesDisabled(async() => {
      await apiManagerProxy.invoke('toggleUsingPasscode', {isUsingPasscode: false});
      await apiManagerProxy.serviceMessagePort.invoke('toggleUsingPasscode', {type: 'full', isUsingPasscode: false});

      const [, setAppSettings] = useAppSettings();
      await setAppSettings('passcode', 'enabled', false);
      rootScope.dispatchEvent('toggle_using_passcode', false);

      EncryptionKeyStore.save(null);
      DeferredIsUsingPasscode.resolveDeferred(false);
    });

    try {
      await commonStateStorage.delete('passcode');

      // Reverse the legacy-storage strip performed when enabling the passcode.
      await AccountController.updateStorageForLegacy(await AccountController.get(1));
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
    const {verificationHash, verificationSalt, encryptionSalt, encryptionKey} =
      await createEncryptionArtifactsForPasscode(passcode);
    passcode = ''; // forget

    const toStore = {
      verificationHash,
      verificationSalt,
      encryptionSalt
    }

    // * one transition at a time: a refused one gives back the caches another may have turned off
    await withPasscodeSnapshotLock(() => withCacheStoragesDisabled(async() => {
      await apiManagerProxy.invoke('changePasscode', {
        toStore,
        encryptionKey
      });
      await apiManagerProxy.serviceMessagePort.invoke('saveEncryptionKey', encryptionKey);

      EncryptionKeyStore.save(encryptionKey);
    }));
    // Just to set local cache, not really needed)
    await commonStateStorage.set({
      passcode: toStore
    }, true);
  }

  async function adoptEncryptionKey(encryptionKey: CryptoKey) {
    await apiManagerProxy.invoke('saveEncryptionKey', encryptionKey); // * refuses it when there is a logout to finish
    EncryptionKeyStore.save(encryptionKey);
    DeferredIsUsingPasscode.resolveDeferred(true); // * a setup that has failed in this tab has reset it
    // Make sure we resolve the DeferredIsUsingPasscode as there is no storage available in SW to get the value
    await apiManagerProxy.serviceMessagePort.invoke('toggleUsingPasscode', {type: 'full', isUsingPasscode: true, encryptionKey});
  }

  async function recoverPasscodeSetup(setup: PasscodeStorageValue, encryptionKey: CryptoKey) {
    try {
      await apiManagerProxy.invoke('toggleUsingPasscode', {isUsingPasscode: true, encryptionKey});
      await apiManagerProxy.serviceMessagePort.invoke('toggleUsingPasscode', {type: 'full', isUsingPasscode: true, encryptionKey});

      const settings = await commonStateStorage.getStrict('settings');
      const currentSettings = settings === undefined ? SETTINGS_INIT : settings;
      const recoveredSettings = {...currentSettings, passcode: {...currentSettings.passcode, enabled: true}};
      await commonStateStorage.setDurably({settings: recoveredSettings});
      // * the page of a custom server has its own settings but for this part
      // * by the id, not by `isCustomServer` of the worker: a startup export for this costs more than the bundle has
      const isCustomServer = getActiveServerId().startsWith('custom-');
      setAppSettingsSilent(isCustomServer ? {passcode: recoveredSettings.passcode} : recoveredSettings);
      if(apiManagerProxy.hasSentAllStates) {
        const [, setAppSettings] = useAppSettings();
        await setAppSettings('passcode', 'enabled', true);
      }
      EncryptionKeyStore.save(encryptionKey);
      DeferredIsUsingPasscode.resolveDeferred(true);
      await AccountController.updateStorageForLegacy(null); // remove access keys from unencrypted local storage
      await enableCacheStorages();
      await finishPasscodeSetup(setup);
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
  }

  /**
   * Warning! don't call on an unverified password
   */
  async function unlockWithPasscode(passcode: string) {
    const passcodeData = await commonStateStorage.get('passcode', false);
    if(!passcodeData?.encryptionSalt) throw new Error('No encryption salt found in storage');

    const encryptionKey = await deriveEncryptionKey(passcode, passcodeData.encryptionSalt);
    passcode = ''; // forget;

    let recovered = false;
    if(passcodeData.recoveryPending) {
      // * the passcode cannot be removed while its setup is being recovered
      await withPasscodeSnapshotLock(async() => {
        // * another tab might have ended this setup, and then removed the passcode or logged out, while the key was derived
        const stored = await withPasscodeStorageLock(() => commonStateStorage.get('passcode', false), 'shared');
        if(!stored?.encryptionSalt || stored.loggingOut || !bytesCmpConstTime(stored.encryptionSalt, passcodeData.encryptionSalt)) {
          throw new PasscodeStorageError();
        }

        if(!stored.recoveryPending) return;
        await recoverPasscodeSetup(stored, encryptionKey);
        recovered = true;
      });
    }

    // * not under the lock: the worker takes it when there is a logout to finish
    if(!recovered) await adoptEncryptionKey(encryptionKey);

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
