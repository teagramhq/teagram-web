import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  createProxiedManagersForAccount: vi.fn(),
  mountAuthFlow: vi.fn(() => ({back: vi.fn(), leave: vi.fn(async(): Promise<void> => {}), dispose: vi.fn()})),
  switchAccount: vi.fn(),
  showRetryPrompt: vi.fn()
}));

vi.mock('@lib/getProxiedManagers', () => ({createProxiedManagersForAccount: mocks.createProxiedManagersForAccount}));
vi.mock('@/pages/mountAuthFlow', () => ({mountAuthFlow: mocks.mountAuthFlow}));
vi.mock('@lib/accounts/getCurrentAccount', () => ({getAccountSwitchingTo: (): undefined => undefined}));
vi.mock('@lib/solidjs/hotReloadGuardProvider', () => ({hotReloadGuard: {switchAccount: mocks.switchAccount}}));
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
vi.mock('@config/modes', () => ({default: {a11y: false}, onKeptFlagsApplied: () => {}}));
vi.mock('@config/state', () => ({STATE_INIT: {authState: {_: 'authStateSignIn'}}}));
vi.mock('@lib/rootScope', () => ({default: {addEventListener: vi.fn(), removeEventListener: vi.fn()}}));

import addAccount, {closeAddAccount} from '@lib/accounts/addAccount';

function managersWithState(getState: () => Promise<unknown>) {
  return {appStateManager: {getState, pushToState: vi.fn(async() => {})}};
}

describe('adding an account when its sign-in screens fail to open', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="page-chats"></div><div id="skip-to-content"></div>';
    mocks.createProxiedManagersForAccount.mockReset();
    mocks.mountAuthFlow.mockClear();
    mocks.switchAccount.mockReset();
    mocks.showRetryPrompt.mockClear();
  });

  it('hands the failure to the caller, which says the account was not added and offers to try again', async() => {
    mocks.createProxiedManagersForAccount.mockReturnValue(managersWithState(async() => {
      throw new Error('state unavailable');
    }));

    await expect(addAccount(2)).rejects.toThrow('state unavailable');

    expect(mocks.showRetryPrompt).not.toHaveBeenCalled();
    expect(document.getElementById('page-chats').classList.contains('main-screen-exit')).toBe(false);
  });

  it('treats a sign-in load failure after the overlay was closed as cancellation', async() => {
    let rejectState!: (error: Error) => void;
    const error = Object.assign(new Error('request dropped after overlay closed'), {type: 'MIDDLEWARE'});
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.createProxiedManagersForAccount.mockReturnValue(managersWithState(() => new Promise((_resolve, reject) => {
      rejectState = reject;
    })));

    const adding = addAccount(2, mocks.showRetryPrompt);
    closeAddAccount();
    rejectState(error);

    await expect(adding).resolves.toBeUndefined();
    expect(mocks.mountAuthFlow).not.toHaveBeenCalled();
    expect(mocks.showRetryPrompt).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('rethrows a real sign-in load failure after closing and lets the caller show its retry prompt', async() => {
    let rejectState!: (error: Error) => void;
    const error = new Error('state unavailable');
    mocks.createProxiedManagersForAccount.mockReturnValue(managersWithState(() => new Promise((_resolve, reject) => {
      rejectState = reject;
    })));

    const adding = addAccount(2).catch((loadError) => {
      mocks.showRetryPrompt();
      throw loadError;
    });
    closeAddAccount();
    await vi.waitFor(() => expect(rejectState).toEqual(expect.any(Function)));
    rejectState(error);

    await expect(adding).rejects.toBe(error);
    expect(mocks.showRetryPrompt).toHaveBeenCalledOnce();
  });

  it('closes the overlay and opens the retry prompt when a lazy card import fails after mount', async() => {
    mocks.createProxiedManagersForAccount.mockReturnValue(managersWithState(async() => ({authState: {_: 'authStateSignIn'}})));
    let options: any;
    mocks.mountAuthFlow.mockImplementation(((_state: unknown, flowOptions: any) => {
      options = flowOptions;
      return {back: vi.fn(), leave: vi.fn(async() => {}), dispose: vi.fn()};
    }) as any);

    await addAccount(2, mocks.showRetryPrompt);
    expect(options.onCardLoadError).toEqual(expect.any(Function));
    expect(document.getElementById('page-chats').classList.contains('main-screen-exit')).toBe(true);

    options.onCardLoadError(new Error('private sign-in card chunk failed'));
    await vi.waitFor(() => expect(mocks.showRetryPrompt).toHaveBeenCalledOnce());

    expect(document.getElementById('page-chats').classList.contains('main-screen-exit')).toBe(false);
  });

  it('shows the fresh-slot retry after the add-account screen closes', async() => {
    const leave = vi.fn(async() => {});
    const showRetryPopup = vi.fn(() => {
      expect(leave).toHaveBeenCalledOnce();
      expect(document.getElementById('page-chats').classList.contains('main-screen-exit')).toBe(false);
    });
    mocks.createProxiedManagersForAccount.mockReturnValue(managersWithState(async() => ({authState: {_: 'authStateSignIn'}})));
    mocks.mountAuthFlow.mockReturnValue({back: vi.fn(), leave, dispose: vi.fn()} as any);
    mocks.switchAccount.mockImplementation(async(_accountNumber: number, options: any) => {
      options.deferRetryPopup?.(showRetryPopup);
      return false;
    });

    await addAccount(2);
    const authFlowOptions = (mocks.mountAuthFlow.mock.calls[0] as unknown as [unknown, any])[1];
    await authFlowOptions.toIm();

    expect(mocks.switchAccount).toHaveBeenCalledWith(2, expect.objectContaining({underCover: true}));
    expect(showRetryPopup).toHaveBeenCalledOnce();
  });
});
