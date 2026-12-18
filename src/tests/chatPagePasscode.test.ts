import {afterEach, expect, it, vi} from 'vitest';

const state = vi.hoisted(() => ({
  events: [] as string[],
  rejectPrepare: false,
  rejectServiceToggle: undefined as boolean | undefined,
  mainToggleErrors: [] as (string | undefined)[],
  legacyCleanupErrors: [] as (string | undefined)[],
  waitForLegacyPasscode: false,
  passcodeData: undefined as any,
  settingsReadError: undefined as unknown,
  settings: {passcode: {enabled: false}} as any,
  managerSettings: {passcode: {enabled: false}} as any,
  coldRestart: false,
  recoveryToggleGate: null as null | {started: () => void, wait: Promise<void>}
}));

vi.mock('@lib/solidjs/hotReloadGuard', () => ({useLockScreenHotReloadGuard: () => ({
  rootScope: {
    dispatchEvent: (_event: string, value: boolean) => { state.events.push(`event:${value}`); },
    managers: {appStateManager: {getState: async() => {
      if(state.coldRestart) throw new Error('worker managers are unavailable before unlock');
      return {settings: state.settings};
    }}}
  },
  apiManagerProxy: {
    get hasSentAllStates() { return !state.coldRestart; },
    invokeVoid: async(type: string, payload?: any) => { state.events.push(`${type}:${payload}`); },
    invoke: async(type: string, payload?: any) => {
      state.events.push(type);
      if(type === 'toggleCacheStorage') state.events.push(`main-cache:${payload}`);
      if(type === 'toggleLockOthers') state.events.push(`toggleLockOthers:${payload}`);
      if(type === 'changePasscode') state.events.push(`change-passcode-lock-held:${payload.migrationLockHeld}`);
      if(type === 'toggleUsingPasscode') {
        state.events.push(`main-toggle:${payload.isUsingPasscode}`);
        if(state.recoveryToggleGate && payload.isUsingPasscode) {
          const gate = state.recoveryToggleGate;
          state.recoveryToggleGate = null;
          gate.started();
          await gate.wait;
        }
        const error = state.mainToggleErrors.shift();
        if(error) throw new Error(error);
      }
      if(type === 'preparePasscodeSnapshots' && state.rejectPrepare) throw new Error('prepare failed');
    },
    serviceMessagePort: {invoke: async(type: string, payload?: any) => {
      state.events.push(`service:${type}`);
      if(type === 'toggleCacheStorage') state.events.push(`service-cache:${payload}`);
      if(type === 'toggleUsingPasscode') {
        state.events.push(`service-toggle:${payload.isUsingPasscode}`);
        if(payload.isUsingPasscode === state.rejectServiceToggle) throw new Error('service migration failed');
      }
    }}
  }
})}));
vi.mock('@lib/passcode/utils', () => ({createEncryptionArtifactsForPasscode: async() => ({
  verificationHash: new Uint8Array(), verificationSalt: new Uint8Array(), encryptionSalt: new Uint8Array(), encryptionKey: {}
}), deriveEncryptionKey: async() => ({})}));
vi.mock('@lib/commonStateStorage', () => ({default: {
  get: async(key: string) => key === 'passcode' ? state.passcodeData : state.settings,
  getStrict: async(key: string) => {
    if(key === 'settings' && state.settingsReadError) throw state.settingsReadError;
    return key === 'passcode' ? state.passcodeData : state.settings;
  },
  set: async(values: any) => {
    state.events.push('save-passcode');
    if(values.passcode) {
      state.events.push(`passcode-recovery:${values.passcode.recoveryPending}`);
      state.passcodeData = values.passcode;
    }
  },
  setDurably: async(values: any) => {
    state.events.push('save-settings-durable');
    if(values.settings) state.settings = values.settings;
  },
  delete: async() => {
    state.events.push('delete-passcode');
    state.passcodeData = undefined;
  }
}}));
vi.mock('@lib/files/cacheStorage', () => ({default: {
  temporarilyToggle: (enabled: boolean) => { state.events.push(`page-cache:${enabled}`); },
  clearEncryptableStorages: async() => {}, resetOpenEncryptableCacheStorages: () => {}
}}));
vi.mock('@stores/appSettings', () => ({useAppSettings: () => [state.settings, async(_category: string, _key: string, value: boolean) => {
  state.events.push(`setting:${value}`);
  if(state.coldRestart) throw new Error('worker managers are unavailable before unlock');
  state.settings.passcode ??= {};
  state.settings.passcode.enabled = value;
  state.managerSettings.passcode.enabled = value;
  state.events.push(`manager-settings:${value}`);
}], setAppSettingsSilent: (settings: any) => {
  state.settings = settings;
  state.events.push('set-settings-silent');
}}));
vi.mock('@lib/accounts/accountController', async() => {
  const DeferredIsUsingPasscode = (await import('@lib/passcode/deferredIsUsingPasscode')).default;
  return {default: {
    get: async() => ({}),
    updateStorageForLegacy: async(value: any) => {
      state.events.push(`legacy-cleanup:${value === null ? 'null' : 'account'}`);
      if(value === null && state.waitForLegacyPasscode) {
        await DeferredIsUsingPasscode.isUsingPasscode();
        state.events.push('legacy-cleanup-unblocked');
      }
      const error = state.legacyCleanupErrors.shift();
      if(error) throw new Error(error);
    }
  }};
});
vi.mock('@lib/passcode/keyStore', () => ({default: {save: (key: unknown) => { state.events.push(`key:${key === null ? 'clear' : 'set'}`); }}}));
vi.mock('@components/passcodeLock/passcodeLockScreenController', () => ({default: {
  lock: async() => { state.events.push('lock-screen'); }
}}));

