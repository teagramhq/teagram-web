import ServiceMessagePort from '@lib/serviceWorker/serviceMessagePort';
import App from '@config/app';
import {MOUNT_CLASS_TO} from '@config/debug';
import callbackify from '@helpers/callbackify';
import deferredPromise, {CancellablePromise} from '@helpers/cancellablePromise';
import cryptoMessagePort from '@lib/crypto/cryptoMessagePort';
import lottieMessagePort from '@lib/lottie/lottieMessagePort';
import {THREADED_WORKER_TYPES, ThreadedWorkerType} from '@lib/threadedWorkerTypes';
import MTProtoMessagePort from '@lib/mainWorker/mainMessagePort';
import {AppStoragesManager} from '@appManagers/appStoragesManager';
import createManagers from '@appManagers/createManagers';
import {performancePhaseTrace} from '@appManagers/performanceTrace';
import {ActiveAccountNumber} from '@lib/accounts/types';
import AppStateManager from '@appManagers/appStateManager';
import rootScope from '@lib/rootScope';
import AccountController from '@lib/accounts/accountController';
import pushSingleManager from '@appManagers/pushSingleManager';
import Modes, {onKeptFlagsApplied} from '@config/modes';
import SuperMessagePort from '@lib/superMessagePort';
import objectUrlRegistry from '@lib/mainWorker/objectUrlRegistry';
import {makeObjectUrlOwner, parseObjectUrlOwner} from '@helpers/objectUrlUtils';
import {releaseSharedObjectURLsWhere} from '@lib/mainWorker/sharedObjectUrlCache';
import {logger} from '@lib/logger';

type Managers = Awaited<ReturnType<typeof createManagers>>;
const log = logger('AppManagersManager');

// for testing cases without video streaming
let CAN_USE_SERVICE_WORKER = !Modes.noServiceWorker;
// * follows the kept flags once the page's server is set (onKeptFlagsApplied)
onKeptFlagsApplied(() => {
  CAN_USE_SERVICE_WORKER = !Modes.noServiceWorker;
});

type ManagersByAccount = Record<ActiveAccountNumber, Managers>;
type StateManagersByAccount = Record<ActiveAccountNumber, AppStateManager>;

type ThreadedSharedWorker = {
  urls: string[],
  attached: number,
  promise: CancellablePromise<void>,
  superMessagePort?: SuperMessagePort<any, any, any>,
  threads: number
};

export class AppManagersManager {
  private managersByAccount: Promise<ManagersByAccount> | ManagersByAccount;
  private managerPromisesByAccount: Partial<Record<ActiveAccountNumber, Promise<Managers>>> = {};
  private resolveManagerCreation: <T>(managers: T | Promise<T>) => T | Promise<T> = (managers) => managers;
  public readonly stateManagersByAccount: StateManagersByAccount;
  private threadedSharedWorkers: {[type in ThreadedWorkerType]?: ThreadedSharedWorker};

  private _isServiceWorkerOnline: boolean;
  private serviceWorkerOnlineTabs: Set<MessageEventSource>;
  private serviceWorkerOnlineListeners: Set<(online: boolean) => void>;

  private serviceMessagePort: ServiceMessagePort<true>;
  private _serviceMessagePort: MessagePort

  constructor() {
    this._isServiceWorkerOnline = CAN_USE_SERVICE_WORKER;
    this.serviceWorkerOnlineTabs = new Set();
    this.serviceWorkerOnlineListeners = new Set();

    this.threadedSharedWorkers = {};
    for(
      const {type, superMessagePort, threads} of THREADED_WORKER_TYPES.map((type) => {
        return {
          type,
          superMessagePort: type === 'crypto' ? cryptoMessagePort : lottieMessagePort,
          threads: type === 'crypto' ? App.cryptoWorkers : App.lottieWorkers
        };
      })
    ) {
      this.threadedSharedWorkers[type] = {
        urls: [],
        attached: 0,
        promise: deferredPromise(),
        superMessagePort,
        threads
      };

      this.threadedSharedWorkers[type].promise.then(() => {
        this.threadedSharedWorkers[type].promise = undefined;
      });
    }

    this.stateManagersByAccount = {
      1: new AppStateManager(1),
      2: new AppStateManager(2),
      3: new AppStateManager(3),
      4: new AppStateManager(4)
    };

    const managersByAccountAsArray = Object.values(this.stateManagersByAccount)

    managersByAccountAsArray.forEach((stateManager) => {
      stateManager.onSettingsUpdate = (settingsValue) => {
        managersByAccountAsArray.forEach((stateManagerToUpdate) => {
          if(stateManager !== stateManagerToUpdate)
            stateManagerToUpdate.updateLocalState('settings', settingsValue);
        });
      }
    })
  }

