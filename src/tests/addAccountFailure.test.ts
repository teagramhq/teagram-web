import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  createProxiedManagersForAccount: vi.fn(),
  mountAuthFlow: vi.fn(() => ({back: vi.fn(), leave: vi.fn(async(): Promise<void> => {}), dispose: vi.fn()})),
  // * pending until a test decides what the user answered
  confirmationPopup: vi.fn((_options: unknown) => new Promise<void>(() => {}))
}));

vi.mock('@lib/getProxiedManagers', () => ({createProxiedManagersForAccount: mocks.createProxiedManagersForAccount}));
vi.mock('@/pages/mountAuthFlow', () => ({mountAuthFlow: mocks.mountAuthFlow}));
vi.mock('@components/confirmationPopup', () => ({default: mocks.confirmationPopup}));
vi.mock('@lib/accounts/getCurrentAccount', () => ({getAccountSwitchingTo: (): undefined => undefined}));
vi.mock('@lib/solidjs/hotReloadGuardProvider', () => ({hotReloadGuard: {switchAccount: vi.fn()}}));
vi.mock('@components/appNavigationController', () => ({default: {pushItem: vi.fn(), removeItem: vi.fn()}}));
vi.mock('@components/popups/indexTsx', () => ({default: {POPUPS: []}}));
vi.mock('@components/mediaEditor/openEditors', () => ({closeAllMediaEditors: vi.fn()}));
vi.mock('@components/animationIntersector', () => ({default: {holdUnder: () => () => {}}}));
vi.mock('@helpers/contextMenuController', () => ({default: {close: vi.fn()}}));
vi.mock('@helpers/blurActiveElement', () => ({default: vi.fn()}));
vi.mock('@helpers/idleController', () => ({default: {holdFocus: () => () => {}}}));
vi.mock('@helpers/overlayCounter', () => ({default: {isOverlayActive: false}}));
vi.mock('@helpers/liteMode', () => ({default: {isAvailable: () => false}}));
vi.mock('@helpers/schedulers', () => ({doubleRaf: vi.fn(async() => {})}));
vi.mock('@helpers/schedulers/pause', () => ({default: vi.fn(async() => {})}));
vi.mock('@config/modes', () => ({default: {a11y: false}}));
vi.mock('@config/state', () => ({STATE_INIT: {authState: {_: 'authStateSignIn'}}}));
vi.mock('@lib/rootScope', () => ({default: {addEventListener: vi.fn(), removeEventListener: vi.fn()}}));

import addAccount from '@lib/accounts/addAccount';

function managersWithState(getState: () => Promise<unknown>) {
  return {appStateManager: {getState, pushToState: vi.fn(async() => {})}};
}

describe('adding an account when its sign-in screens fail to open', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="page-chats"></div><div id="skip-to-content"></div>';
    mocks.createProxiedManagersForAccount.mockReset();
    mocks.mountAuthFlow.mockClear();
    mocks.confirmationPopup.mockClear();
  });

  it('says the account was not added and offers to try again', async() => {
    mocks.createProxiedManagersForAccount.mockReturnValue(managersWithState(async() => {
      throw new Error('state unavailable');
    }));

    await addAccount(2);

    await vi.waitFor(() => expect(mocks.confirmationPopup).toHaveBeenCalledTimes(1));
    expect(mocks.confirmationPopup).toHaveBeenCalledWith(expect.objectContaining({
      titleLangKey: 'Teagram.AddAccount.FailedTitle',
      descriptionLangKey: 'Teagram.AddAccount.Failed',
      button: expect.objectContaining({langKey: 'Teagram.AddAccount.Retry'})
    }));
    expect(document.getElementById('page-chats').classList.contains('main-screen-exit')).toBe(false);
  });

  it('runs the add again when the user chooses to try again', async() => {
    let attempts = 0;
    mocks.createProxiedManagersForAccount.mockImplementation(() => managersWithState(async() => {
      if(++attempts === 1) throw new Error('state unavailable');
      return {authState: {_: 'authStateSignIn'}};
    }));
    // * the user confirms the retry
    mocks.confirmationPopup.mockResolvedValueOnce(undefined);

    await addAccount(2);

    await vi.waitFor(() => expect(mocks.mountAuthFlow).toHaveBeenCalledTimes(1));
    expect(mocks.confirmationPopup).toHaveBeenCalledTimes(1);
    // * the add starts over for the same account
    expect(mocks.createProxiedManagersForAccount).toHaveBeenCalledTimes(2);
    expect(mocks.createProxiedManagersForAccount).toHaveBeenLastCalledWith(2, expect.any(Function), true);
  });
});