import {usePasscodeActions} from '@lib/passcode/actions';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import {withPasscodeStorageMigrationLock} from '@lib/passcode/storageMigrationLock';
import {blockSnapshotReads, snapshotReadGuard, unblockSnapshotReads} from '@lib/chatPageSnapshot';

afterEach(() => {
  state.coldRestart = false;
  state.legacyCleanupErrors = [];
  state.waitForLegacyPasscode = false;
});

it('unblocks snapshots if preparation fails before passcode persistence', async() => {
  state.events.length = 0;
  state.rejectPrepare = true;
  try {
    await expect(usePasscodeActions().enablePasscode('a passcode')).rejects.toThrow('prepare failed');
    expect(state.events).toContain('resumePasscodeSnapshots');
    const guard = snapshotReadGuard();
    expect(Object.keys(localStorage).some((key) => key.includes('snapshot-open-guard') && localStorage.getItem(key) === guard)).toBe(true);
    expect(state.events).not.toContain('save-passcode');
  } finally {
    state.rejectPrepare = false;
  }
});

it('clears snapshots before making a local passcode persistent', async() => {
  state.events.length = 0;
  state.settings = {passcode: {enabled: false}};
  DeferredIsUsingPasscode.resetDeferred();
  DeferredIsUsingPasscode.resolveDeferred(false);
  const resolveDeferred = DeferredIsUsingPasscode.resolveDeferred;
  const deferredSpy = vi.spyOn(DeferredIsUsingPasscode, 'resolveDeferred').mockImplementation((value) => {
    state.events.push(`deferred:${value}`);
    resolveDeferred.call(DeferredIsUsingPasscode, value);
  });

  try {
    await usePasscodeActions().enablePasscode('a passcode');
    expect(state.events.indexOf('preparePasscodeSnapshots')).toBeGreaterThanOrEqual(0);
    expect(state.events.indexOf('preparePasscodeSnapshots')).toBeLessThan(state.events.indexOf('save-passcode'));
    expect(state.events.indexOf('passcode-recovery:true')).toBeLessThan(state.events.indexOf('main-toggle:true'));
    expect(state.events.indexOf('save-settings-durable')).toBeLessThan(state.events.indexOf('passcode-recovery:false'));
    expect(state.events.indexOf('deferred:true')).toBeLessThan(state.events.indexOf('legacy-cleanup:null'));
    expect(state.events.indexOf('legacy-cleanup:null')).toBeLessThan(state.events.indexOf('passcode-recovery:false'));
  } finally {
    deferredSpy.mockRestore();
  }
});

