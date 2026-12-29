import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  getTotalAccounts: vi.fn(async() => 1),
  hasSomeonePremium: vi.fn(async() => true),
  confirmationPopup: vi.fn(async(options: {onConfirmClick?: () => void}) => {
    options.onConfirmClick?.();
  }),
  addAccount: vi.fn(async(_event: undefined, _forceSameTab: boolean, _hash?: string, _handoff?: unknown) => 'added'),
  toast: vi.fn(),
  toastNew: vi.fn(),
  prepareInviteHandoff: vi.fn((_secret: string, _source?: Window, _options?: InviteHandoffOptions) => ({
    transferTo: vi.fn(async() => true),
    cancel: vi.fn()
  }))
}));

vi.mock('@lib/accounts/accountController', () => ({default: {getTotalAccounts: mocks.getTotalAccounts}}));
vi.mock('@lib/apiManagerProxy', () => ({default: {hasSomeonePremium: mocks.hasSomeonePremium}}));
vi.mock('@components/confirmationPopup', () => ({default: mocks.confirmationPopup}));
vi.mock('@components/sidebarLeft', () => ({default: {addAccount: mocks.addAccount}}));
vi.mock('@components/toast', () => ({toast: mocks.toast, toastNew: mocks.toastNew}));
vi.mock('@helpers/privateUsernameInviteHandoff', async(importOriginal) => ({
  ...await importOriginal<typeof import('@helpers/privateUsernameInviteHandoff')>(),
  preparePrivateUsernameInviteAccountHandoff: mocks.prepareInviteHandoff
}));
vi.mock('@config/serverContext', async(importOriginal) => ({
  ...await importOriginal<typeof import('@config/serverContext')>(),
  getActiveServerHost: () => (globalThis as any).__TEAGRAM_ACTIVE_SERVER_HOST__ || 'server.teagram.io',
  getActiveServerPin: () => (globalThis as any).__TEAGRAM_ACTIVE_SERVER_PIN__,
  getRuntimeServerId: () => (globalThis as any).__TEAGRAM_ACTIVE_SERVER_ID__ || 'default'
}));

import {handleCapturedSignedInInviteLinks, handleSignedInInviteLink, handleSignedInInviteLinks} from '@/pages/privateUsernameInviteFlow';
import {
  takePrivateUsernameInviteSecretFromFragment,
  takePrivateUsernameV1InviteFragment
} from '@/pages/privateUsernameInvite';
import {decodeV1InviteSecret, takePrivateUsernameV1InviteSecretFromFragment} from '@/lib/fragmentLink';

type InviteHandoffOptions = {
  targetHost?: string,
  accountProfile?: {host: string, id: string, pin?: unknown},
  onIdentityMismatch?: () => void,
  onInviteForOtherServer?: () => void,
  onTargetUnavailable?: () => void
};

const V1_INVITE_FRAGMENT = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
const V1_INVITE_SECRET = decodeV1InviteSecret(V1_INVITE_FRAGMENT)!;

