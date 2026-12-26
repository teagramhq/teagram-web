// just to include
import '@lib/polyfill';
import '@helpers/peerIdPolyfill';

import cryptoWorker from '@lib/crypto/cryptoMessagePort';
import {setEnvironment} from '@environment/utils';
import transportController from '@lib/mtproto/transports/controller';
import MTProtoMessagePort from '@lib/mainWorker/mainMessagePort';
import appManagersManager from '@appManagers/appManagersManager';
import listenMessagePort from '@helpers/listenMessagePort';
import {logger} from '@lib/logger';
import {clearLogBuffer, getLogEntries, setLogBufferEnabled} from '@lib/debug/logsBuffer';
import {readThreadMemory} from '@lib/debug/memoryStats';
import {getMemoryWriterStats} from '@lib/files/memoryWriter';
import toggleStorages from '@helpers/toggleStorages';
import appTabsManager from '@appManagers/appTabsManager';
import callbackify from '@helpers/callbackify';
import noop from '@helpers/noop';
import Modes from '@config/modes';
import {IS_POPUP_SANDBOX} from '@config/debug';
import {IS_WORKER} from '@helpers/context';
import {ActiveAccountNumber} from '@lib/accounts/types';
import commonStateStorage from '@lib/commonStateStorage';
import startServerSettings, {isCustomServer, parseSignInTheme, readSettingsBeforeStart, ServerSettings, SignInTheme, takeSignInTheme} from '@lib/mainWorker/serverSettings';
import type {StateSettings} from '@config/state'; // * only the type: the module needs a `document`, workers have none
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import AppStorage from '@lib/storage';
import clearLeftoverRecords from '@lib/passcode/clearLeftoverRecords';
import encryptAccounts from '@lib/passcode/encryptAccounts';
import EncryptionKeyStore from '@lib/passcode/keyStore';
import EncryptedStorageLayer from '@lib/encryptedStorageLayer';
import {isPasscodeStoragePersisted, PasscodeStorageError, withPasscodeStorageLock} from '@lib/passcode/storageLock';
import sessionStorage from '@lib/sessionStorage';
import CacheStorageController from '@lib/files/cacheStorage';
import {ApiManager} from '@appManagers/apiManager';
import {useAutoLock} from '@lib/mainWorker/useAutoLock';
import pushSingleManager from '@appManagers/pushSingleManager';
import telegramStickerPackTokenStorageManager from '@lib/mainWorker/telegramStickerPackTokenStorageManager';
import {createBroadcastChannelWrapper} from '@lib/broadcastChannelWrapper';
import {notifyMtprotoWorkerReady} from '@helpers/mtprotoWorkerReady';
import {MainBroadcastChannelEvents, unversionedMainBroadcastChannelName} from '@config/broadcastChannel';
import objectUrlRegistry from '@lib/mainWorker/objectUrlRegistry';
import SharedObjectUrlCache, {getSharedObjectURLCacheStats, resetSharedObjectURLCaches} from '@lib/mainWorker/sharedObjectUrlCache';
import {
  createManagerStartupFailureNotifications,
  recoverFromManagerStartupFailure
} from '@lib/mainWorker/managerStartupRecovery';
import {disableChatPageSnapshots, enableChatPageSnapshots, withPasscodeSnapshotLock} from '@lib/chatPageSnapshot';


const log = logger('MTPROTO');
// let haveState = false;

// pass isMaster=false so the non-master singleton lookup is correct when this
// module is imported into the main thread under Modes.noWorker (otherwise
// MTProtoMessagePort.MASTER_INSTANCE would be overwritten).
const port = new MTProtoMessagePort<false>(false);

const backgroundObjectURLCache = new SharedObjectUrlCache<string>({
  getOwner: (owner) => owner,
  maxBytes: 32 * 1024 * 1024,
  maxURLs: 16,
  onEvict: (owner, url) => {
    port.invokeExceptSource('sharedObjectURLUpdated', {owner, previousUrl: url});
  }
});
const mainBroadcastChannel = createBroadcastChannelWrapper<MainBroadcastChannelEvents>(unversionedMainBroadcastChannelName);

