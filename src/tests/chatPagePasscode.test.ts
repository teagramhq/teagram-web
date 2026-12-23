import {afterEach, expect, it, vi} from 'vitest';

const state = vi.hoisted(() => ({
  events: [] as string[],
  rejectPrepare: false,
  rejectServiceToggle: undefined as boolean | undefined,
  mainToggleErrors: [] as (string | undefined)[],
  legacyCleanupErrors: [] as (string | undefined)[],
  waitForLegacyPasscode: false,
  beforeCacheEnable: undefined as () => void,
  beforeLegacyCleanup: undefined as () => void,
  passcodeData: undefined as any,
  settingsReadError: undefined as unknown,
  settings: {passcode: {enabled: false}} as any,
  managerSettings: {passcode: {enabled: false}} as any,
  coldRestart: false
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
      if(type === 'toggleUsingPasscode') {
        state.events.push(`main-toggle:${payload.isUsingPasscode}`);
        const error = state.mainToggleErrors.shift();
        if(error) throw new Error(error);
      }
      if(type === 'preparePasscodeSnapshots' && state.rejectPrepare) throw new Error('prepare failed');
    },
    serviceMessagePort: {invoke: async(type: string, payload?: any) => {
      state.events.push(`service:${type}`);
      if(type === 'toggleCacheStorage') state.events.push(`service-cache:${payload}`);
      if(type === 'toggleCacheStorage' && payload) state.beforeCacheEnable?.();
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
      if(value === null) state.beforeLegacyCleanup?.();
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

import {getCommonDatabaseState} from '@config/databases/state';
import IDBStorage from '@lib/files/idb';
import {usePasscodeActions} from '@lib/passcode/actions';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import {blockSnapshotReads, snapshotReadGuard, unblockSnapshotReads} from '@lib/chatPageSnapshot';

afterEach(() => {
  state.coldRestart = false;
  state.legacyCleanupErrors = [];
  state.waitForLegacyPasscode = false;
  state.beforeCacheEnable = undefined;
  state.beforeLegacyCleanup = undefined;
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

it.each<[string, Uint8Array, object]>([
  ['another tab has enabled', new Uint8Array([1]), {}],
  ['a setup stopped before writing the record of the accounts', undefined, {recoveryPending: true}]
])('does not replace the salts of a passcode %s', async(_name, data, passcode) => {
  state.events.length = 0;
  const db = getCommonDatabaseState();
  const record = new IDBStorage(db, 'localStorage__encrypted');
  const metadata = new IDBStorage(db, 'session');
  if(data) await record.save('data', data);
  await metadata.save('passcode', passcode);

  await expect(usePasscodeActions().enablePasscode('a passcode')).rejects.toThrow('passcode');

  expect(state.events).toEqual([]);
  await record.clear();
  await metadata.clear();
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

const setup = (salt: number, recoveryPending?: boolean) => ({
  verificationHash: new Uint8Array([salt]),
  verificationSalt: new Uint8Array([salt]),
  encryptionSalt: new Uint8Array(salt ? [salt] : []),
  recoveryPending
});

type OtherTabCase = [string, 'unlockWithPasscode' | 'enablePasscode', 'beforeCacheEnable' | 'beforeLegacyCleanup', ReturnType<typeof setup>];

/** Another tab stores its own passcode entry while this one is about to end its setup */
async function endSetupAfterAnotherTab([, action, pauseAt, otherTabs]: OtherTabCase) {
  state.events.length = 0;
  state.coldRestart = false;
  state.settings = {passcode: {enabled: false}};
  state.passcodeData = action === 'unlockWithPasscode' ? setup(0, true) : undefined;
  DeferredIsUsingPasscode.resetDeferred();
  DeferredIsUsingPasscode.resolveDeferred(action === 'unlockWithPasscode');
  state[pauseAt] = () => { state.passcodeData = otherTabs; };
  await usePasscodeActions()[action]('a passcode');
}

// * the artifacts of the mocked enable have empty salts, those of `setup(0)`
it.each<OtherTabCase>([
  ['startup recovery, having changed the passcode', 'unlockWithPasscode', 'beforeCacheEnable', setup(2)],
  ['startup recovery, having removed the passcode', 'unlockWithPasscode', 'beforeCacheEnable', undefined],
  ['startup recovery, setting up another passcode', 'unlockWithPasscode', 'beforeCacheEnable', setup(2, true)],
  ['enabling, having changed the passcode', 'enablePasscode', 'beforeLegacyCleanup', setup(2)],
  ['enabling, having removed the passcode', 'enablePasscode', 'beforeLegacyCleanup', undefined],
  ['enabling, setting up another passcode', 'enablePasscode', 'beforeLegacyCleanup', setup(2, true)]
])('locks and keeps what another tab has stored during %s', async(...args) => {
  const failure = await endSetupAfterAnotherTab(args).catch((error) => error);

  expect(failure?.cause).toMatchObject({name: 'PasscodeStorageError'});
  expect(state.passcodeData).toBe(args[3]);
  expect(state.events).toContain('lock-screen');
  expect(state.events).not.toContain('event:true');
  expect(DeferredIsUsingPasscode.isUsingPasscodeUndeferred()).toBeUndefined();
  // * the service worker is one for all the tabs, and with no setup left to recover nothing else would turn it on
  expect(state.events.filter((event) => event.startsWith('service-cache')).pop()).toBe('service-cache:true');
});

it.each<OtherTabCase>([
  ['startup recovery', 'unlockWithPasscode', 'beforeCacheEnable', setup(0)],
  ['enabling', 'enablePasscode', 'beforeLegacyCleanup', setup(0)]
])('succeeds when another tab has ended the same setup during %s', async(...args) => {
  await endSetupAfterAnotherTab(args);

  expect(state.passcodeData).toBe(args[3]);
  expect(state.events).toContain('event:true');
  expect(state.events).not.toContain('lock-screen');
});

it('unlocks with the passcode another tab has set during the setup', async() => {
  await expect(endSetupAfterAnotherTab(['', 'enablePasscode', 'beforeLegacyCleanup', setup(2)])).rejects.toThrow();
  expect(DeferredIsUsingPasscode.isUsingPasscodeUndeferred()).toBeUndefined();

  await usePasscodeActions().unlockWithPasscode('another passcode');

  expect(DeferredIsUsingPasscode.isUsingPasscodeUndeferred()).toBe(true);
});
