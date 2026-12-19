import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.hoisted(() => {
  document.body.innerHTML = '<div id="main-columns"><div id="column-left"><div class="item-main"><div class="sidebar-header"></div></div><div class="sidebar-slider"><button class="sidebar-back-button"></button></div></div><div id="chatlist-container"></div></div>';
  if(!window.matchMedia) {
    window.matchMedia = ((query: string) => ({matches: false, media: query, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false})) as any;
  }
});

const mocks = vi.hoisted(() => ({
  getTotalAccounts: vi.fn(async() => 1),
  getFreeAccountNumber: vi.fn(async() => 2),
  hasSomeonePremium: vi.fn(async() => true),
  getOpenTabsCount: vi.fn(() => 1),
  changeAccount: vi.fn(),
  changeAccountWithPrivateInviteHandoff: vi.fn(async() => true),
  addAccount: vi.fn(async() => {}),
  isUsingPasscode: vi.fn(async() => false),
  // * pending until a test decides what the user answered
  confirmationPopup: vi.fn((_options: unknown) => new Promise<void>(() => {}))
}));

vi.mock('@lib/accounts/accountController', () => ({
  default: {getTotalAccounts: mocks.getTotalAccounts, getFreeAccountNumber: mocks.getFreeAccountNumber}
}));
vi.mock('@lib/apiManagerProxy', () => ({
  default: {hasSomeonePremium: mocks.hasSomeonePremium, getOpenTabsCount: mocks.getOpenTabsCount}
}));
vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {isUsingPasscode: mocks.isUsingPasscode}}));
vi.mock('@lib/accounts/changeAccount', () => ({
  changeAccount: mocks.changeAccount,
  changeAccountWithPrivateInviteHandoff: mocks.changeAccountWithPrivateInviteHandoff
}));
vi.mock('@lib/accounts/addAccount', () => ({default: mocks.addAccount}));
vi.mock('@components/confirmationPopup', () => ({default: mocks.confirmationPopup}));
vi.mock('@components/clientPip', () => ({
  default: vi.fn(),
  closeClientPip: vi.fn(),
  isClientPipOpen: () => false
}));

vi.mock('@lib/appImManager', () => ({default: {goOffline: vi.fn()}}));
vi.mock('@components/sidebarRight', () => ({default: {}}));