let isLocked = true;
const managerStartupFailureNotifications = createManagerStartupFailureNotifications<MessageEventSource>(
  (source) => port.invokeVoid('managerStartupFailure', undefined, source),
  notifyMtprotoWorkerReady,
  (error, notifyTabs) => recoverFromManagerStartupFailure(error, log, () => {
    mainBroadcastChannel.emitVoid('reload');
    selfTerminate();
  }, notifyTabs)
);

function getManagersByAccount() {
  return appManagersManager.getManagersByAccount();
}

let finishingLogOut: Promise<void>;

async function hasLogOutToFinish() {
  // * no mark and no passcode either: another tab has finished it since this one has read the mode
  return !!(await commonStateStorage.get('passcode', false))?.loggingOut || !await isPasscodeStoragePersisted();
}

/**
 * A logout that leaves no account and has failed, or was cut off, has marked the passcode. No key opens what it has
 * left, so the app could not start with it. Resolves only when there was none: once it is finished the tabs are about
 * to reload, and nothing may start before that. Rejects when it cannot be finished: nothing may be unlocked then. \
 * Takes the lock of the passcode snapshots, so a page must not wait for it while holding that one
 */
function finishLogOut() {
  return finishingLogOut ??= (async() => {
    if(!await hasLogOutToFinish()) return;
    await ApiManager.forceLogOutAll(true);
    await new Promise(noop); // * the pages reload on the `logging_out` it has sent, see `apiManagerProxy`
  })().catch((error) => {
    log.error('failed to finish a logout', error);
    throw error;
  }).finally(() => {
    finishingLogOut = undefined;
  });
}

/** Over the channel of the settings a user changes, ahead of the reply the page waits for */
function sendSettings(settingsOfServer: ServerSettings, source: MessageEventSource) {
  // * which card theme the server has taken is for its own record: the page has no such setting
  const {takenSignInTheme, ...settings} = settingsOfServer;
  port.invokeVoid('event', {
    name: 'settings_updated',
    args: [{key: 'settings', value: settings, settings}],
    accountNumber: undefined // * not of one account
  }, source);
}

/** Resolves once the push of the first account has given a custom server's settings to the states of them all */
let serverSettingsGiven: Promise<StateSettings>;

/** What each tab has kept of the card shown before its server was chosen, told as it starts */
const signInThemes = new WeakMap<object, SignInTheme>();

/** The tabs that have handed a key over as they start */
const tabsWithKey = new WeakSet<object>();

const singleManagers = {
  [pushSingleManager.name]: pushSingleManager,
  [telegramStickerPackTokenStorageManager.name]: telegramStickerPackTokenStorageManager
};