  public start(resolveManagerCreation: <T>(managers: T | Promise<T>) => T | Promise<T>) {
    this.resolveManagerCreation = resolveManagerCreation;
    const port = MTProtoMessagePort.getInstance<false>();

    port.addEventListener('manager', ({name, method, args, accountNumber}) => {
      return callbackify(this.getManagersByAccount(), (managersByAccount) => {
        if(accountNumber === undefined) {
          const results: any[] = [];
          for(const accountNumber in managersByAccount) {
            const managers = managersByAccount[+accountNumber as any as ActiveAccountNumber];
            const manager = managers[name as keyof Managers];
            // @ts-ignore
            results.push(manager[method](...args));
          }

          return results.some((result) => result instanceof Promise) ? Promise.all(results) : results;
        }

        const managers = managersByAccount[accountNumber];
        const manager = managers[name as keyof Managers];
        // @ts-ignore
        return manager[method](...args);
      });
    });

    port.addEventListener('threadedPort', (type, source, event) => {
      const threadedWorker = this.threadedSharedWorkers[type];
      const port = event.ports[0];
      // Cap by the thread count because multiple tabs can race to populate the shared worker pool.
      if(threadedWorker.attached >= threadedWorker.threads) {
        port.close();
        return;
      }

      ++threadedWorker.attached;
      threadedWorker.superMessagePort.attachPort(port);
      threadedWorker.promise?.resolve();
    });

    port.addEventListener('createProxyWorkerURLs', ({originalUrl, blob, type}) => {
      const {urls, threads} = this.threadedSharedWorkers[type];
      let length = urls.length;
      if(!length) {
        urls.push(originalUrl);
        ++length;
      }

      const maxLength = threads;
      if(length === maxLength) {
        return urls;
      }

      const newURLs = new Array(maxLength - length).fill(undefined).map((_, index) => {
        const owner = makeObjectUrlOwner('threaded-worker', type, length + index);
        return objectUrlRegistry.createShared(blob, owner);
      });
      urls.push(...newURLs);
      return urls;
    });

    rootScope.addEventListener('account_logged_in', async({accountNumber, userId, isNewAccount}) => {
      // * a new account goes to the first free slot, and Web A leaves gaps: the same one may be after it
      const existing = (await AccountController.getAccounts()).find(([otherAccountNumber, accountData]) => {
        return otherAccountNumber !== accountNumber && accountData.userId === userId && !isNewAccount;
      });
      if(existing) {
        const [otherAccountNumber] = existing;
        const managersByAccount = await this.getManagersByAccount();
        if(!(await AccountController.holds(otherAccountNumber, userId.toPeerId(false)))) return;
        // * the account it duplicates is where the sign-out's shift leaves it, which Web A's slots can make other than one down
        managersByAccount[accountNumber].apiManager.logOut(otherAccountNumber)
        .catch((error) => log.error('Could not sign out the duplicate account', error));
      }
    });

    rootScope.addEventListener('logging_out', ({accountNumber}) => {
      releaseSharedObjectURLsWhere((owner) => {
        const details = parseObjectUrlOwner(owner);
        return !!details &&
          details.namespace !== 'threaded-worker' &&
          (accountNumber === undefined || details.parts[0] === accountNumber);
      });
    });
  }

  private createManagers() {
    const promises = ([1, 2, 3, 4] as ActiveAccountNumber[]).map((accountNumber) => {
      const managerPromises = this.managerPromisesByAccount ??= {};
      let promise = managerPromises[accountNumber];
      if(!promise) {
        promise = this.createManagersForAccount(accountNumber);
        managerPromises[accountNumber] = promise;
        void promise.catch(() => {
          if(managerPromises[accountNumber] === promise) {
            managerPromises[accountNumber] = undefined;
          }
        });
      }

      return promise.then((managers) => [accountNumber, managers] as const);
    });

    const creation = Promise.all(promises).then((accountNumberToManagersPairs) => {
      this.managersByAccount = Object.fromEntries(accountNumberToManagersPairs) as ManagersByAccount;
      return this.managersByAccount as ManagersByAccount;
    });
    return this.resolveManagerCreation(creation) as Promise<ManagersByAccount>;
  }

  private async createManagersForAccount(accountNumber: ActiveAccountNumber): Promise<Managers> {
    const finishStartup = performancePhaseTrace.start('worker.account.startup', {accountNumber});
    const stateManager = this.stateManagersByAccount[accountNumber]
    const appStoragesManager = new AppStoragesManager(accountNumber, stateManager.resetStoragesPromise);

    try {
      const finishStorageLoad = performancePhaseTrace.start('worker.storage.load', {accountNumber});
      const storageLoad = appStoragesManager.loadStorages().finally(finishStorageLoad);
      // In Modes.noWorker the crypto worker is never spawned — the registry
      // is imported into the main realm and cryptoMessagePort short-circuits
      // same-realm callers via invokeCryptoNew's early-out. There's nothing
      // to wait for and the threadedPort handshake never resolves, so skip.
      const finishCryptoReady = performancePhaseTrace.start('worker.crypto.ready', {accountNumber});
      const cryptoPromise = this.threadedSharedWorkers.crypto.promise;
      const cryptoReady = (Modes.noWorker || !cryptoPromise ? Promise.resolve() : cryptoPromise).finally(finishCryptoReady);
      await Promise.all([storageLoad, cryptoReady]);

      const finishManagerCreation = performancePhaseTrace.start('worker.managers.create', {accountNumber});
      return await createManagers(
        appStoragesManager,
        stateManager,
        accountNumber,
        stateManager.userId
      ).finally(finishManagerCreation);
    } finally {
      finishStartup();
    }
  }

