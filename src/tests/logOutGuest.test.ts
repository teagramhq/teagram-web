import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => {
  const logOut = vi.fn();
  return {
    confirmationPopup: vi.fn(),
    logOut,
    forgetGuest: vi.fn(),
    lifecycleImportCount: 0,
    toastNew: vi.fn(),
    currentAccount: 1 as 1 | 2,
    accountReadError: undefined as Error | undefined,
    session: {accountNumber: 1, ended: false},
    userIds: {1: 42, 2: 43} as Record<number, number>,
    guestCredentials: ['guest-B'] as string[],
    accountReads: [] as {accountNumber: number, fresh?: boolean}[],
    isGuest: vi.fn()
  };
});

vi.mock('@components/confirmationPopup', () => ({default: mocks.confirmationPopup}));
vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));
vi.mock('@lib/accounts/getCurrentAccount', () => ({
  getCurrentAccount: () => mocks.currentAccount,
  getAccountSession: () => mocks.session,
  isSessionLeaving: (session: {ended: boolean}) => session.ended
}));
vi.mock('@lib/accounts/accountController', () => ({
  default: {
    get: async(accountNumber: number, fresh?: boolean) => {
      mocks.accountReads.push({accountNumber, fresh});
      if(mocks.accountReadError) throw mocks.accountReadError;
      return {userId: mocks.userIds[accountNumber]};
    }
  }
}));
vi.mock('@lib/currentGuestAccountSnapshotIdentity', () => ({isCurrentAccountGuest: mocks.isGuest}));
vi.mock('@lib/rootScope', () => ({default: {myId: 42, managers: {apiManager: {logOut: mocks.logOut}}}}));
vi.mock('@lib/guestAccountLifecycle', () => {
  mocks.lifecycleImportCount++;
  return {createCurrentGuestAccountLifecycle: () => ({forget: mocks.forgetGuest})};
});

import showLogOutPopup from '@components/popups/logOut';
import lang from '@/lang';

