import {afterEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({reload: vi.fn()}));
vi.mock('@components/appNavigationController', () => ({default: {reload: mocks.reload}}));

import {changeAccount, changeAccountWithPrivateInviteHandoff} from '@lib/accounts/changeAccount';
import {isInviteReservedSlot} from '@helpers/capturePrivateUsernameInvite';
import {
  storePrivateUsernameInviteSecretForAccountSwitch,
  takePrivateUsernameInviteSecretFromFragment
} from '@/pages/privateUsernameInvite';

describe('account switching', () => {
  afterEach(() => {
    mocks.reload.mockReset();
  });

  it('switches accounts with the invite held in the one-time sign-up handoff, not the URL', () => {
    window.sessionStorage.clear();
    window.history.replaceState(window.history.state, '', '/?keep=1#old');
    const secret = 'a'.repeat(64);
    expect(storePrivateUsernameInviteSecretForAccountSwitch(secret)).toBe(true);

    changeAccount(2 as any, false, false);

    const nextUrl = mocks.reload.mock.calls[0][0] as URL;
    expect(nextUrl.searchParams.get('keep')).toBe('1');
    expect(nextUrl.searchParams.get('account')).toBe('2');
    expect(nextUrl.hash).toBe('');
    expect(takePrivateUsernameInviteSecretFromFragment()).toBe(secret);
    expect(takePrivateUsernameInviteSecretFromFragment()).toBeUndefined();
  });

  it('hands a v1 invite to the same-origin account URL without reloading the current tab', async() => {
    window.history.replaceState(window.history.state, '', '/?keep=1#secret-must-not-return');
    const transferTo = vi.fn(async(_url: URL) => true);
    const handoff = {transferTo, cancel: vi.fn()};

    await expect(changeAccountWithPrivateInviteHandoff(2 as any, handoff)).resolves.toBe(true);

    const targetUrl = transferTo.mock.calls[0]?.[0];
    if(!targetUrl) throw new Error('The account URL was not handed off');
    expect(targetUrl.origin).toBe(window.location.origin);
    expect(targetUrl.searchParams.get('keep')).toBe('1');
    expect(targetUrl.searchParams.get('account')).toBe('2');
    expect(targetUrl.hash).toBe('');
    expect(targetUrl.href).not.toContain('secret-must-not-return');
    expect(mocks.reload).not.toHaveBeenCalled();
  });

  it('hands an invite to the first slot with the slot named in the URL, where the bootstrap takes the handoff from', async() => {
    window.history.replaceState(window.history.state, '', '/?keep=1#secret-must-not-return');
    const transferTo = vi.fn(async(_url: URL) => true);
    const handoff = {transferTo, cancel: vi.fn()};

    await expect(changeAccountWithPrivateInviteHandoff(1 as any, handoff)).resolves.toBe(true);

    const targetUrl = transferTo.mock.calls[0]?.[0];
    if(!targetUrl) throw new Error('The account URL was not handed off');
    expect(targetUrl.searchParams.get('account')).toBe('1');
    expect(targetUrl.searchParams.get('keep')).toBe('1');
    expect(targetUrl.hash).toBe('');
    expect(isInviteReservedSlot(targetUrl.href, 'teagram-v1-invite:handoff')).toBe(true);
    expect(isInviteReservedSlot(targetUrl.href, 'some-other-window')).toBe(false);
  });

  it('does not reserve the first slot for an ordinary switch to it', () => {
    changeAccount(1 as any, false, false);

    const nextUrl = mocks.reload.mock.calls[0][0] as URL;
    expect(nextUrl.searchParams.has('account')).toBe(false);
    expect(isInviteReservedSlot(nextUrl.href, 'teagram-v1-invite:handoff')).toBe(false);
  });
});