it('does not resume snapshots until passcode metadata has been removed', async() => {
  state.events.length = 0;
  blockSnapshotReads();
  await usePasscodeActions().disablePasscode();
  expect(state.events.indexOf('delete-passcode')).toBeGreaterThanOrEqual(0);
  expect(state.events.indexOf('delete-passcode')).toBeLessThan(state.events.indexOf('resumePasscodeSnapshots'));
});

it('waits for an in-flight storage migration before changing the passcode', async() => {
  state.events.length = 0;

  let lockHeld = false;
  const waiters: (() => void)[] = [];
  let notifyQueued!: () => void;
  const queued = new Promise<void>((resolve) => notifyQueued = resolve);
  let queuedNotified = false;
  const request = vi.fn(async(name: string, callback: () => Promise<unknown>) => {
    if(lockHeld) {
      if(!queuedNotified) {
        queuedNotified = true;
        notifyQueued();
      }
      await new Promise<void>((resolve) => waiters.push(resolve));
    }

    lockHeld = true;
    try {
      return await callback();
    } finally {
      lockHeld = false;
      waiters.shift()?.();
    }
  });
  vi.stubGlobal('navigator', {...navigator, locks: {request}});

  let signalMigrationStarted!: () => void;
  const migrationStarted = new Promise<void>((resolve) => signalMigrationStarted = resolve);
  let releaseMigration!: () => void;
  const migrationGate = new Promise<void>((resolve) => releaseMigration = resolve);
  const migration = withPasscodeStorageMigrationLock(async() => {
    state.events.push('migration-started');
    signalMigrationStarted();
    await migrationGate;
    state.events.push('migration-finished');
  });
  await migrationStarted;

  const passcodeChange = usePasscodeActions().changePasscode('new passcode');

  try {
    const outcome = await Promise.race([
      queued.then(() => 'queued'),
      passcodeChange.then(() => 'completed')
    ]);

    expect(outcome).toBe('queued');
    expect(request.mock.calls.map(([name]) => name)).toEqual([
      'passcode-storage-migration',
      'passcode-storage-migration'
    ]);
    expect(state.events).toEqual(['migration-started']);
  } finally {
    releaseMigration();
    try {
      await Promise.all([migration, passcodeChange]);
    } finally {
      vi.unstubAllGlobals();
    }
  }

  expect(state.events.indexOf('migration-finished')).toBeLessThan(state.events.indexOf('changePasscode'));
  expect(state.events).toContain('change-passcode-lock-held:true');
});

it('keeps passcode enabled until both workers finish disabling encryption', async() => {
  state.events.length = 0;
  const guard = blockSnapshotReads();
  state.rejectServiceToggle = false;

  try {
    await expect(usePasscodeActions().disablePasscode()).rejects.toThrow('service migration failed');
    expect(state.events).toContain('toggleUsingPasscode');
    expect(state.events).toContain('service:toggleUsingPasscode');
    expect(state.events).not.toContain('setting:false');
    expect(state.events).not.toContain('event:false');
  } finally {
    state.rejectServiceToggle = undefined;
    unblockSnapshotReads(guard);
  }
});

it('rolls back the main worker if the service worker cannot enable passcode mode', async() => {
  state.events.length = 0;
  state.rejectServiceToggle = true;

  try {
    await expect(usePasscodeActions().enablePasscode('a passcode')).rejects.toThrow('service migration failed');
    expect(state.events).toContain('main-toggle:true');
    expect(state.events).toContain('main-toggle:false');
    expect(state.events).toContain('service-toggle:true');
    expect(state.events).toContain('service-toggle:false');
    expect(state.events).toContain('delete-passcode');
    expect(state.events).toContain('resumePasscodeSnapshots');
    expect(state.events).not.toContain('setting:true');
    expect(state.events).not.toContain('event:true');
  } finally {
    state.rejectServiceToggle = undefined;
  }
});

