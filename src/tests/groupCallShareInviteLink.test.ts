/*
 * "Share invite link" minted the SPEAKER link (`can_self_unmute`) for every
 * participant and, when the export failed, handed out the host chat's invite
 * link instead. tdesktop (calls_group_settings.cpp) only asks for a speaker
 * link on behalf of someone who can manage the call, never for an RTMP stream,
 * and shares the listener link otherwise.
 */
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  exportGroupCallInvite: vi.fn(),
  getChatInviteLink: vi.fn(),
  shareUrlToPeers: vi.fn(),
  showCallLinkPopup: vi.fn(),
  toastNew: vi.fn(),
  switchAccount: vi.fn(async(accountNumber: 1 | 2 | 3 | 4) => !!accountNumber)
}));

vi.mock('@components/popups/shareUrl', () => ({default: mocks.shareUrlToPeers}));
vi.mock('@components/call/callLinkPopup', () => ({default: mocks.showCallLinkPopup}));
vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));
vi.mock('@lib/rootScope', () => ({default: {}}));

import shareGroupCallInviteLink from '@components/call/shareInviteLink';
import type GroupCallInstance from '@lib/calls/groupCallInstance';
import {getCurrentAccount, setAccountSwitchingTo, setCurrentAccount} from '@lib/accounts/getCurrentAccount';
import {registerHotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

// the code under test reads the switch from the registry
registerHotReloadGuard({switchAccount: mocks.switchAccount});

// * the call's own account's: the link is exported there and shared to its chats
const managers = {
  appGroupCallsManager: {exportGroupCallInvite: mocks.exportGroupCallInvite},
  appProfileManager: {getChatInviteLink: mocks.getChatInviteLink}
};
const initialAccount = getCurrentAccount();

function makeInstance(rtmp = false, accountNumber = getCurrentAccount()) {
  return {
    id: 'call-1',
    chatId: 5,
    accountNumber,
    managers,
    groupCall: {_: 'groupCall', id: 'call-1', pFlags: rtmp ? {rtmp_stream: true} : {}}
  } as unknown as GroupCallInstance;
}

/** A conference — the link belongs to the call itself, not to a chat behind it. */
function makeConference(creator?: boolean) {
  return {
    id: 'call-1',
    e2e: {},
    accountNumber: getCurrentAccount(),
    managers,
    groupCall: {_: 'groupCall', id: 'call-1', pFlags: {conference: true, creator: creator || undefined}}
  } as unknown as GroupCallInstance;
}

describe('shareGroupCallInviteLink', () => {
  beforeEach(() => {
    setCurrentAccount(initialAccount);
    vi.clearAllMocks();
    mocks.exportGroupCallInvite.mockResolvedValue('https://t.me/+listener');
    mocks.getChatInviteLink.mockResolvedValue('https://t.me/+chat');
  });

  afterEach(() => {
    setCurrentAccount(initialAccount);
    setAccountSwitchingTo(undefined);
  });

  it('shares the listener link for a participant who cannot manage the call', async() => {
    await shareGroupCallInviteLink(makeInstance(), {canManage: false});

    expect(mocks.exportGroupCallInvite).toHaveBeenCalledWith('call-1', false);
    expect(mocks.shareUrlToPeers).toHaveBeenCalledWith(expect.objectContaining({url: 'https://t.me/+listener'}));
  });

  it('asks for the speaker link only on behalf of someone who can manage the call', async() => {
    await shareGroupCallInviteLink(makeInstance(), {canManage: true});

    expect(mocks.exportGroupCallInvite).toHaveBeenCalledWith('call-1', true);
  });

  it('never mints a speaker link for an RTMP stream', async() => {
    await shareGroupCallInviteLink(makeInstance(true), {canManage: true});

    expect(mocks.exportGroupCallInvite).toHaveBeenCalledWith('call-1', false);
  });

  it('reports a failed export instead of handing out the chat invite link', async() => {
    mocks.exportGroupCallInvite.mockRejectedValue(new Error('EXPORT_FAILED'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await shareGroupCallInviteLink(makeInstance(), {canManage: false});

    expect(mocks.getChatInviteLink).not.toHaveBeenCalled();
    expect(mocks.shareUrlToPeers).not.toHaveBeenCalled();
    expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
  });

  it('hands a conference link to the Call Link box instead of the sharing picker', async() => {
    await shareGroupCallInviteLink(makeConference(true), {canManage: false});

    expect(mocks.shareUrlToPeers).not.toHaveBeenCalled();
    expect(mocks.showCallLinkPopup).toHaveBeenCalledWith({
      link: 'https://t.me/+listener',
      callId: 'call-1',
      canManage: true
    });
  });

  it('only lets the creator of a conference revoke its link', async() => {
    await shareGroupCallInviteLink(makeConference(), {canManage: false});

    expect(mocks.showCallLinkPopup).toHaveBeenCalledWith(expect.objectContaining({canManage: false}));
  });

  it('shares a call of another account to that account\'s chats: the tab switches back to it first', async() => {
    const otherAccount = getCurrentAccount() === 1 ? 2 : 1;
    const order: string[] = [];
    mocks.shareUrlToPeers.mockImplementationOnce(() => void order.push('share'));

    // * the settings popup that started it closes with the switch: the share goes on
    let alive = true;
    mocks.switchAccount.mockImplementationOnce(async() => {
      order.push('switch');
      setCurrentAccount(otherAccount);
      alive = false;
      return true;
    });
    await shareGroupCallInviteLink(makeInstance(false, otherAccount), {canManage: false, isAlive: () => alive});

    expect(mocks.switchAccount).toHaveBeenCalledWith(otherAccount);
    expect(order).toEqual(['switch', 'share']);
  });

  it('does not open the sharing picker if the active account changes while the export waits', async() => {
    const callAccount = getCurrentAccount() === 1 ? 2 : 1;
    let resolveExport!: (link: string) => void;
    mocks.exportGroupCallInvite.mockReturnValueOnce(new Promise<string>((resolve) => {
      resolveExport = resolve;
    }));
    mocks.switchAccount.mockImplementationOnce(async(accountNumber) => {
      setCurrentAccount(accountNumber);
      return true;
    });

    const sharing = shareGroupCallInviteLink(makeInstance(false, callAccount), {canManage: false});
    await vi.waitFor(() => expect(mocks.exportGroupCallInvite).toHaveBeenCalledOnce());

    setCurrentAccount(callAccount === 1 ? 2 : 1);
    resolveExport('https://t.me/+listener');
    await sharing;

    expect(mocks.shareUrlToPeers).not.toHaveBeenCalled();
    expect(mocks.showCallLinkPopup).not.toHaveBeenCalled();
  });

  it('does not switch for a call of the account the tab shows', async() => {
    await shareGroupCallInviteLink(makeInstance(), {canManage: false});

    expect(mocks.switchAccount).not.toHaveBeenCalled();
    expect(mocks.shareUrlToPeers).toHaveBeenCalledTimes(1);
  });

  it('does not export or open the invite picker when switching to the call account does not activate it', async() => {
    const otherAccount = getCurrentAccount() === 1 ? 2 : 1;

    await shareGroupCallInviteLink(makeInstance(false, otherAccount), {canManage: false});

    expect(mocks.switchAccount).toHaveBeenCalledWith(otherAccount);
    expect(mocks.exportGroupCallInvite).not.toHaveBeenCalled();
    expect(mocks.shareUrlToPeers).not.toHaveBeenCalled();
    expect(mocks.showCallLinkPopup).not.toHaveBeenCalled();
  });

  it('does not run call actions when switching schedules recovery reload', async() => {
    const otherAccount = getCurrentAccount() === 1 ? 2 : 1;
    mocks.switchAccount.mockImplementationOnce(async(accountNumber) => {
      setCurrentAccount(accountNumber);
      return false;
    });

    await shareGroupCallInviteLink(makeInstance(false, otherAccount), {canManage: false});

    expect(mocks.exportGroupCallInvite).not.toHaveBeenCalled();
    expect(mocks.shareUrlToPeers).not.toHaveBeenCalled();
    expect(mocks.showCallLinkPopup).not.toHaveBeenCalled();
  });

  it('does not open the invite picker when switching to the call account rejects', async() => {
    const otherAccount = getCurrentAccount() === 1 ? 2 : 1;
    mocks.switchAccount.mockRejectedValueOnce(new Error('account switch failed'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await shareGroupCallInviteLink(makeInstance(false, otherAccount), {canManage: false});

    expect(mocks.exportGroupCallInvite).not.toHaveBeenCalled();
    expect(mocks.shareUrlToPeers).not.toHaveBeenCalled();
    expect(mocks.showCallLinkPopup).not.toHaveBeenCalled();
  });

  it('waits for a pending switch result when the call account is already selected', async() => {
    const callAccount = getCurrentAccount() === 1 ? 2 : 1;
    setCurrentAccount(callAccount);
    setAccountSwitchingTo(callAccount);
    let finishSwitch!: (switched: boolean) => void;
    mocks.switchAccount.mockReturnValueOnce(new Promise<boolean>((resolve) => {
      finishSwitch = resolve;
    }));

    const sharing = shareGroupCallInviteLink(makeInstance(false, callAccount), {canManage: false});

    expect(mocks.switchAccount).toHaveBeenCalledWith(callAccount);
    expect(mocks.exportGroupCallInvite).not.toHaveBeenCalled();
    finishSwitch(false);
    await sharing;

    expect(mocks.exportGroupCallInvite).not.toHaveBeenCalled();
    expect(mocks.shareUrlToPeers).not.toHaveBeenCalled();
    expect(mocks.showCallLinkPopup).not.toHaveBeenCalled();
  });

  it('stays silent when the sharing surface is gone by the time the export fails', async() => {
    let rejectExport!: (error: Error) => void;
    mocks.exportGroupCallInvite.mockReturnValueOnce(new Promise<string>((_resolve, reject) => {
      rejectExport = reject;
    }));
    let isAlive = true;

    const sharing = shareGroupCallInviteLink(makeInstance(), {canManage: false, isAlive: () => isAlive});
    await vi.waitFor(() => expect(mocks.exportGroupCallInvite).toHaveBeenCalledOnce());
    isAlive = false;
    rejectExport(new Error('EXPORT_FAILED'));
    await sharing;

    expect(mocks.toastNew).not.toHaveBeenCalled();
    expect(mocks.shareUrlToPeers).not.toHaveBeenCalled();
    expect(mocks.showCallLinkPopup).not.toHaveBeenCalled();
  });
});
