import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => {
  const identity = {serverId: `custom-${'a'.repeat(64)}`, keyFingerprint: 'b'.repeat(64)};
  return {
    identity,
    // * slot 1 is the tab's regular account; slot 2 is the one the sign-in is for
    userIds: {1: 111, 2: undefined} as Record<number, number | undefined>,
    stored: undefined as unknown,
    accountGet: vi.fn(async(accountNumber: number) => ({userId: mocks.userIds[accountNumber]})),
    saveGuestCredentials: vi.fn(async(_records: unknown) => {}),
    invokeApi: vi.fn(async(): Promise<never> => {
      throw Object.assign(new Error('offline'), {type: 'NETWORK_UNAVAILABLE'});
    })
  };
});

vi.mock('@lib/accounts/accountController', () => ({default: {get: mocks.accountGet}}));
vi.mock('@lib/sessionStorage', () => ({
  default: {
    get: vi.fn(async(key: string) => key === 'guestCredentials' ? mocks.stored : undefined),
    set: vi.fn(async() => {}),
    flush: vi.fn(async() => {}),
    delete: vi.fn(async() => {})
  }
}));
vi.mock('@lib/guestCredentialStorage', () => ({saveGuestCredentials: mocks.saveGuestCredentials}));
vi.mock('@lib/guestAccountIdentity', () => ({
  getActiveGuestServerIdentity: () => mocks.identity,
  isGuestServerIdentityCurrent: (identity: typeof mocks.identity) =>
    identity.serverId === mocks.identity.serverId && identity.keyFingerprint === mocks.identity.keyFingerprint
}));
vi.mock('@lib/guestAccountLock', () => ({createGuestAccountServerLock: (_name: string, callback: () => unknown) => callback()}));
vi.mock('@lib/guestCredentialBroadcast', () => ({
  listenForGuestCredentialInvalidation: () => () => {},
  notifyGuestCredentialInvalidation: vi.fn()
}));

import {createCurrentGuestAccountLifecycle} from '@lib/guestAccountLifecycle';

function makeManagers() {
  return {
    apiManager: {
      invokeApi: mocks.invokeApi,
      setUser: vi.fn(async() => {}),
      logOut: vi.fn(async() => {}),
      clearInvalidatedGuestAccount: vi.fn(async() => {})
    },
    passwordManager: {
      getState: vi.fn(async() => ({})),
      getInputCheckPassword: vi.fn(async() => ({})),
      updateSettings: vi.fn(async() => ({}))
    }
  };
}

describe('the guest sign-in of an account added over another one', () => {
  beforeEach(() => {
    mocks.userIds = {1: 111, 2: undefined};
    mocks.stored = undefined;
    mocks.accountGet.mockClear();
    mocks.saveGuestCredentials.mockClear();
    mocks.invokeApi.mockClear();
  });

  it('creates the guest in the slot the sign-in is for, not in the regular account the tab shows', async() => {
    const lifecycle = createCurrentGuestAccountLifecycle(makeManagers() as any, {accountNumber: 2});

    const result = await lifecycle.create();

    // * slot 1 signed in is no reason for the sign-in of slot 2 to refuse: nothing of slot 1 is read or written
    expect(result).not.toEqual({kind: 'accountInUse'});
    expect(mocks.accountGet).not.toHaveBeenCalledWith(1);
    expect(mocks.accountGet).toHaveBeenCalledWith(2);
    const written = mocks.saveGuestCredentials.mock.calls.flatMap(([records]) => records as {accountNumber: number}[]);
    expect(written.length).toBeGreaterThan(0);
    expect(written.every((record) => record.accountNumber === 2)).toBe(true);
  });

  it('does not take over the only guest kept for slot 1 when slot 2 adds an account', async() => {
    mocks.userIds = {1: 111, 2: undefined};
    const slotOneGuest = {
      version: 1,
      serverId: mocks.identity.serverId,
      keyFingerprint: mocks.identity.keyFingerprint,
      username: 'guest_aaaaaaaaaaaaaaaa',
      password: 'P'.repeat(43),
      status: 'committed',
      accountUserId: 111,
      accountNumber: 1
    };
    mocks.stored = [slotOneGuest];
    const lifecycle = createCurrentGuestAccountLifecycle(makeManagers() as any, {accountNumber: 2});

    await expect(lifecycle.reauthenticate()).resolves.toEqual({kind: 'noGuest'});
    // * slot 1's credentials are neither rewritten to slot 2 nor dropped
    expect(mocks.saveGuestCredentials).not.toHaveBeenCalled();
    expect(mocks.stored).toEqual([slotOneGuest]);
  });

  it('restores the guest kept for its own slot, whatever the regular account in the tab is', async() => {
    mocks.userIds = {1: 111, 2: 222};
    mocks.stored = [{
      version: 1,
      serverId: mocks.identity.serverId,
      keyFingerprint: mocks.identity.keyFingerprint,
      username: 'guest_aaaaaaaaaaaaaaaa',
      password: 'P'.repeat(43),
      status: 'committed',
      accountUserId: 222,
      accountNumber: 2
    }];
    const lifecycle = createCurrentGuestAccountLifecycle(makeManagers() as any, {accountNumber: 2});

    await expect(lifecycle.create()).resolves.toEqual({kind: 'existing', username: 'guest_aaaaaaaaaaaaaaaa', userId: 222});
    expect(mocks.accountGet).not.toHaveBeenCalledWith(1);
  });
});