it('keeps passcode enable locked and rejects when storage recovery fails', async() => {
  state.events.length = 0;
  state.rejectPrepare = false;
  state.rejectServiceToggle = undefined;
  state.mainToggleErrors = ['initial migration failed', 'rollback failed', 'recovery failed'];
  DeferredIsUsingPasscode.resetDeferred();
  DeferredIsUsingPasscode.resolveDeferred(false);

  try {
    await expect(usePasscodeActions().enablePasscode('a passcode')).rejects.toThrow('Passcode enable recovery failed');

    expect(DeferredIsUsingPasscode.isUsingPasscodeUndeferred()).toBeUndefined();
    expect(state.events).not.toContain('setting:true');
    expect(state.events).not.toContain('event:true');
    expect(state.events).not.toContain('resumePasscodeSnapshots');
    expect(state.events).toContain('lock-screen');
  } finally {
    state.mainToggleErrors = [];
    state.rejectServiceToggle = undefined;
  }
});

it('retries a persisted passcode recovery before unlocking', async() => {
  state.events.length = 0;
  state.coldRestart = true;
  state.mainToggleErrors = [];
  state.rejectServiceToggle = undefined;
  state.passcodeData = {
    verificationHash: new Uint8Array(),
    verificationSalt: new Uint8Array(),
    encryptionSalt: new Uint8Array(),
    recoveryPending: true
  };
  state.settings = {passcode: {enabled: false}};
  DeferredIsUsingPasscode.resetDeferred();
  DeferredIsUsingPasscode.resolveDeferred(true);

  await usePasscodeActions().unlockWithPasscode('a passcode');

  expect(state.events).toContain('main-toggle:true');
  expect(state.events).toContain('service-toggle:true');
  expect(state.events.indexOf('main-toggle:true')).toBeLessThan(state.events.indexOf('service-toggle:true'));
  expect(state.events).not.toContain('setting:true');
  expect(state.events.indexOf('save-settings-durable')).toBeLessThan(state.events.indexOf('legacy-cleanup:null'));
  expect(state.events.indexOf('legacy-cleanup:null')).toBeLessThan(state.events.lastIndexOf('save-passcode'));
  expect(state.events.indexOf('save-settings-durable')).toBeLessThan(state.events.lastIndexOf('save-passcode'));
  expect(state.settings.passcode.enabled).toBe(true);
  expect(state.passcodeData.recoveryPending).toBe(false);
  expect(DeferredIsUsingPasscode.isUsingPasscodeUndeferred()).toBe(true);
  state.coldRestart = false;
});

it('serializes simultaneous startup recovery and rechecks the persisted recovery state', async() => {
  const previousSettings = state.settings;
  const previousPasscodeData = state.passcodeData;
  state.events.length = 0;
  state.coldRestart = true;
  state.mainToggleErrors = [];
  state.rejectServiceToggle = undefined;
  state.passcodeData = {
    verificationHash: new Uint8Array(),
    verificationSalt: new Uint8Array(),
    encryptionSalt: new Uint8Array(),
    recoveryPending: true
  };
  state.settings = {passcode: {enabled: false}};
  let signalToggle!: () => void;
  const toggleStarted = new Promise<void>((resolve) => signalToggle = resolve);
  let releaseToggle!: () => void;
  const toggleGate = new Promise<void>((resolve) => releaseToggle = resolve);
  state.recoveryToggleGate = {started: signalToggle, wait: toggleGate};
  DeferredIsUsingPasscode.resetDeferred();
  DeferredIsUsingPasscode.resolveDeferred(true);

  try {
    const firstUnlock = usePasscodeActions().unlockWithPasscode('a passcode');
    await toggleStarted;
    const secondUnlock = usePasscodeActions().unlockWithPasscode('a passcode');
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(state.events.filter((event) => event === 'main-toggle:true')).toHaveLength(1);

    releaseToggle();
    await Promise.all([firstUnlock, secondUnlock]);

    expect(state.events.filter((event) => event === 'main-toggle:true')).toHaveLength(1);
    expect(state.passcodeData.recoveryPending).toBe(false);
  } finally {
    releaseToggle();
    state.recoveryToggleGate = null;
    state.settings = previousSettings;
    state.passcodeData = previousPasscodeData;
    state.coldRestart = false;
    DeferredIsUsingPasscode.resetDeferred();
    DeferredIsUsingPasscode.resolveDeferred(false);
  }
});

