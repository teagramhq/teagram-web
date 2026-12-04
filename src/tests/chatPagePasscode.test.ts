import {expect, it, vi} from 'vitest';

const state = vi.hoisted(() => ({
  events: [] as string[],
  rejectPrepare: false,
  rejectServiceToggle: undefined as boolean | undefined,
  mainToggleErrors: [] as (string | undefined)[],
  passcodeData: undefined as any,
  settings: {} as any
}));

vi.mock('@lib/solidjs/hotReloadGuard', () => ({useLockScreenHotReloadGuard: () => ({
  rootScope: {
    dispatchEvent: (_event: string, value: boolean) => { state.events.push(`event:${value}`); },
    managers: {appStateManager: {getState: async() => ({settings: state.settings})}}
  },
  apiManagerProxy: {
    invokeVoid: async(type: string, payload?: any) => { state.events.push(`${type}:${payload}`); },
    invoke: async(type: string, payload?: any) => {
      state.events.push(type);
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
  get: async(key: string) => key === 'passcode' ? state.passcodeData : undefined,
  set: async(values: any) => {
    state.events.push('save-passcode');
    if(values.passcode) {
      state.events.push(`passcode-recovery:${values.passcode.recoveryPending}`);
      state.passcodeData = values.passcode;
    }
  },
  setDurably: async() => { state.events.push('save-settings-durable'); },
  delete: async() => {
    state.events.push('delete-passcode');
    state.passcodeData = undefined;
  }
}}));
vi.mock('@lib/files/cacheStorage', () => ({default: {
  temporarilyToggle: () => {}, clearEncryptableStorages: async() => {}, resetOpenEncryptableCacheStorages: () => {}
}}));
vi.mock('@stores/appSettings', () => ({useAppSettings: () => [undefined, async(_category: string, _key: string, value: boolean) => {
  state.events.push(`setting:${value}`);
  state.settings.passcode ??= {};
  state.settings.passcode.enabled = value;
}]}));
vi.mock('@lib/accounts/accountController', () => ({default: {
  get: async() => ({}),
  updateStorageForLegacy: async() => {}
}}));
vi.mock('@lib/passcode/keyStore', () => ({default: {save: () => {}}}));
vi.mock('@components/passcodeLock/passcodeLockScreenController', () => ({default: {
  lock: async() => { state.events.push('lock-screen'); }
}}));

import {usePasscodeActions} from '@lib/passcode/actions';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import {blockSnapshotReads, snapshotReadGuard, unblockSnapshotReads} from '@lib/chatPageSnapshot';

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
  await usePasscodeActions().enablePasscode('a passcode');
  expect(state.events.indexOf('preparePasscodeSnapshots')).toBeGreaterThanOrEqual(0);
  expect(state.events.indexOf('preparePasscodeSnapshots')).toBeLessThan(state.events.indexOf('save-passcode'));
  expect(state.events.indexOf('passcode-recovery:true')).toBeLessThan(state.events.indexOf('main-toggle:true'));
  expect(state.events.indexOf('save-settings-durable')).toBeLessThan(state.events.indexOf('passcode-recovery:false'));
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
  state.mainToggleErrors = [];
  state.rejectServiceToggle = undefined;
  state.passcodeData = {
    verificationHash: new Uint8Array(),
    verificationSalt: new Uint8Array(),
    encryptionSalt: new Uint8Array(),
    recoveryPending: true
  };
  state.settings = {};
  DeferredIsUsingPasscode.resetDeferred();
  DeferredIsUsingPasscode.resolveDeferred(true);

  await usePasscodeActions().unlockWithPasscode('a passcode');

  expect(state.events).toContain('main-toggle:true');
  expect(state.events).toContain('service-toggle:true');
  expect(state.events.indexOf('main-toggle:true')).toBeLessThan(state.events.indexOf('service-toggle:true'));
  expect(state.events.indexOf('setting:true')).toBeLessThan(state.events.indexOf('save-settings-durable'));
  expect(state.events.indexOf('save-settings-durable')).toBeLessThan(state.events.lastIndexOf('save-passcode'));
  expect(state.passcodeData.recoveryPending).toBe(false);
  expect(DeferredIsUsingPasscode.isUsingPasscodeUndeferred()).toBe(true);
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