  public getManagersByAccount() {
    const managersByAccount = this.managersByAccount ??= this.createManagers();
    if(managersByAccount instanceof Promise) {
      void managersByAccount.catch(() => {
        if(this.managersByAccount === managersByAccount) {
          this.managersByAccount = undefined;
        }
      });
    }

    return managersByAccount;
  }

  // * For diagnostics only (see memoryStats): reading a report must never be what CREATES the
  // * managers - getManagersByAccount() would do exactly that.
  public get areManagersCreated() {
    return !!this.managersByAccount;
  }

  public get isServiceWorkerOnline() {
    return this._isServiceWorkerOnline;
  }

  public setTabServiceWorkerOnline(source: MessageEventSource, online: boolean) {
    if(online) {
      this.serviceWorkerOnlineTabs.add(source);
    } else {
      this.serviceWorkerOnlineTabs.delete(source);
    }

    this.updateServiceWorkerOnlineState();
  }

  public removeServiceWorkerTab(source: MessageEventSource) {
    if(this.serviceWorkerOnlineTabs.delete(source)) {
      this.updateServiceWorkerOnlineState();
    }
  }

  public addServiceWorkerOnlineListener(listener: (online: boolean) => void) {
    this.serviceWorkerOnlineListeners.add(listener);
    return () => this.serviceWorkerOnlineListeners.delete(listener);
  }

  private updateServiceWorkerOnlineState() {
    const online = CAN_USE_SERVICE_WORKER && this.serviceWorkerOnlineTabs.size > 0;
    if(online === this._isServiceWorkerOnline) return;

    this._isServiceWorkerOnline = online;
    this.serviceWorkerOnlineListeners.forEach((listener) => listener(online));
  }

  public getServiceMessagePort() {
    return this._isServiceWorkerOnline ? this.serviceMessagePort : undefined;
  }

  public onServiceWorkerPort(event: MessageEvent<any>) {
    if(this.serviceMessagePort) {
      this.serviceMessagePort.detachPort(this._serviceMessagePort);
      this._serviceMessagePort = undefined;
    } else {
      this.serviceMessagePort = new ServiceMessagePort();
      this.serviceMessagePort.addMultipleEventsListeners({
        requestFilePart: (payload) => {
          return callbackify(appManagersManager.getManagersByAccount(), (managersByAccount) => {
            const {docId, dcId, offset, limit, accountNumber} = payload;
            return managersByAccount[accountNumber].appDocsManager.requestDocPart(docId, dcId, offset, limit);
          });
        },
        cancelFilePartRequests: ({docId, accountNumber}) => {
          return callbackify(appManagersManager.getManagersByAccount(), (managersByAccount) => {
            return managersByAccount[accountNumber].appDocsManager.cancelDocPartsRequests(docId);
          });
        },
        requestRtmpState({call, accountNumber}) {
          return callbackify(appManagersManager.getManagersByAccount(), (managersByAccount) => {
            return managersByAccount[accountNumber].appGroupCallsManager.fetchRtmpState(call);
          });
        },
        requestRtmpPart(payload) {
          return callbackify(appManagersManager.getManagersByAccount(), (managersByAccount) => {
            const {request, dcId, accountNumber} = payload;
            return managersByAccount[accountNumber].appGroupCallsManager.fetchRtmpPart(request, dcId);
          });
        },
        requestDoc(payload) {
          return callbackify(appManagersManager.getManagersByAccount(), (managersByAccount) => {
            const {docId, accountNumber} = payload;
            return managersByAccount[accountNumber].appDocsManager.getDoc(docId);
          });
        },
        downloadDoc(payload) {
          return callbackify(appManagersManager.getManagersByAccount(), (managersByAccount) => {
            const {docId, accountNumber} = payload;
            const appDocsManager = managersByAccount[accountNumber].appDocsManager;
            const doc = appDocsManager.getDoc(docId);
            return appDocsManager.downloadDoc(doc);
          });
        },
        requestAltDocsByDoc(payload) {
          return callbackify(appManagersManager.getManagersByAccount(), (managersByAccount) => {
            const {docId, accountNumber} = payload;
            const {appDocsManager} = managersByAccount[accountNumber];
            return appDocsManager.getAltDocsByDocument(docId);
          });
        },
        decryptPush(payload) {
          return pushSingleManager.decryptPush(payload.p, payload.keyIdBase64);
        }
      });
    }

    // * port can be undefined in the future
    if(this._serviceMessagePort = event.ports[0]) {
      this.serviceMessagePort.attachPort(this._serviceMessagePort);
    }
  }
}

const appManagersManager = new AppManagersManager();
MOUNT_CLASS_TO && (MOUNT_CLASS_TO.appManagersManager = appManagersManager);
export default appManagersManager;