it('keeps startup locked and the recovery marker when migration retry fails', async() => {
  state.events.length = 0;
  state.mainToggleErrors = ['startup migration failed'];
  state.passcodeData = {
    verificationHash: new Uint8Array(),
    verificationSalt: new Uint8Array(),
    encryptionSalt: new Uint8Array(),
    recoveryPending: true
  };
  DeferredIsUsingPasscode.resetDeferred();
  DeferredIsUsingPasscode.resolveDeferred(true);

  await expect(usePasscodeActions().unlockWithPasscode('a passcode')).rejects.toThrow('Passcode startup recovery did not finish');

  expect(state.passcodeData.recoveryPending).toBe(true);
  expect(state.events).toContain('toggleLockOthers:true');
  expect(state.events).not.toContain('setting:true');
  expect(DeferredIsUsingPasscode.isUsingPasscodeUndeferred()).toBeUndefined();
  state.mainToggleErrors = [];
});

it('syncs recovered settings into the live app state manager', async() => {
  const previousSettings = state.settings;
  const previousManagerSettings = state.managerSettings;
  const previousPasscodeData = state.passcodeData;
  state.events.length = 0;
  state.coldRestart = false;
  state.managerSettings = {passcode: {enabled: false}};
  state.passcodeData = {
    verificationHash: new Uint8Array(),
    verificationSalt: new Uint8Array(),
    encryptionSalt: new Uint8Array(),
    recoveryPending: true
  };
  DeferredIsUsingPasscode.resetDeferred();
  DeferredIsUsingPasscode.resolveDeferred(true);

  try {
    await usePasscodeActions().unlockWithPasscode('a passcode');

    expect(state.managerSettings.passcode.enabled).toBe(true);
    expect(state.events).toContain('manager-settings:true');
    expect(state.events.indexOf('manager-settings:true')).toBeLessThan(state.events.lastIndexOf('save-passcode'));
    expect(state.passcodeData.recoveryPending).toBe(false);
    expect(state.events).toContain('event:true');
    expect(state.events.indexOf('passcode-recovery:false')).toBeLessThan(state.events.indexOf('event:true'));
  } finally {
    state.settings = previousSettings;
    state.managerSettings = previousManagerSettings;
    state.passcodeData = previousPasscodeData;
    DeferredIsUsingPasscode.resetDeferred();
    DeferredIsUsingPasscode.resolveDeferred(false);
  }
});

it('retries recovery in the same tab after legacy cleanup fails', async() => {
  const previousSettings = state.settings;
  const previousManagerSettings = state.managerSettings;
  const previousPasscodeData = state.passcodeData;
  state.events.length = 0;
  state.coldRestart = false;
  state.waitForLegacyPasscode = true;
  state.legacyCleanupErrors = ['first legacy cleanup failed'];
  state.settings = {passcode: {enabled: false}};
  state.managerSettings = {passcode: {enabled: false}};
  state.passcodeData = {
    verificationHash: new Uint8Array(),
    verificationSalt: new Uint8Array(),
    encryptionSalt: new Uint8Array(),
    recoveryPending: true
  };
  DeferredIsUsingPasscode.resetDeferred();
  DeferredIsUsingPasscode.resolveDeferred(true);
  const resolveDeferred = DeferredIsUsingPasscode.resolveDeferred;
  const deferredSpy = vi.spyOn(DeferredIsUsingPasscode, 'resolveDeferred').mockImplementation((value) => {
    state.events.push(`deferred:${value}`);
    resolveDeferred.call(DeferredIsUsingPasscode, value);
  });

  try {
    await expect(usePasscodeActions().unlockWithPasscode('a passcode')).rejects.toThrow('Passcode startup recovery did not finish');
    expect(DeferredIsUsingPasscode.isUsingPasscodeUndeferred()).toBeUndefined();
    expect(state.passcodeData.recoveryPending).toBe(true);

    await expect(usePasscodeActions().unlockWithPasscode('a passcode')).resolves.toBeUndefined();

    expect(state.events).toContain('legacy-cleanup-unblocked');
    expect(state.events.indexOf('key:set')).toBeLessThan(state.events.lastIndexOf('legacy-cleanup:null'));
    expect(state.events.indexOf('deferred:true')).toBeLessThan(state.events.lastIndexOf('legacy-cleanup:null'));
    expect(state.passcodeData.recoveryPending).toBe(false);
    expect(DeferredIsUsingPasscode.isUsingPasscodeUndeferred()).toBe(true);
  } finally {
    deferredSpy.mockRestore();
    state.settings = previousSettings;
    state.managerSettings = previousManagerSettings;
    state.passcodeData = previousPasscodeData;
    DeferredIsUsingPasscode.resetDeferred();
    DeferredIsUsingPasscode.resolveDeferred(false);
  }
});