import appSidebarLeft from '@components/sidebarLeft';
import appNavigationController from '@components/appNavigationController';
import {registerHotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

registerHotReloadGuard({addAccount: mocks.addAccount as any});

const sameTabClick = {ctrlKey: false, metaKey: false} as MouseEvent;
const ctrlClick = {ctrlKey: true, metaKey: false} as MouseEvent;

describe('adding an account from the sidebar picks a free slot', () => {
  beforeEach(() => {
    mocks.getTotalAccounts.mockResolvedValue(1);
    mocks.getFreeAccountNumber.mockResolvedValue(2);
    mocks.hasSomeonePremium.mockResolvedValue(true);
    mocks.getOpenTabsCount.mockReturnValue(1);
    mocks.isUsingPasscode.mockResolvedValue(false);
    mocks.changeAccount.mockClear();
    mocks.changeAccountWithPrivateInviteHandoff.mockClear();
    mocks.addAccount.mockClear();
    mocks.confirmationPopup.mockClear();
  });

  it('says the account was not added and reloads the page when the user tries again, since a failed chunk is not requested again', async() => {
    const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
    mocks.addAccount.mockRejectedValueOnce(new Error('chunk failed to load'));
    // * the user chooses to try again
    mocks.confirmationPopup.mockResolvedValueOnce(undefined);

    await expect(appSidebarLeft.addAccount(sameTabClick)).resolves.toBe('failed');

    await vi.waitFor(() => expect(mocks.confirmationPopup).toHaveBeenCalledWith(expect.objectContaining({
      titleLangKey: 'Teagram.AddAccount.FailedTitle',
      button: expect.objectContaining({langKey: 'Teagram.AddAccount.Retry'})
    })));
    await vi.waitFor(() => expect(reload).toHaveBeenCalledWith(false));
    // * no in-place retry of the same import: it would get the same rejection back
    expect(mocks.addAccount).toHaveBeenCalledTimes(1);
    reload.mockRestore();
  });

  it('signs in over the app in place when clicked in the same tab, without reloading it', async() => {
    await appSidebarLeft.addAccount(sameTabClick);

    expect(mocks.addAccount).toHaveBeenCalledWith(2, expect.any(Function));
    expect(mocks.changeAccount).not.toHaveBeenCalled();
  });

  it('keeps the reload for a legacy invite that asks for the same tab', async() => {
    await appSidebarLeft.addAccount(undefined, true);

    // * the reload names the slot the legacy invite was added to
    expect(mocks.changeAccount).toHaveBeenCalledWith(2, false, undefined, undefined, true);
    expect(mocks.addAccount).not.toHaveBeenCalled();
  });

  it('opens a new tab for the account when clicked with ctrl', async() => {
    await appSidebarLeft.addAccount(ctrlClick);

    expect(mocks.changeAccount).toHaveBeenCalledWith(2, true);
    expect(mocks.addAccount).not.toHaveBeenCalled();
  });

  // * the first slot is free with the second one signed in: the layout of an account Web A signed out of
  it('signs the empty first slot in over the app with ctrl, without a tab the redirect would send on', async() => {
    mocks.getTotalAccounts.mockResolvedValue(1);
    mocks.getFreeAccountNumber.mockResolvedValue(1);

    await appSidebarLeft.addAccount(ctrlClick);

    expect(mocks.addAccount).toHaveBeenCalledWith(1, expect.any(Function));
    expect(mocks.changeAccount).not.toHaveBeenCalled();
  });

  it('signs the empty first slot in over the app in single-tab passcode mode, without a new tab', async() => {
    mocks.getTotalAccounts.mockResolvedValue(1);
    mocks.getFreeAccountNumber.mockResolvedValue(1);
    mocks.isUsingPasscode.mockResolvedValue(true);
    mocks.getOpenTabsCount.mockReturnValue(1);

    await appSidebarLeft.addAccount(sameTabClick);

    expect(mocks.addAccount).toHaveBeenCalledWith(1, expect.any(Function));
    expect(mocks.changeAccount).not.toHaveBeenCalled();
  });

  it('still opens another slot in a new tab with ctrl and in single-tab passcode mode', async() => {
    mocks.isUsingPasscode.mockResolvedValue(true);
    mocks.getOpenTabsCount.mockReturnValue(1);

    await appSidebarLeft.addAccount(ctrlClick);
    expect(mocks.changeAccount).toHaveBeenLastCalledWith(2, true);

    await appSidebarLeft.addAccount(sameTabClick);
    expect(mocks.changeAccount).toHaveBeenLastCalledWith(2, true, undefined, undefined, false);
    expect(mocks.addAccount).not.toHaveBeenCalled();
  });

  it('hands an invite to the empty first slot when the second one is signed in, naming that slot in the URL', async() => {
    mocks.getTotalAccounts.mockResolvedValue(1);
    mocks.getFreeAccountNumber.mockResolvedValue(1);
    const inviteHandoff = {cancel: vi.fn()} as any;

    await expect(appSidebarLeft.addAccount(undefined, false, undefined, inviteHandoff)).resolves.toBe('added');

    expect(mocks.changeAccountWithPrivateInviteHandoff).toHaveBeenCalledWith(1, inviteHandoff);
  });

  it('hands an invite to the free slot, not the one after the last account when Web A left a gap', async() => {
    // * accounts in slots 1 and 3: slot 2 is free, and total + 1 (3) is occupied
    mocks.getTotalAccounts.mockResolvedValue(2);
    mocks.getFreeAccountNumber.mockResolvedValue(2);
    const inviteHandoff = {cancel: vi.fn()} as any;

    await appSidebarLeft.addAccount(undefined, false, undefined, inviteHandoff);

    expect(mocks.changeAccountWithPrivateInviteHandoff).toHaveBeenCalledWith(2, inviteHandoff);
  });
});