describe('guest sign-out confirmation', () => {
  beforeEach(() => {
    mocks.confirmationPopup.mockReset().mockResolvedValue(undefined);
    mocks.logOut.mockReset();
    mocks.forgetGuest.mockReset().mockResolvedValue({kind: 'forgotten'});
    mocks.toastNew.mockReset();
    mocks.currentAccount = 1;
    mocks.accountReadError = undefined;
    mocks.session = {accountNumber: 1, ended: false};
    mocks.userIds[1] = 42;
    mocks.guestCredentials = ['guest-B'];
    mocks.accountReads = [];
    mocks.isGuest.mockReset().mockResolvedValue(true);
  });

  it('loads the guest lifecycle only after sign-out confirmation', async() => {
    expect(mocks.lifecycleImportCount).toBe(0);

    showLogOutPopup();

    await vi.waitFor(() => expect(mocks.lifecycleImportCount).toBe(1));
  });

  it('warns before signing out and uses the guest lifecycle after confirmation', async() => {
    showLogOutPopup();

    await vi.waitFor(() => expect(mocks.confirmationPopup).toHaveBeenCalledWith(expect.objectContaining({
      descriptionLangKey: 'Teagram.Guest.SignOutWarning'
    })));
    expect(mocks.isGuest).toHaveBeenCalledWith(42);
    await vi.waitFor(() => expect(mocks.forgetGuest).toHaveBeenCalledOnce());
    expect(mocks.logOut).not.toHaveBeenCalled();
  });

  it('asks an account not known to be a guest without a word about guests', async() => {
    mocks.isGuest.mockResolvedValueOnce(false);

    showLogOutPopup();

    await vi.waitFor(() => expect(mocks.confirmationPopup).toHaveBeenCalledWith(expect.objectContaining({
      descriptionLangKey: 'LogOut.Description'
    })));
    expect(lang['LogOut.Description']).not.toMatch(/guest/i);
  });

  it('asks and signs out nothing when it cannot tell whether the account is a guest', async() => {
    const error = new Error('storage unavailable');
    mocks.isGuest.mockRejectedValueOnce(error);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    showLogOutPopup();

    await vi.waitFor(() => expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Teagram.SignOutFailed'}));
    expect(mocks.confirmationPopup).not.toHaveBeenCalled();
    expect(mocks.forgetGuest).not.toHaveBeenCalled();
    expect(mocks.logOut).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it.each([
    ['the account cannot be read', () => { mocks.accountReadError = new Error('account unavailable'); }],
    ['the saved guests cannot be checked again', () => mocks.forgetGuest.mockResolvedValueOnce({kind: 'error'})],
    ['the session changed while the question waited', () => mocks.forgetGuest.mockResolvedValueOnce({kind: 'cancelled'})],
    ['the check throws', () => mocks.forgetGuest.mockRejectedValueOnce(new Error('storage unavailable'))]
  ])('tells an ordinary account, without a word about guests, that it was not signed out when %s', async(_, fail) => {
    mocks.isGuest.mockResolvedValueOnce(false);
    fail();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    showLogOutPopup();

    await vi.waitFor(() => expect(mocks.toastNew).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Teagram.SignOutFailed'}));
    expect(lang['Teagram.SignOutFailed']).not.toMatch(/guest/i);
    expect(mocks.logOut).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('uses regular sign-out when the current account is not a saved guest', async() => {
    mocks.forgetGuest.mockResolvedValueOnce({kind: 'noGuest'});

    showLogOutPopup();

    await vi.waitFor(() => expect(mocks.logOut).toHaveBeenCalledOnce());
    expect(mocks.forgetGuest).toHaveBeenCalledOnce();
  });

  it('keeps the guest session if forgetting credentials fails', async() => {
    mocks.forgetGuest.mockResolvedValueOnce({kind: 'error', errorType: 'NETWORK_ERROR'});

    showLogOutPopup();

    await vi.waitFor(() => expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Teagram.Guest.SignOutFailed'}));
    expect(mocks.logOut).not.toHaveBeenCalled();
  });

  it('shows a general sign-out error and logs it when a regular account cannot log out', async() => {
    const error = new Error('offline');
    mocks.forgetGuest.mockResolvedValueOnce({kind: 'noGuest'});
    mocks.logOut.mockRejectedValueOnce(error);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    showLogOutPopup();

    await vi.waitFor(() => expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Teagram.SignOutFailed'}));
    expect(consoleError).toHaveBeenCalledWith(expect.anything(), expect.anything(), '[LogOutPopup]', 'Could not sign out of the account', error);
    consoleError.mockRestore();
  });

  it('shows the guest sign-out error and logs it when forgetting throws', async() => {
    const error = new Error('storage unavailable');
    mocks.forgetGuest.mockRejectedValueOnce(error);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    showLogOutPopup();

    await vi.waitFor(() => expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Teagram.Guest.SignOutFailed'}));
    expect(consoleError).toHaveBeenCalledWith(expect.anything(), expect.anything(), '[LogOutPopup]', 'Could not sign out', error);
    expect(mocks.logOut).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('signs out the account it was confirmed on when the tab switched accounts while the popup waited', async() => {
    let confirm!: () => void;
    mocks.confirmationPopup.mockReturnValueOnce(new Promise<void>((resolve) => { confirm = resolve; }));

    showLogOutPopup();
    mocks.currentAccount = 2;
    confirm();

    await vi.waitFor(() => expect(mocks.forgetGuest).toHaveBeenCalledOnce());
    expect(mocks.forgetGuest).toHaveBeenCalledWith({accountNumber: 1, accountUserId: 42, isLeaving: expect.any(Function)});
  });

  it('lets the lifecycle see that the session the sign-out was confirmed in ended, even if the tab came back to that account', async() => {
    let confirm!: () => void;
    mocks.confirmationPopup.mockReturnValueOnce(new Promise<void>((resolve) => { confirm = resolve; }));

    showLogOutPopup();
    mocks.session.ended = true;
    confirm();

    await vi.waitFor(() => expect(mocks.forgetGuest).toHaveBeenCalledOnce());
    expect(mocks.forgetGuest.mock.calls[0][0].isLeaving()).toBe(true);
  });

  it('does not sign out the account the tab is on now when the confirmed one has changed, and says the sign-out did not happen', async() => {
    mocks.forgetGuest.mockResolvedValueOnce({kind: 'cancelled'});

    showLogOutPopup();

    await vi.waitFor(() => expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Teagram.Guest.SignOutFailed'}));
    expect(mocks.forgetGuest).toHaveBeenCalledOnce();
    expect(mocks.logOut).not.toHaveBeenCalled();
  });

  it('logs and shows the sign-out error when the account cannot be read as the popup opens', async() => {
    const error = new Error('account unavailable');
    mocks.accountReadError = error;
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    showLogOutPopup();

    await vi.waitFor(() => expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Teagram.Guest.SignOutFailed'}));
    expect(consoleError).toHaveBeenCalledWith(expect.anything(), expect.anything(), '[LogOutPopup]', 'Could not verify the account to sign out of', error);
    expect(mocks.forgetGuest).not.toHaveBeenCalled();
    expect(mocks.logOut).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('keeps the replacement user credentials when the displayed account slot has already shifted', async() => {
    mocks.userIds[1] = 43;
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.forgetGuest.mockImplementationOnce(async() => {
      mocks.guestCredentials = [];
      return {kind: 'forgotten'};
    });

    showLogOutPopup();

    await vi.waitFor(() => expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Teagram.Guest.SignOutFailed'}));
    expect(mocks.accountReads).toContainEqual({accountNumber: 1, fresh: true});
    expect(mocks.forgetGuest).not.toHaveBeenCalled();
    expect(mocks.guestCredentials).toEqual(['guest-B']);
    expect(mocks.logOut).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith(expect.anything(), expect.anything(), '[LogOutPopup]', 'Could not verify the account to sign out of', expect.any(Error));
    consoleError.mockRestore();
  });
});