it('re-enables page and worker caches when recovery completes', async() => {
  const previousSettings = state.settings;
  const previousPasscodeData = state.passcodeData;
  state.events.length = 0;
  state.coldRestart = false;
  state.settings = {passcode: {enabled: false}};
  state.passcodeData = {
    verificationHash: new Uint8Array(),
    verificationSalt: new Uint8Array(),
    encryptionSalt: new Uint8Array(),
    recoveryPending: true
  };
  DeferredIsUsingPasscode.resetDeferred();
  DeferredIsUsingPasscode.resolveDeferred(true);

  try {
    await usePasscodeActions().unlockWithPasscode('a passcode');

    expect(state.events).toContain('page-cache:true');
    expect(state.events).toContain('main-cache:true');
    expect(state.events).toContain('service-cache:true');
    expect(state.events.indexOf('service-cache:true')).toBeLessThan(state.events.lastIndexOf('passcode-recovery:false'));
  } finally {
    state.settings = previousSettings;
    state.passcodeData = previousPasscodeData;
    DeferredIsUsingPasscode.resetDeferred();
    DeferredIsUsingPasscode.resolveDeferred(false);
  }
});

it('uses defaults when no settings row exists during recovery', async() => {
  const previousSettings = state.settings;
  const previousPasscodeData = state.passcodeData;
  state.events.length = 0;
  state.coldRestart = true;
  state.settings = undefined;
  state.passcodeData = {
    verificationHash: new Uint8Array(),
    verificationSalt: new Uint8Array(),
    encryptionSalt: new Uint8Array(),
    recoveryPending: true
  };
  DeferredIsUsingPasscode.resetDeferred();
  DeferredIsUsingPasscode.resolveDeferred(true);

  try {
    await usePasscodeActions().unlockWithPasscode('a passcode');

    expect(state.events).toContain('save-settings-durable');
    expect(state.settings.passcode.enabled).toBe(true);
    expect(state.passcodeData.recoveryPending).toBe(false);
    expect(DeferredIsUsingPasscode.isUsingPasscodeUndeferred()).toBe(true);
  } finally {
    state.settings = previousSettings;
    state.passcodeData = previousPasscodeData;
    DeferredIsUsingPasscode.resetDeferred();
    DeferredIsUsingPasscode.resolveDeferred(false);
  }
});

it('keeps startup locked when the settings read fails during recovery', async() => {
  const previousSettings = state.settings;
  const previousPasscodeData = state.passcodeData;
  const previousReadError = state.settingsReadError;
  state.events.length = 0;
  state.coldRestart = true;
  state.settingsReadError = new Error('settings read failed');
  state.passcodeData = {
    verificationHash: new Uint8Array(),
    verificationSalt: new Uint8Array(),
    encryptionSalt: new Uint8Array(),
    recoveryPending: true
  };
  DeferredIsUsingPasscode.resetDeferred();
  DeferredIsUsingPasscode.resolveDeferred(true);

  try {
    await expect(usePasscodeActions().unlockWithPasscode('a passcode')).rejects.toThrow('Passcode startup recovery did not finish');

    expect(state.events).not.toContain('save-settings-durable');
    expect(state.events).not.toContain('set-settings-silent');
    expect(state.passcodeData.recoveryPending).toBe(true);
    expect(DeferredIsUsingPasscode.isUsingPasscodeUndeferred()).toBeUndefined();
  } finally {
    state.settings = previousSettings;
    state.passcodeData = previousPasscodeData;
    state.settingsReadError = previousReadError;
    DeferredIsUsingPasscode.resetDeferred();
    DeferredIsUsingPasscode.resolveDeferred(false);
  }
});
