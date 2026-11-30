import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  getTotalAccounts: vi.fn(async() => 1),
  hasSomeonePremium: vi.fn(async() => true),
  confirmationPopup: vi.fn(async(options: {onConfirmClick?: () => void}) => {
    options.onConfirmClick?.();
  }),
  addAccount: vi.fn(async(_event: undefined, _forceSameTab: boolean, _hash?: string, _handoff?: unknown) => 'added'),
  toastNew: vi.fn(),
  prepareInviteHandoff: vi.fn(() => ({transferTo: vi.fn(async() => true), cancel: vi.fn()}))
}));

vi.mock('@lib/accounts/accountController', () => ({default: {getTotalAccounts: mocks.getTotalAccounts}}));
vi.mock('@lib/apiManagerProxy', () => ({default: {hasSomeonePremium: mocks.hasSomeonePremium}}));
vi.mock('@components/confirmationPopup', () => ({default: mocks.confirmationPopup}));
vi.mock('@components/sidebarLeft', () => ({default: {addAccount: mocks.addAccount}}));
vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));
vi.mock('@helpers/privateUsernameInviteHandoff', async(importOriginal) => ({
  ...await importOriginal<typeof import('@helpers/privateUsernameInviteHandoff')>(),
  preparePrivateUsernameInviteAccountHandoff: mocks.prepareInviteHandoff
}));
vi.mock('@config/serverContext', async(importOriginal) => ({
  ...await importOriginal<typeof import('@config/serverContext')>(),
  getActiveServerHost: () => 'server.teagram.io',
  getRuntimeServerId: () => 'default'
}));

import {handleCapturedSignedInInviteLinks, handleSignedInInviteLink} from '@/pages/privateUsernameInviteFlow';
import {
  takePrivateUsernameInviteSecretFromFragment,
  takePrivateUsernameV1InviteFragment
} from '@/pages/privateUsernameInvite';
import {takePrivateUsernameV1InviteSecretFromFragment} from '@/lib/fragmentLink';

describe('v1 signup invite flow', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    takePrivateUsernameV1InviteFragment();
    takePrivateUsernameInviteSecretFromFragment();
    takePrivateUsernameV1InviteSecretFromFragment();
    mocks.getTotalAccounts.mockResolvedValue(1);
    mocks.hasSomeonePremium.mockResolvedValue(true);
    mocks.confirmationPopup.mockImplementation(async(options: {onConfirmClick?: () => void}) => {
      options.onConfirmClick?.();
    });
    mocks.prepareInviteHandoff.mockClear();
    mocks.addAccount.mockClear();
    mocks.addAccount.mockResolvedValue('added');
    mocks.toastNew.mockReset();
  });

  it('opens a new account slot with the v1 invite handed off without putting it in the URL', async() => {
    const secret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

    await handleSignedInInviteLink(secret, 'v1');

    expect(mocks.prepareInviteHandoff).toHaveBeenCalledWith(secret);
    expect(mocks.addAccount).toHaveBeenCalledWith(undefined, false, undefined, expect.any(Object));
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();
    expect(window.location.hash).toBe('');
  });

  it('keeps the legacy invite account switch handoff intact', async() => {
    const secret = 'a'.repeat(64);

    await handleSignedInInviteLink(secret);

    expect(mocks.prepareInviteHandoff).not.toHaveBeenCalled();
    expect(mocks.addAccount).toHaveBeenCalledWith(undefined, true, undefined, undefined);
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBe(secret);
  });

  it('handles a v1 invite captured before the signed-in startup loader runs', async() => {
    const fragment = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
    const secret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

    await handleCapturedSignedInInviteLinks(fragment);

    expect(mocks.prepareInviteHandoff).toHaveBeenCalledWith(secret);
    expect(mocks.addAccount).toHaveBeenCalledWith(undefined, false, undefined, expect.any(Object));
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();
  });

  it('cancels the new-tab handoff if account creation throws', async() => {
    const cancel = vi.fn();
    mocks.prepareInviteHandoff.mockReturnValue({transferTo: vi.fn(async() => true), cancel});
    mocks.addAccount.mockRejectedValueOnce(new Error('account creation failed'));
    const secret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

    await expect(handleSignedInInviteLink(secret, 'v1')).rejects.toThrow('account creation failed');

    expect(cancel).toHaveBeenCalledOnce();
  });
});
