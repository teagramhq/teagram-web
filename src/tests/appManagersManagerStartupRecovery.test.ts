import {describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, (payload: any) => any>();
  return {
    listeners,
    port: {
      addEventListener: (name: string, listener: (payload: any) => any) => listeners.set(name, listener)
    }
  };
});

vi.mock('@lib/mainWorker/mainMessagePort', () => ({default: {getInstance: () => mocks.port}}));
vi.mock('@lib/serviceWorker/serviceMessagePort', () => ({default: class {}}));
vi.mock('@lib/crypto/cryptoMessagePort', () => ({default: {}}));
vi.mock('@lib/lottie/lottieMessagePort', () => ({default: {}}));
vi.mock('@lib/threadedWorkerTypes', () => ({THREADED_WORKER_TYPES: []}));
vi.mock('@appManagers/appStateManager', () => ({
  default: class {
    resetStoragesPromise = {};
    updateLocalState = vi.fn();
  }
}));
vi.mock('@appManagers/appStoragesManager', () => ({AppStoragesManager: class {}}));
vi.mock('@appManagers/createManagers', () => ({default: vi.fn()}));
vi.mock('@appManagers/performanceTrace', () => ({performancePhaseTrace: {start: vi.fn(() => vi.fn())}}));
vi.mock('@appManagers/pushSingleManager', () => ({default: {}}));
vi.mock('@config/app', () => ({default: {cryptoWorkers: 1, lottieWorkers: 0}}));
vi.mock('@config/modes', () => ({default: {noServiceWorker: false}, onKeptFlagsApplied: vi.fn()}));
vi.mock('@lib/accounts/accountController', () => ({default: {}}));
vi.mock('@lib/rootScope', () => ({default: {addEventListener: vi.fn()}}));
vi.mock('@lib/mainWorker/objectUrlRegistry', () => ({default: {}}));
vi.mock('@helpers/objectUrlUtils', () => ({makeObjectUrlOwner: vi.fn(), parseObjectUrlOwner: vi.fn()}));
vi.mock('@lib/mainWorker/sharedObjectUrlCache', () => ({releaseSharedObjectURLsWhere: vi.fn()}));

describe('app managers manager startup recovery', () => {
  it('clears a request-driven retry before a newly connected tab replays failure', async() => {
    mocks.listeners.clear();
    const [{default: appManagersManager}, {createManagerStartupFailureNotifications}] = await Promise.all([
      import('@appManagers/appManagersManager'),
      import('@lib/mainWorker/managerStartupRecovery')
    ]);
    const notifications: string[] = [];
    const startupFailure = createManagerStartupFailureNotifications(
      (source: string) => notifications.push(source),
      () => {}
    );
    const invoke = vi.fn(() => 'ready');
    appManagersManager.getManagersByAccount = () => ({1: {startupProbe: {isReady: invoke}}}) as any;
    startupFailure.managerStartupFailed();

    appManagersManager.start(() => startupFailure.resolveManagers(appManagersManager.getManagersByAccount()));
    const managerHandler = mocks.listeners.get('manager');
    await managerHandler?.({name: 'startupProbe', method: 'isReady', args: [], accountNumber: 1});
    startupFailure.tabConnected('tab after request retry');

    expect(invoke).toHaveBeenCalledOnce();
    expect(notifications).toEqual([]);
  });
});