port.addMultipleEventsListeners({
  environment: (environment) => {
    setEnvironment(environment);

    // Probes the base DC every 10 s until a WebSocket opens. The popup sandbox runs on fixtures
    // with no session (this worker's URL carries the page's `?popups=1`): nothing there may reach
    // Telegram, and nothing needs a transport.
    if(import.meta.env.VITE_MTPROTO_AUTO && Modes.multipleTransports && !IS_POPUP_SANDBOX) {
      transportController.waitForWebSocket();
    }
  },

  crypto: ({method, args}) => {
    return cryptoWorker.invokeCrypto(method as any, ...args as any);
  },

  getLogs: () => getLogEntries(),

  clearLogs: () => clearLogBuffer(),

  ...(import.meta.env.VITE_PERF_HISTORY_TRACE === '1' || import.meta.env.VITE_PERF_TRACE === '1' ? {
    mirrorQueueBarrier: () => {
      // This reply follows earlier worker-to-window mirror messages on the same MessagePort.
    }
  } : {}),

  getMemoryStats: async() => {
    const urls = objectUrlRegistry.getStats();
    const caches = getSharedObjectURLCacheStats();
    const cacheStorage = CacheStorageController.getStats();

    // * Summed over accounts: this thread is shared by all of them, and so is the footprint
    const files = {
      downloadPromises: 0,
      uploadPromises: 0,
      queuedPulls: 0,
      activeDownloads: 0,
      filePartReferences: 0,
      refreshReferencePromises: 0
    };
    const net = {
      networkers: 0,
      sentMessages: 0,
      sentMessageBodyBytes: 0,
      pendingMessages: 0,
      pendingAcks: 0,
      sentResendReq: 0,
      lastServerMessages: 0
    };
    const data = {
      messageStorages: 0,
      cachedMessages: 0,
      historyStorages: 0,
      threadHistoryStorages: 0,
      searchStorages: 0
    };

    // * Never force creation from a diagnostic - report zeroes instead if they are not up yet
    const managersByAccount = appManagersManager.areManagersCreated ?
      await getManagersByAccount() :
      {} as Awaited<ReturnType<typeof appManagersManager.getManagersByAccount>>;
    for(const accountNumber in managersByAccount) {
      const managers = managersByAccount[+accountNumber as ActiveAccountNumber];
      const fileStats = managers.apiFileManager.getMemoryStats();
      for(const key in fileStats) {
        files[key as keyof typeof fileStats] += fileStats[key as keyof typeof fileStats];
      }

      const netStats = managers.apiManager.getMemoryStats();
      for(const key in netStats) {
        net[key as keyof typeof netStats] += netStats[key as keyof typeof netStats];
      }

      const dataStats = managers.appMessagesManager.getMemoryStats();
      for(const key in dataStats) {
        data[key as keyof typeof dataStats] += dataStats[key as keyof typeof dataStats];
      }
    }

    // * Process-wide, not per account - summing it over accounts would multiply it by their count
    const writers = getMemoryWriterStats();
    return readThreadMemory('mtproto', {
      accounts: Object.keys(managersByAccount).length,
      downloadBuffers: writers.writers,
      downloadBufferBytes: writers.bytes,
      ...urls,
      cappedCaches: caches.caches,
      cappedCacheEntries: caches.entries,
      cappedCacheBytes: caches.bytes,
      cacheStorages: cacheStorage.storages,
      cacheStorageInFlight: cacheStorage.inFlightOperations,
      cacheStorageInFlightBytes: cacheStorage.inFlightSaveBytes,
      ...files,
      ...net,
      ...data
    });
  },

  setLogBufferEnabled: (enabled) => setLogBufferEnabled(enabled),

  state: async({state, resetStorages, pushedKeys, newVersion, oldVersion, userId, snapshotOwner, accountNumber, common, refetchStorages, init}, source) => {
    // if(haveState) {
    //   return;
    // }

    if(accountNumber === 1) {
      const signInTheme = signInThemes.get(source);
      if(isCustomServer()) {
        const managers = Object.values(appManagersManager.stateManagersByAccount);
        const settings = await (serverSettingsGiven = startServerSettings(managers, common.settings, init, signInTheme));
        settings && sendSettings(settings, source);
        delete common.settings; // * the server's state has its settings now
      } else if(signInTheme) {
        // * the default server has it already, so no other one is to take it from this tab
        takeSignInTheme(signInTheme).catch((error) => log.error('failed to take the theme of the sign-in card', error));
      }
    } else {
      // * the managers of an account read the settings as they are made, which is once its own push is through
      await serverSettingsGiven?.catch(noop);
    }

    log('got state', accountNumber, state, pushedKeys);

    const appStateManager = appManagersManager.stateManagersByAccount[accountNumber];
    appStateManager.userId = userId;
    appStateManager.snapshotOwner = snapshotOwner;
    appStateManager.newVersion = newVersion;
    appStateManager.oldVersion = oldVersion;

    // * preserve self user
    if(userId && resetStorages.has('users')) {
      resetStorages.set('users', [userId]);
    }

    appStateManager.resetStoragesPromise.resolve({
      storages: resetStorages,
      refetch: refetchStorages,
      callback: async() => {
        const promises: Promise<any>[] = [];

        const map: Map<string, any> = new Map();
        const pushedKeysCombined: string[] = [...pushedKeys];
        if(accountNumber === 1) {
          for(const key in common) {
            map.set(key, common[key as keyof typeof common]);
            pushedKeysCombined.push(key as any); // ! unoptimized, but it's ok for now since it's only one key
          }
        }

        for(const key in state) {
          map.set(key, state[key as keyof typeof state]);
        }

        for(const [key, value] of map) {
          const promise = appStateManager.pushToState(key as any, value, true, !pushedKeysCombined.includes(key));
          promises.push(promise);
        }

        await Promise.all(promises);
      }
    });
    // haveState = true;
    // * the tab forgets the theme of the card it had once a server has taken it, so none takes it again from this tab
    return signInThemes.get(source)?.isTaken;
  },

  toggleStorages: ({enabled, clearWrite}) => {
    return toggleStorages(enabled, clearWrite);
  },

  getAccountUserId: ({accountNumber}) => {
    return callbackify(getManagersByAccount(), (managers) => {
      const workerUserId = managers[accountNumber].rootScope.myId.toUserId();
      return workerUserId || appManagersManager.stateManagersByAccount[accountNumber].userId || undefined;
    });
  },

  // * the snapshots travel the same port ahead of the reply, so they are in place when it resolves
  mirrorAll: ({accountNumber}, source) => {
    return callbackify(getManagersByAccount(), (managers) => {
      mirrorAccountTo(managers[accountNumber], source);
    });
  },

  event: (payload, source) => {
    log('will redirect event', payload, source);
    port.invokeExceptSource('event', payload, source);
  },

  serviceWorkerOnline: (online, source) => {
    appManagersManager.setTabServiceWorkerOnline(source, online);
  },

  serviceWorkerPort: (payload, source, event) => {
    appManagersManager.onServiceWorkerPort(event);
    port.invokeVoid('receivedServiceMessagePort', undefined, source);
  },

  updateObjectURLPins: (updates, source) => {
    objectUrlRegistry.updateObjectURLPins(updates, source);
  },

  createSharedObjectURL: ({blob, owner}) => {
    return backgroundObjectURLCache.getOrCreate(owner, blob);
  },

  // * Only worker-minted URLs (or non-blob strings) may be adopted here: a
  // * blob URL minted by a tab dies with that tab while the registry would
  // * keep serving it to the others.
  setSharedObjectURL: ({url, owner}, source) => {
    const {previousUrl} = backgroundObjectURLCache.adopt(owner, url);
    port.invokeExceptSource('sharedObjectURLUpdated', {owner, previousUrl, url}, source);
  },

  releaseSharedObjectURL: ({url, owner}) => {
    backgroundObjectURLCache.delete(owner, url);
  },

  setInterval: (timeout) => {
    const intervalId = setInterval(() => {
      port.invokeVoid('intervalCallback', intervalId);
    }, timeout) as any as number;

    return intervalId;
  },

  clearInterval: (intervalId) => {
    clearInterval(intervalId);
  },

  terminate: () => {
    selfTerminate();
  },

  preparePasscodeSnapshots: async(token, source) => {
    await clearLeftoverRecords();
    await disableChatPageSnapshots(token);
    await port.invokeExceptSourceAsync('forgetChatPageSnapshot', undefined, source);
  },

  resumePasscodeSnapshots: (token) => enableChatPageSnapshots(token),

  toggleUsingPasscode: async(payload, source) => {
    if(payload.isUsingPasscode) await disableChatPageSnapshots();
    // * no tab writes to either store until the data is where the new mode expects it
    await withPasscodeStorageLock(async() => {
      // * the page of a custom server cannot see the mark when it recovers a setup. Encrypting would bring back the
      // * accounts' record, and the end of the logout would then take a newer sign-in with it
      if(payload.isUsingPasscode && (await commonStateStorage.get('passcode', false))?.loggingOut) throw new PasscodeStorageError();

      // * when disabling, the old key stays until everything is decrypted - a store nobody has opened
      // * yet still has to be read with it
      const previousKey = EncryptionKeyStore.getUndeferred();
      if(payload.isUsingPasscode) {
        EncryptionKeyStore.save(payload.encryptionKey);
      }

      let appStorageMigrated = false;
      try {
        await AppStorage.toggleEncryptedForAll(payload.isUsingPasscode);
        appStorageMigrated = true;

        if(payload.isUsingPasscode) await encryptAccounts();
        else await sessionStorage.decryptEncryptable();
      } catch(error) {
        const rollbackErrors: unknown[] = [];
        const migrationRollbackErrors = (error as any)?.rollbackErrors;
        if(Array.isArray(migrationRollbackErrors)) rollbackErrors.push(...migrationRollbackErrors);

        if(appStorageMigrated) {
          try {
            await AppStorage.toggleEncryptedForAll(!payload.isUsingPasscode);
          } catch(rollbackError) {
            rollbackErrors.push(rollbackError);
          }
        }

        if(rollbackErrors.length) {
          if(payload.isUsingPasscode) {
            const recoveryErrors: unknown[] = [];

            try {
              await AppStorage.toggleEncryptedForAll(true);
            } catch(recoveryError) {
              recoveryErrors.push(recoveryError);
            }

            try {
              await encryptAccounts();
            } catch(recoveryError) {
              recoveryErrors.push(recoveryError);
            }

            if(recoveryErrors.length) {
              DeferredIsUsingPasscode.resetDeferred();
              isLocked = true;

              const recoveryFailure = new Error('Passcode enable recovery failed before every store was encrypted');
              (recoveryFailure as any).cause = error;
              (recoveryFailure as any).rollbackErrors = rollbackErrors;
              (recoveryFailure as any).recoveryErrors = recoveryErrors;
              throw recoveryFailure;
            }

            try {
              await port.invokeExceptSourceAsync('toggleUsingPasscode', payload, source);
            } catch(recoveryError) {
              DeferredIsUsingPasscode.resetDeferred();
              isLocked = true;

              const recoveryFailure = new Error('Passcode enable recovery could not notify other contexts');
              (recoveryFailure as any).cause = error;
              (recoveryFailure as any).recoveryErrors = [recoveryError];
              throw recoveryFailure;
            }

            DeferredIsUsingPasscode.resolveDeferred(true);
            pushSingleManager.registerAgain();
            isLocked = false;
            return;
          }

          const rollbackFailure = new Error('Could not roll back all passcode storage migrations');
          (rollbackFailure as any).cause = error;
          (rollbackFailure as any).rollbackErrors = rollbackErrors;
          throw rollbackFailure;
        }

        if(payload.isUsingPasscode) EncryptionKeyStore.save(previousKey);
        throw error;
      }

      if(!payload.isUsingPasscode) {
        EncryptionKeyStore.save(null);
      }

      DeferredIsUsingPasscode.resolveDeferred(payload.isUsingPasscode);

      pushSingleManager.registerAgain();

      await port.invokeExceptSourceAsync('toggleUsingPasscode', payload, source);

      isLocked = false;
    });
  },

  changePasscode: async({toStore, encryptionKey}, source) => {
    // * the storages have to be read while the old key is still around, the ones that were never
    // * opened would otherwise stay encrypted with it and become unreadable
    await AppStorage.loadEncryptedForAll();

    await withPasscodeStorageLock(async() => {
      // * another tab might have removed or changed the passcode, then nothing may be written
      if(!await isPasscodeStoragePersisted()) throw new PasscodeStorageError();
      // * a setup that has not finished counts as on, but has no record this key opens
      await EncryptedStorageLayer.assertCurrentKey();
      await sessionStorage.loadEncryptable();

      const previousKey = EncryptionKeyStore.getUndeferred();
      const previousPasscode = await commonStateStorage.get('passcode', false);

      let metadataWriteAttempted = false;
      let keySwitched = false;
      try {
        await AppStorage.reEncryptEncrypted(encryptionKey);
        await sessionStorage.reEncryptEncryptable(encryptionKey);
        metadataWriteAttempted = true;
        await commonStateStorage.set({passcode: toStore});
        EncryptionKeyStore.save(encryptionKey);
        keySwitched = true;

        await port.invokeExceptSourceAsync('saveEncryptionKey', encryptionKey, source);
      } catch(error) {
        const rollbackErrors: unknown[] = [];

        try {
          await AppStorage.reEncryptEncrypted(previousKey);
        } catch(rollbackError) {
          rollbackErrors.push(rollbackError);
        }

        try {
          await sessionStorage.reEncryptEncryptable(previousKey);
        } catch(rollbackError) {
          rollbackErrors.push(rollbackError);
        }

        if(metadataWriteAttempted) {
          try {
            await commonStateStorage.set({passcode: previousPasscode});
          } catch(rollbackError) {
            rollbackErrors.push(rollbackError);
          }
        }

        if(rollbackErrors.length) {
          const recoveryErrors: unknown[] = [];

          try {
            await AppStorage.reEncryptEncrypted(encryptionKey);
          } catch(recoveryError) {
            recoveryErrors.push(recoveryError);
          }

          try {
            await sessionStorage.reEncryptEncryptable(encryptionKey);
          } catch(recoveryError) {
            recoveryErrors.push(recoveryError);
          }

          try {
            await commonStateStorage.set({passcode: toStore});
          } catch(recoveryError) {
            recoveryErrors.push(recoveryError);
          }

          EncryptionKeyStore.save(encryptionKey);
          try {
            await port.invokeExceptSourceAsync('saveEncryptionKey', encryptionKey, source);
          } catch(recoveryError) {
            recoveryErrors.push(recoveryError);
          }

          if(recoveryErrors.length) {
            const recoveryFailure = new Error('Passcode change recovery could not re-encrypt every store');
            (recoveryFailure as any).cause = error;
            (recoveryFailure as any).rollbackErrors = rollbackErrors;
            (recoveryFailure as any).recoveryErrors = recoveryErrors;
            throw recoveryFailure;
          }

          return;
        }

        if(keySwitched) {
          EncryptionKeyStore.save(previousKey);
          try {
            await port.invokeExceptSourceAsync('saveEncryptionKey', previousKey, source);
          } catch(rollbackError) {
            const rollbackFailure = new Error('Passcode change rolled back but the old key could not be restored in other tabs');
            (rollbackFailure as any).cause = error;
            (rollbackFailure as any).rollbackError = rollbackError;
            throw rollbackFailure;
          }
        }

        throw error;
      }
    });
  },

  isLocked: async(kept, source) => {
    const signInTheme = parseSignInTheme(kept);
    signInThemes.set(source, signInTheme);
    // * asked first by a starting tab: the lock screen and the saved chat list are drawn before the start push
    if(isCustomServer()) {
      const settings = await readSettingsBeforeStart(signInTheme);
      settings && sendSettings(settings, source);
    }

    // * a tab that has handed its key over starts with it, and has nothing else to wait for: it asks only for the
    // * settings above, and to tell of its card
    if(tabsWithKey.has(source)) return false;

    const isUsingPasscode = await DeferredIsUsingPasscode.isUsingPasscode();
    if(isUsingPasscode) {
      try {
        await finishLogOut();
      } catch{
        return true;
      }

      if(!isLocked) {
        await port.invoke('saveEncryptionKey', await EncryptionKeyStore.get(), undefined, source);
      }
      return isLocked;
    }

    return false;
  },

  toggleLockOthers: (value, source) => {
    isLocked = value;
    port.invokeExceptSource('toggleLock', value, source);
  },

  saveEncryptionKey: async(payload, source) => {
    // * another tab might have begun to log out, or changed the passcode, since this one was locked. Under the lock none
    // * can between the checks and the key
    const isTaken = await withPasscodeSnapshotLock(async() => {
      if(await hasLogOutToFinish()) return false;
      await EncryptedStorageLayer.assertCurrentKey(payload);
      EncryptionKeyStore.save(payload);
      isLocked = false;
      return true;
    });

    if(!isTaken) {
      await finishLogOut();
      throw new PasscodeStorageError(); // * finished by another tab, and there is a newer passcode
    }

    await port.invokeExceptSourceAsync('saveEncryptionKey', payload, source);
    // * only now: a tab whose handoff fails has not taken the key, and is sent it when it asks
    tabsWithKey.add(source);
  },

  localStorageEncryptedProxy: (payload) => {
    return sessionStorage.encryptedStorageProxy(payload.type, ...payload.args);
  },

  toggleCacheStorage: async(enabled: boolean, source) => {
    CacheStorageController.temporarilyToggle(enabled);
    await port.invokeExceptSourceAsync('toggleCacheStorage', enabled, source);
  },

  resetEncryptableCacheStorages: () => {
    CacheStorageController.resetOpenEncryptableCacheStorages();
  },

  forceLogout: async() => {
    await ApiManager.forceLogOutAll();
  },

  toggleUninteruptableActivity: ({activity, active}, source) => {
    autoLockControls.toggleUninteruptableActivity(source, activity, active);
  },

  singleManager: (payload) => {
    const manager = singleManagers[payload.name];
    // @ts-ignore
    return manager[payload.method](...payload.args);
  },

  disableCacheStoragesByNames: (names) => {
    CacheStorageController.temporarilyToggleByNames(names, false);
  },

  enableCacheStoragesByNames: (names) => {
    CacheStorageController.temporarilyToggleByNames(names, true);
  },

  resetOpenCacheStoragesByNames: (names) => {
    CacheStorageController.resetOpenStoragesByNames(names);
  }

  // socketProxy: (task) => {
  //   const socketTask = task.payload;
  //   const id = socketTask.id;

  //   const socketProxied = socketsProxied.get(id);
  //   if(socketTask.type === 'message') {
  //     socketProxied.dispatchEvent('message', socketTask.payload);
  //   } else if(socketTask.type === 'open') {
  //     socketProxied.dispatchEvent('open');
  //   } else if(socketTask.type === 'close') {
  //     socketProxied.dispatchEvent('close');
  //     socketsProxied.delete(id);
  //   }
  // },
});

