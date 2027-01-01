import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {GuestCredentialRecord} from '@lib/guestAccountTypes';

// * the question and the sign-out read the same saved guests, with nothing between them stubbed: the warning shows
// * exactly when the sign-out goes on to forget a guest

const mocks = vi.hoisted(() => ({
  currentAccount: 1,
  leaveAccountWhileReading: false,
  records: [] as GuestCredentialRecord[],
  confirmationPopup: vi.fn(),
  toastNew: vi.fn(),
  logOut: vi.fn(),
  forgotten: vi.fn()
}));

vi.mock('@components/confirmationPopup', () => ({default: mocks.confirmationPopup}));
vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));
vi.mock('@lib/accounts/getCurrentAccount', () => ({
  getCurrentAccount: () => mocks.currentAccount,
  getAccountSession: () => ({accountNumber: 1}),
  isSessionLeaving: () => false
}));
vi.mock('@lib/accounts/accountController', () => ({default: {get: async() => ({userId: 42})}}));
vi.mock('@lib/rootScope', () => ({default: {myId: 42, managers: {apiManager: {logOut: mocks.logOut}}}}));
vi.mock('@lib/sessionStorage', () => ({default: {get: async() => {
  if(mocks.leaveAccountWhileReading) mocks.currentAccount = 2;
  return mocks.records;
}}}));
vi.mock('@lib/guestAccountIdentity', () => ({
  getActiveGuestServerIdentity: () => ({serverId: 'server', keyFingerprint: 'fingerprint'}),
  isGuestServerIdentityCurrent: () => true
}));
vi.mock('@lib/guestAccountLock', () => ({createGuestAccountServerLock: async(_: string, callback: () => unknown) => callback()}));
// * only a forgotten guest is announced to the other tabs
vi.mock('@lib/guestCredentialBroadcast', () => ({
  listenForGuestCredentialInvalidation: () => () => {},
  notifyGuestCredentialInvalidation: mocks.forgotten
}));

import showLogOutPopup from '@components/popups/logOut';

const record = (binding: Partial<GuestCredentialRecord>): GuestCredentialRecord => ({
  version: 1,
  serverId: 'server',
  keyFingerprint: 'fingerprint',
  username: 'guest_abcdefghijklmnop',
  password: 'A'.repeat(43),
  status: 'committed',
  ...binding
});

describe('the sign-out question and what the sign-out forgets', () => {
  beforeEach(() => {
    mocks.currentAccount = 1;
    mocks.leaveAccountWhileReading = false;
    mocks.confirmationPopup.mockReset().mockResolvedValue(undefined);
    mocks.toastNew.mockReset();
    mocks.logOut.mockReset().mockResolvedValue(undefined);
    mocks.forgotten.mockReset();
  });

  it.each([
    ['bound to the account signing out', {accountUserId: 42, accountNumber: 1}, true],
    ['bound to no account', {accountNumber: 1}, false],
    ['bound to another slot', {accountUserId: 43, accountNumber: 2}, false]
  ] as const)('agree for a guest record %s', async(_, binding, isGuest) => {
    mocks.records = [record(binding)];

    showLogOutPopup();
    await vi.waitFor(() => expect(mocks.logOut).toHaveBeenCalledOnce());

    expect(mocks.confirmationPopup).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      descriptionLangKey: isGuest ? 'Teagram.Guest.SignOutWarning' : 'LogOut.Description'
    }));
    expect(mocks.forgotten).toHaveBeenCalledTimes(isGuest ? 1 : 0);
    expect(mocks.records[0].password).toBe(isGuest ? '' : 'A'.repeat(43));
    expect(mocks.toastNew).not.toHaveBeenCalled();
  });

  it('asks and signs out nothing when the tab leaves the account during the check', async() => {
    mocks.records = [record({accountUserId: 42, accountNumber: 1})];
    mocks.leaveAccountWhileReading = true;
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    showLogOutPopup();

    await vi.waitFor(() => expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Teagram.SignOutFailed'}));
    expect(mocks.confirmationPopup).not.toHaveBeenCalled();
    expect(mocks.logOut).not.toHaveBeenCalled();
    expect(mocks.forgotten).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
