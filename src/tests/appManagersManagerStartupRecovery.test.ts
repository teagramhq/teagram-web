import {describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, (payload: any) => any>();
  return {
    listeners,
    serviceListeners: new Map<string, (payload: any) => any>(),
    loadStorages: vi.fn(),
    createManagers: vi.fn(),
    port: {
      addEventListener: (name: string, listener: (payload: any) => any) => listeners.set(name, listener)
    }
  };
});

vi.mock('@lib/mainWorker/mainMessagePort', () => ({default: {getInstance: () => mocks.port}}));
vi.mock('@lib/serviceWorker/serviceMessagePort', () => ({default: class {
  addMultipleEventsListeners(listeners: Record<string, (payload: any) => any>) {
    Object.entries(listeners).forEach(([name, listener]) => mocks.serviceListeners.set(name, listener));
  }

  attachPort() {}
}}));
vi.mock('@lib/crypto/cryptoMessagePort', () => ({default: {}}));
vi.mock('@lib/lottie/lottieMessagePort', () => ({default: {}}));
vi.mock('@lib/threadedWorkerTypes', () => ({THREADED_WORKER_TYPES: ['crypto']}));
vi.mock('@appManagers/appStateManager', () => ({
  default: class {
    resetStoragesPromise = {};
    updateLocalState = vi.fn();
  }
}));
vi.mock('@appManagers/appStoragesManager', () => ({AppStoragesManager: class {
  constructor(private accountNumber: number) {}

  loadStorages() {
    return mocks.loadStorages(this.accountNumber);
  }
}}));
vi.mock('@appManagers/createManagers', () => ({default: mocks.createManagers}));
vi.mock('@appManagers/performanceTrace', () => ({performancePhaseTrace: {start: vi.fn(() => vi.fn())}}));
vi.mock('@appManagers/pushSingleManager', () => ({default: {}}));
vi.mock('@config/app', () => ({default: {cryptoWorkers: 1, lottieWorkers: 0}}));
vi.mock('@config/modes', () => ({default: {noServiceWorker: false, noWorker: true}, onKeptFlagsApplied: vi.fn()}));
vi.mock('@lib/accounts/accountController', () => ({default: {}}));
vi.mock('@lib/rootScope', () => ({default: {addEventListener: vi.fn()}}));
vi.mock('@lib/mainWorker/objectUrlRegistry', () => ({default: {}}));
vi.mock('@helpers/objectUrlUtils', () => ({makeObjectUrlOwner: vi.fn(), parseObjectUrlOwner: vi.fn()}));
vi.mock('@lib/mainWorker/sharedObjectUrlCache', () => ({releaseSharedObjectURLsWhere: vi.fn()}));

describe('app managers manager startup recovery', () => {
  it('keeps failure after a failed media request and clears it after a successful retry', async() => {
    vi.resetModules();
    mocks.listeners.clear();
    mocks.serviceListeners.clear();
    let failStorageLoad = true;
    const storageError = new Error('storage load failed');
    mocks.loadStorages.mockImplementation(() => {
      if(failStorageLoad) {
        failStorageLoad = false;
        return Promise.reject(storageError);
      }

      return Promise.resolve();
    });
    mocks.createManagers.mockImplementation(async(_storage, _state, accountNumber) => ({
      appDocsManager: {getDoc: (docId: number) => ({docId, accountNumber})}
    }));

    const [{default: appManagersManager}, {createManagerStartupFailureNotifications}] = await Promise.all([
      import('@appManagers/appManagersManager'),
      import('@lib/mainWorker/managerStartupRecovery')
    ]);
    const notifications: string[] = [];
    const startupFailure = createManagerStartupFailureNotifications(
      (source: string) => notifications.push(source),
      () => {},
      (_error, notifyTabs) => notifyTabs()
    );
    appManagersManager.start(((managers: any) => startupFailure.resolveManagers(managers)) as any);
    appManagersManager.onServiceWorkerPort({ports: [{}]} as any);
    startupFailure.tabConnected('tab before retry');
    const requestDoc = mocks.serviceListeners.get('requestDoc');

    await expect(requestDoc?.({docId: 7, accountNumber: 1})).rejects.toBe(storageError);
    expect(notifications).toEqual(['tab before retry']);

    await expect(requestDoc?.({docId: 7, accountNumber: 1})).resolves.toEqual({docId: 7, accountNumber: 1});
    startupFailure.tabConnected('tab after retry');
    expect(notifications).toEqual(['tab before retry']);
  });
});