log('MTProto start');

appManagersManager.start(managerStartupFailureNotifications.resolveManagers);
void Promise.resolve(getManagersByAccount()).catch((): undefined => undefined);
appTabsManager.start();

let isFirst = true;

function resetNotificationsCount() {
  commonStateStorage.set({
    pendingNotifications: {}
  });
}

const autoLockControls = useAutoLock({
  getIsLocked: () => isLocked,
  onLock: () => {
    mainBroadcastChannel.emitVoid('reload');
    selfTerminate();
  },
  getPort: () => port
});

appTabsManager.onTabStateChange = () => {
  const tabs = appTabsManager.getTabs();
  const areAllIdle = tabs.every((tab) => !!tab.state.idleStartTime);

  autoLockControls.setAreAllIdle(areAllIdle);
  if(!tabs.length && DeferredIsUsingPasscode.isUsingPasscodeUndeferred()) {
    selfTerminate();
  }
};

const onTabConnect = (source: MessageEventSource) => {
  managerStartupFailureNotifications.tabConnected(source);
  objectUrlRegistry.registerSource(source);
  appTabsManager.addTab(source);
  if(isFirst) {
    isFirst = false;
    resetNotificationsCount();
  } else {
    const mirrorManagers = (managers: Awaited<ReturnType<typeof appManagersManager.getManagersByAccount>>) => {
      for(const key in managers) {
        mirrorAccountTo(managers[key as any as ActiveAccountNumber], source);
      }
    };
    const managers = getManagersByAccount();
    if(managers instanceof Promise) {
      void managers.then((resolvedManagers) => {
        try {
          mirrorManagers(resolvedManagers);
        } catch(error) {
          log.error('failed to mirror account managers to a newly connected tab', error);
        }
      }, (): undefined => undefined);
    } else {
      mirrorManagers(managers);
    }
  }
};