describe('v1 signup invite flow', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    takePrivateUsernameV1InviteFragment();
    takePrivateUsernameInviteSecretFromFragment();
    takePrivateUsernameV1InviteSecretFromFragment();
    mocks.confirmationPopup.mockClear();
    mocks.getTotalAccounts.mockResolvedValue(1);
    mocks.hasSomeonePremium.mockResolvedValue(true);
    mocks.confirmationPopup.mockImplementation(async(options: {onConfirmClick?: () => void}) => {
      options.onConfirmClick?.();
    });
    mocks.prepareInviteHandoff.mockClear();
    mocks.addAccount.mockClear();
    mocks.addAccount.mockResolvedValue('added');
    mocks.toast.mockReset();
    mocks.toastNew.mockReset();
  });

  it('opens a new account slot with the v1 invite handed off without putting it in the URL', async() => {
    const secret = V1_INVITE_SECRET;

    await handleSignedInInviteLink(secret, 'v1');

    expect(mocks.prepareInviteHandoff).toHaveBeenCalledWith(secret, window, expect.objectContaining({
      accountProfile: expect.objectContaining({host: 'server.teagram.io', id: 'default'}),
      // the account tab can offer "Try again", so the invite waits for it
      timeoutMs: 300_000,
      onIdentityMismatch: expect.any(Function),
      onInviteForOtherServer: expect.any(Function),
      onTargetUnavailable: expect.any(Function)
    }));
    expect(mocks.addAccount).toHaveBeenCalledWith(undefined, false, undefined, expect.any(Object));
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();
    expect(window.location.hash).toBe('');
  });

  it('hands a hosted invite to the confirmed custom server', async() => {
    const runtime = globalThis as typeof globalThis & {
      __TEAGRAM_ACTIVE_SERVER_HOST__?: string,
      __TEAGRAM_ACTIVE_SERVER_ID__?: string,
      __TEAGRAM_ACTIVE_SERVER_PIN__?: {host: string, endpoint: string, dc_id: number, key_fingerprint: string}
    };
    const previousHost = runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
    const previousId = runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
    const previousPin = runtime.__TEAGRAM_ACTIVE_SERVER_PIN__;
    const pin = {host: 'chat.example', endpoint: 'wss://chat.example/apiws', dc_id: 1, key_fingerprint: 'b'.repeat(64)};
    runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = 'chat.example';
    runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = `custom-${'a'.repeat(64)}`;
    runtime.__TEAGRAM_ACTIVE_SERVER_PIN__ = pin;

    try {
      await handleSignedInInviteLink(V1_INVITE_SECRET, 'v1', 'chat.example');

      expect(mocks.prepareInviteHandoff).toHaveBeenCalledWith(V1_INVITE_SECRET, window, expect.objectContaining({
        targetHost: 'chat.example',
        accountProfile: {host: 'chat.example', id: runtime.__TEAGRAM_ACTIVE_SERVER_ID__, pin},
        onIdentityMismatch: expect.any(Function),
        onInviteForOtherServer: expect.any(Function),
        onTargetUnavailable: expect.any(Function)
      }));
      expect(mocks.addAccount).toHaveBeenCalledWith(undefined, false, undefined, expect.any(Object));
    } finally {
      if(previousHost === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = previousHost;
      if(previousId === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = previousId;
      if(previousPin === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_PIN__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_PIN__ = previousPin;
    }
  });

  it('restores a hosted invite with its custom server after account handoff fails', async() => {
    const runtime = globalThis as typeof globalThis & {__TEAGRAM_ACTIVE_SERVER_HOST__?: string, __TEAGRAM_ACTIVE_SERVER_ID__?: string};
    const previousHost = runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
    const previousId = runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
    runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = 'chat.example';
    runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = `custom-${'a'.repeat(64)}`;
    mocks.addAccount.mockResolvedValueOnce('handoff-failed');

    try {
      await handleSignedInInviteLink(V1_INVITE_SECRET, 'v1', 'chat.example');
      expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Teagram.Invite.Retry'});

      await handleSignedInInviteLinks();

      expect(mocks.addAccount).toHaveBeenCalledTimes(2);
      expect(mocks.prepareInviteHandoff).toHaveBeenNthCalledWith(2, V1_INVITE_SECRET, window, expect.objectContaining({
        targetHost: 'chat.example',
        onIdentityMismatch: expect.any(Function),
        onInviteForOtherServer: expect.any(Function),
        onTargetUnavailable: expect.any(Function)
      }));
    } finally {
      if(previousHost === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = previousHost;
      if(previousId === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = previousId;
    }
  });

  it.each([
    ['server-identity-unavailable', 'Teagram.Registration.InviteHostMismatch'],
    ['invite-for-other-server', 'Teagram.Registration.InviteHostMismatch']
  ] as const)('shows a non-retryable message when the add-account handoff is rejected with %s', async(reason, langPackKey) => {
    const runtime = globalThis as typeof globalThis & {__TEAGRAM_ACTIVE_SERVER_HOST__?: string, __TEAGRAM_ACTIVE_SERVER_ID__?: string};
    const previousHost = runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
    const previousId = runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
    runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = 'chat.example';
    runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = `custom-${'a'.repeat(64)}`;
    mocks.prepareInviteHandoff.mockImplementationOnce((_secret, _source, options) => ({
      transferTo: vi.fn(async() => {
        if(reason === 'server-identity-unavailable') options?.onTargetUnavailable?.();
        else options?.onInviteForOtherServer?.();
        return false;
      }),
      cancel: vi.fn()
    }));
    mocks.addAccount.mockImplementationOnce(async(_event, _forceSameTab, _hash, handoff) => {
      const transferTo = (handoff as {transferTo: (url: URL) => Promise<boolean>}).transferTo;
      await transferTo(new URL('/?account=2', window.location.origin));
      return 'handoff-failed';
    });

    try {
      await handleSignedInInviteLink(V1_INVITE_SECRET, 'v1', 'chat.example');

      expect(mocks.toastNew).toHaveBeenCalledTimes(1);
      expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey, langPackArguments: ['chat.example']});
      expect(mocks.toastNew).not.toHaveBeenCalledWith({langPackKey: 'Teagram.Invite.Retry'});
    } finally {
      if(previousHost === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = previousHost;
      if(previousId === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = previousId;
    }
  });

  it('keeps the identity-change message for a pinned-server mismatch', async() => {
    const runtime = globalThis as typeof globalThis & {__TEAGRAM_ACTIVE_SERVER_HOST__?: string, __TEAGRAM_ACTIVE_SERVER_ID__?: string};
    const previousHost = runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
    const previousId = runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
    runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = 'chat.example';
    runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = `custom-${'a'.repeat(64)}`;
    mocks.prepareInviteHandoff.mockImplementationOnce((_secret, _source, options) => ({
      transferTo: vi.fn(async() => {
        options?.onIdentityMismatch?.();
        return false;
      }),
      cancel: vi.fn()
    }));
    mocks.addAccount.mockImplementationOnce(async(_event, _forceSameTab, _hash, handoff) => {
      const transferTo = (handoff as {transferTo: (url: URL) => Promise<boolean>}).transferTo;
      await transferTo(new URL('/?account=2', window.location.origin));
      return 'handoff-failed';
    });

    try {
      await handleSignedInInviteLink(V1_INVITE_SECRET, 'v1', 'chat.example');

      expect(mocks.toast).toHaveBeenCalledWith('The server identity changed. The invite was discarded for your safety.');
      expect(mocks.toastNew).not.toHaveBeenCalledWith({langPackKey: 'Teagram.Invite.Retry'});
    } finally {
      if(previousHost === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = previousHost;
      if(previousId === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = previousId;
    }
  });

  it('drops a hosted invite for another server before account lookups', async() => {
    const runtime = globalThis as typeof globalThis & {__TEAGRAM_ACTIVE_SERVER_HOST__?: string, __TEAGRAM_ACTIVE_SERVER_ID__?: string};
    const previousHost = runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
    const previousId = runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
    runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = 'chat.example';
    runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = `custom-${'a'.repeat(64)}`;
    mocks.getTotalAccounts.mockClear();
    mocks.hasSomeonePremium.mockClear();

    try {
      await handleSignedInInviteLink(V1_INVITE_SECRET, 'v1', 'other.example');

      expect(mocks.getTotalAccounts).not.toHaveBeenCalled();
      expect(mocks.hasSomeonePremium).not.toHaveBeenCalled();
      expect(mocks.prepareInviteHandoff).not.toHaveBeenCalled();
      expect(mocks.addAccount).not.toHaveBeenCalled();
    } finally {
      if(previousHost === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = previousHost;
      if(previousId === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = previousId;
    }
  });

  it('keeps a retry prompt after repeated popup blocks until the handoff succeeds', async() => {
    const secret = V1_INVITE_SECRET;
    const handoff = {transferTo: vi.fn(async() => true), cancel: vi.fn()};
    mocks.prepareInviteHandoff
    .mockReturnValueOnce(undefined)
    .mockReturnValueOnce(undefined)
    .mockReturnValueOnce(handoff);

    await handleSignedInInviteLink(secret, 'v1');

    expect(mocks.confirmationPopup).toHaveBeenCalledTimes(3);
    expect(mocks.confirmationPopup).toHaveBeenNthCalledWith(2, expect.objectContaining({
      descriptionLangKey: 'Teagram.Invite.PopupBlocked',
      onConfirmClick: expect.any(Function)
    }));
    expect(mocks.confirmationPopup).toHaveBeenNthCalledWith(3, expect.objectContaining({
      descriptionLangKey: 'Teagram.Invite.PopupBlocked',
      onConfirmClick: expect.any(Function)
    }));
    expect(mocks.prepareInviteHandoff).toHaveBeenNthCalledWith(3, secret, window, expect.objectContaining({
      onIdentityMismatch: expect.any(Function),
      onInviteForOtherServer: expect.any(Function),
      onTargetUnavailable: expect.any(Function)
    }));
    expect(mocks.addAccount).toHaveBeenCalledWith(undefined, false, undefined, handoff);
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();
    expect(takePrivateUsernameV1InviteSecretFromFragment()).toBeUndefined();
  });

  it('keeps the legacy invite account switch handoff intact', async() => {
    const secret = 'a'.repeat(64);

    await handleSignedInInviteLink(secret);

    expect(mocks.prepareInviteHandoff).not.toHaveBeenCalled();
    expect(mocks.addAccount).toHaveBeenCalledWith(undefined, true, undefined, undefined);
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBe(secret);
  });

  it('handles a v1 invite captured before the signed-in startup loader runs', async() => {
    const fragment = V1_INVITE_FRAGMENT;
    const secret = V1_INVITE_SECRET;

    await handleCapturedSignedInInviteLinks(fragment);

    expect(mocks.prepareInviteHandoff).toHaveBeenCalledWith(secret, window, expect.objectContaining({
      onIdentityMismatch: expect.any(Function),
      onInviteForOtherServer: expect.any(Function),
      onTargetUnavailable: expect.any(Function)
    }));
    expect(mocks.addAccount).toHaveBeenCalledWith(undefined, false, undefined, expect.any(Object));
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();
  });

  it('cancels the new-tab handoff if account creation throws', async() => {
    const cancel = vi.fn();
    mocks.prepareInviteHandoff.mockReturnValue({transferTo: vi.fn(async() => true), cancel});
    mocks.addAccount.mockRejectedValueOnce(new Error('account creation failed'));
    const secret = V1_INVITE_SECRET;

    await expect(handleSignedInInviteLink(secret, 'v1')).rejects.toThrow('account creation failed');

    expect(cancel).toHaveBeenCalledOnce();
  });

  it('logs invite handoff failures before showing the retry toast', async() => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new Error('invite handoff failed');
    mocks.addAccount.mockRejectedValueOnce(error);

    await handleCapturedSignedInInviteLinks('#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f');

    expect(consoleError).toHaveBeenCalledWith('handling signed-in invite link failed', error);
    expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Teagram.Invite.Retry'});
  });
});
