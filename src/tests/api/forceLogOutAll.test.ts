import {beforeEach, describe, expect, test, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  state: {
    guestInvalidated: false,
    encryptedRecordPresent: true,
    encryptedCredentials: ['guest auth key'],
    receiverCredentials: [] as string[]
  },
  logs: [] as {level: string, prefix: string, args: unknown[]}[],
  logger: (prefix: string) => {
    const write = (level: string, args: unknown[]) => mocks.logs.push({level, prefix, args});
    return Object.assign((...args: unknown[]) => write('log', args), {
      warn: (...args: unknown[]) => write('warn', args),
      error: (...args: unknown[]) => write('error', args)
    });
  },
  clearAllGuestCredentials: vi.fn(() => new Promise<void>(() => undefined)),
  notifyGuestCredentialInvalidation: vi.fn(() => {
    mocks.state.guestInvalidated = true;
    mocks.state.receiverCredentials = mocks.state.encryptedRecordPresent ? [...mocks.state.encryptedCredentials] : [];
  }),
  clearCommonState: vi.fn(async() => undefined),
  clearEncryptedStore: vi.fn(async() => {
    mocks.state.encryptedRecordPresent = false;
    mocks.state.encryptedCredentials = [];
  }),
  clearAccountStores: vi.fn(async() => undefined),
  deleteAllStorages: vi.fn(async() => undefined),
  beginSnapshotShift: vi.fn(async() => 'held'),
  finishSnapshotShift: vi.fn(async() => undefined),
  closeDatabases: vi.fn(),
  dispatchEvent: vi.fn()
}));

vi.mock('@lib/logger', () => ({logger: mocks.logger}));
vi.mock('@lib/guestCredentialStorage', () => ({
  clearAllGuestCredentials: mocks.clearAllGuestCredentials,
  clearGuestCredentialsForAccount: vi.fn()
}));
vi.mock('@lib/guestCredentialBroadcast', () => ({
  listenForGuestCredentialInvalidation: vi.fn(),
  notifyGuestCredentialInvalidation: mocks.notifyGuestCredentialInvalidation
}));
vi.mock('@lib/commonStateStorage', () => ({default: {clear: mocks.clearCommonState}}));
vi.mock('@lib/encryptedStorageLayer', () => ({
  default: {getInstance: vi.fn(() => ({clear: mocks.clearEncryptedStore}))}
}));
vi.mock('@lib/appManagers/appStoragesManager', () => ({
  AppStoragesManager: {clearAllStoresForAccount: mocks.clearAccountStores}
}));
vi.mock('@lib/files/cacheStorage', () => ({default: {deleteAllStorages: mocks.deleteAllStorages}}));
vi.mock('@config/databases/state', () => ({getCommonDatabaseState: vi.fn(() => ({}))}));
vi.mock('@lib/passcode/storageMigrationLock', async(importOriginal) => ({
  ...await importOriginal<typeof import('@lib/passcode/storageMigrationLock')>(),
  isPasscodeStorageEnabledPersisted: async() => false
}));
vi.mock('@lib/chatPageSnapshot', () => ({
  beginChatPageSnapshotShift: mocks.beginSnapshotShift,
  finishChatPageSnapshotShift: mocks.finishSnapshotShift
}));
vi.mock('@lib/files/idb', () => ({IDB: {closeDatabases: mocks.closeDatabases}}));
vi.mock('@lib/rootScope', () => ({default: {dispatchEvent: mocks.dispatchEvent}}));

import {ApiManager} from '@appManagers/apiManager';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import sessionStorage from '@lib/sessionStorage';