// * snapshots of one account's mirrors for one tab: on connect, and when the tab switches to that account
function mirrorAccountTo(
  managers: Awaited<ReturnType<typeof appManagersManager.getManagersByAccount>>[ActiveAccountNumber],
  source: MessageEventSource
) {
  managers.thumbsStorage.mirrorAll(source);
  managers.appPeersManager.mirrorAllPeers(source);
  managers.appMessagesManager.mirrorAllMessages(source);
}

const onTabDisconnect = (source: MessageEventSource) => {
  managerStartupFailureNotifications.tabDisconnected(source);
  objectUrlRegistry.releaseSource(source);
  appTabsManager.deleteTab(source);
  appManagersManager.removeServiceWorkerTab(source);
  autoLockControls.removeTab(source);
};

// Auto-listen only when actually running inside a Worker context.
// In Modes.noWorker the proxy imports this module and drives connectInProcessTab
// manually; falling through to listenMessagePort's else-branch would attach
// `self` (the window) as a port and intercept unrelated window.postMessage.
if(IS_WORKER) {
  listenMessagePort(port, onTabConnect, onTabDisconnect);
}

// Used by apiManagerProxy in Modes.noWorker: feed it one end of a MessageChannel
// whose other end is attached to the proxy. Mirrors the SharedWorker `connect`
// flow but for an in-realm port pair.
export function connectInProcessTab(p: MessagePort) {
  port.attachListenPort(p);
  port.attachSendPort(p);
  p.start?.();
  onTabConnect(p as any);
}


function selfTerminate() {
  resetSharedObjectURLCaches();
  objectUrlRegistry.dispose();
  if(typeof(SharedWorkerGlobalScope) !== 'undefined') {
    self.close();
  }
}
