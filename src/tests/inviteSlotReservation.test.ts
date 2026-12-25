import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({reload: vi.fn()}));
vi.mock('@components/appNavigationController', () => ({default: {reload: mocks.reload}}));

const TRANSFER_ID = '5f0a2c7e-0000-4000-8000-000000000000';
const INVITE_FRAGMENT = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
const SECRET = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

function setUrl(path: string) {
  window.history.replaceState(window.history.state, '', path);
}

afterEach(() => {
  mocks.reload.mockReset();
  window.sessionStorage.clear();
  window.name = '';
  delete (window as any).opener;
  setUrl('/');
});

describe('the first slot of an invite stays reserved after the sign-in tab starts', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('a legacy invite kept for the account switch reserves the slot its same-tab reload names', async() => {
    window.sessionStorage.setItem('teagram-invite-secret', SECRET);
    const {changeAccount} = await import('@lib/accounts/changeAccount');
    const {isInviteReservedSlot} = await import('@helpers/capturePrivateUsernameInvite');

    // * the legacy add account reloads into the first slot the tab was added to
    changeAccount(1 as any, false, undefined, undefined, true);

    const reloadUrl = mocks.reload.mock.calls[0][0] as URL;
    expect(reloadUrl.searchParams.get('account')).toBe('1');
    expect(isInviteReservedSlot(reloadUrl.href, '')).toBe(true);
  });

  it('an ordinary reload into the first slot reserves nothing', async() => {
    const {changeAccount} = await import('@lib/accounts/changeAccount');
    const {isInviteReservedSlot} = await import('@helpers/capturePrivateUsernameInvite');

    changeAccount(1 as any, false, false);

    const reloadUrl = mocks.reload.mock.calls[0][0] as URL;
    expect(isInviteReservedSlot(reloadUrl.href, '')).toBe(false);
  });

  it('an accepted v1 handoff keeps the slot after the window name it came in with is cleared', async() => {
    setUrl('/k/?account=1');
    window.name = `teagram-v1-invite:${TRANSFER_ID}`;
    const opener = {postMessage: vi.fn()};
    Object.defineProperty(window, 'opener', {value: opener, configurable: true});
    const {startPrivateUsernameInviteHandoff} = await import('@helpers/privateUsernameInviteAccountHandoff');
    const {isInviteReservedSlot} = await import('@helpers/capturePrivateUsernameInvite');

    const accepted = startPrivateUsernameInviteHandoff();
    // * the handoff clears the name it came in with once it is loaded, and the slot is reserved only once the invite is accepted
    await vi.waitFor(() => expect(window.name).toBe(''));
    expect(isInviteReservedSlot(window.location.href, '')).toBe(false);

    window.dispatchEvent(new MessageEvent('message', {
      data: {type: 'invite-secret', transferId: TRANSFER_ID, fragment: INVITE_FRAGMENT},
      origin: window.location.origin,
      source: opener as any
    }));

    await expect(accepted).resolves.toBe(true);
    expect(isInviteReservedSlot(window.location.href, '')).toBe(true);
  });
});