describe('ApiManager.forceLogOutAll', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    DeferredIsUsingPasscode.resolveDeferred(false);
    mocks.logs.length = 0;
    mocks.state.guestInvalidated = false;
    mocks.state.encryptedRecordPresent = true;
    mocks.state.encryptedCredentials = ['guest auth key'];
    mocks.state.receiverCredentials = [];
  });

  test('clears encrypted credentials before the receiving tab refreshes them', async() => {
    const operation = ApiManager.forceLogOutAll();
    const finished = await Promise.race([
      operation.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 50))
    ]);

    expect(finished).toBe(true);
    expect(mocks.state.encryptedRecordPresent).toBe(false);
    expect(mocks.state.guestInvalidated).toBe(true);
    expect(mocks.state.receiverCredentials).toEqual([]);
  });

  test('clears guest credentials from plain storage with the passcode off', async() => {
    await sessionStorage.set({guestCredentials: [{
      version: 1,
      serverId: 'server',
      keyFingerprint: 'fingerprint',
      username: 'guest',
      password: 'secret',
      status: 'committed'
    }]});

    await ApiManager.forceLogOutAll();

    expect(await sessionStorage.get('guestCredentials', false)).toBeUndefined();
  });

  test('notifies receiving tabs after every clear settles, then rethrows the first failure', async() => {
    const failure = new Error('injected account store clear failure');
    let finishCommonClear: () => void;
    const commonClear = new Promise<void>((resolve) => { finishCommonClear = resolve; });
    mocks.clearCommonState.mockImplementationOnce(() => commonClear);
    mocks.clearAccountStores.mockRejectedValueOnce(failure);

    const operation = ApiManager.forceLogOutAll();
    let settled = false;
    const result = operation.then((): void => {
      settled = true;
    }, (error: unknown): unknown => {
      settled = true;
      return error;
    });
    await vi.waitFor(() => expect(mocks.clearCommonState).toHaveBeenCalledOnce());
    await Promise.resolve();
    const waitedForAllClears = !settled;
    const notificationWasDeferred = !mocks.notifyGuestCredentialInvalidation.mock.calls.length;

    finishCommonClear();
    await expect(result).resolves.toBe(failure);
    expect(waitedForAllClears).toBe(true);
    expect(notificationWasDeferred).toBe(true);
    expect(mocks.notifyGuestCredentialInvalidation).toHaveBeenCalledOnce();
    expect(mocks.clearEncryptedStore).toHaveBeenCalledOnce();
    expect(mocks.deleteAllStorages).toHaveBeenCalledOnce();
  });

  test('logs every rejected clear and rethrows the first failure', async() => {
    const firstFailure = new Error('injected account store clear failure');
    const secondFailure = new Error('injected common state clear failure');
    mocks.clearAccountStores.mockRejectedValueOnce(firstFailure);
    mocks.clearCommonState.mockRejectedValueOnce(secondFailure);

    await expect(ApiManager.forceLogOutAll()).rejects.toBe(firstFailure);

    const failures = mocks.logs.filter(({level, prefix}) => level === 'error' && prefix === 'API-force-logout');
    expect(failures.map(({args}) => args[1])).toEqual([firstFailure, secondFailure]);
  });

  test('reports a browser storage clear failure and directly removes plaintext guest credentials', async() => {
    await sessionStorage.set({guestCredentials: [{
      version: 1,
      serverId: 'server',
      keyFingerprint: 'fingerprint',
      username: 'guest',
      password: 'secret',
      status: 'committed'
    }]});
    const clearFailure = new Error('injected browser storage clear failure');
    const localStorageProxy = sessionStorage.localStorageProxy.bind(sessionStorage);
    const proxy = vi.spyOn(sessionStorage, 'localStorageProxy').mockImplementation(async(type: any, ...args: any[]) => {
      if(type === 'clear') throw clearFailure;
      return localStorageProxy(type, ...args);
    });

    try {
      await expect(ApiManager.forceLogOutAll()).rejects.toBe(clearFailure);
      expect(proxy).toHaveBeenCalledWith('deleteStrict', 'guestCredentials');
      await expect(sessionStorage.localStorageProxy('get', 'guestCredentials', false)).resolves.toBeUndefined();
      expect(mocks.logs.some(({level, args}) => level === 'error' &&
        String(args[0]).includes('failed to clear session storage during force logout') && args[1] === clearFailure)).toBe(true);
    } finally {
      proxy.mockRestore();
    }
  });
});
