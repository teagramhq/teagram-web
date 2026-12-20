import {expect, it, vi} from 'vitest';
import {getCommonDatabaseState} from '@config/databases/state';
import {SETTINGS_INIT} from '@config/state';
import commonStateStorage, {type PasscodeStorageValue} from '@lib/commonStateStorage';
import IDBStorage from '@lib/files/idb';
import {usePasscodeActions} from '@lib/passcode/actions';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import {isPasscodeStorageEnabledPersisted} from '@lib/passcode/storageMigrationLock';
import sessionStorage from '@lib/sessionStorage';

const settings = structuredClone(SETTINGS_INIT);

vi.mock('@lib/solidjs/hotReloadGuard', () => ({useLockScreenHotReloadGuard: () => ({
  rootScope: {
    dispatchEvent: vi.fn(),
    managers: {appStateManager: {getState: async() => ({settings})}}
  },
  apiManagerProxy: {invoke: vi.fn(), invokeVoid: vi.fn(), serviceMessagePort: {invoke: vi.fn()}}
})}));
vi.mock('@stores/appSettings', () => ({
  useAppSettings: () => [settings, async(_category: string, _key: string, enabled: boolean) => {
    settings.passcode.enabled = enabled;
    await commonStateStorage.set({settings});
  }],
  setAppSettingsSilent: vi.fn()
}));
vi.mock('@components/passcodeLock/passcodeLockScreenController', () => ({default: {lock: vi.fn()}}));

it('persists common passcode metadata without re-entering the exclusive migration lock', async() => {
  const session = new IDBStorage(getCommonDatabaseState(), 'session');
  const actions = usePasscodeActions();
  await expect(DeferredIsUsingPasscode.isUsingPasscode()).resolves.toBe(false);
  const workerStorage = vi.spyOn(sessionStorage, 'encryptedStorageProxy').mockResolvedValue(undefined);
  const request = vi.spyOn(navigator.locks, 'request');
  const migrationRequests = () => request.mock.calls.filter(([name]) => name === 'passcode-storage-migration');

  try {
    await expect(actions.enablePasscode('test passcode')).resolves.toBeUndefined();
    expect(migrationRequests()).toHaveLength(1);
    const passcode = await session.get<PasscodeStorageValue>('passcode');
    expect(passcode).toMatchObject({recoveryPending: false});
    await expect(session.get('settings')).resolves.toMatchObject({passcode: {enabled: true}});

    // Restore the persisted state of an enable interrupted before settings were committed.
    await session.save('settings', SETTINGS_INIT);
    await session.save('passcode', {...passcode, recoveryPending: true});
    await expect(actions.unlockWithPasscode('test passcode')).resolves.toBeUndefined();
    expect(migrationRequests()).toHaveLength(2);
    await expect(session.get('settings')).resolves.toMatchObject({passcode: {enabled: true}});
    await expect(session.get('passcode')).resolves.toMatchObject({recoveryPending: false});

    await expect(actions.disablePasscode()).resolves.toBeUndefined();
    expect(migrationRequests()).toHaveLength(3);
    await expect(session.get('passcode')).resolves.toBeUndefined();
    await expect(isPasscodeStorageEnabledPersisted()).resolves.toBe(false);
  } finally {
    request.mockRestore();
    workerStorage.mockRestore();
  }
});
