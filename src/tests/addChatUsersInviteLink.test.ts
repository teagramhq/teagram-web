import {beforeEach, describe, expect, it, vi} from 'vitest';
import '@helpers/peerIdPolyfill';

const mocks = vi.hoisted(() => ({
  chat: vi.fn(),
  getChatInviteLink: vi.fn(),
  pickUser: vi.fn(),
  sendText: vi.fn(),
  toastNew: vi.fn()
}));

vi.mock('@lib/rootScope', () => ({
  default: {managers: {appMessagesManager: {sendText: mocks.sendText}}}
}));
vi.mock('@lib/accounts/bindManagersToAccount', () => ({
  bindManagersToSession: () => ({
    appChatsManager: {getChat: mocks.chat},
    appProfileManager: {getChatInviteLink: mocks.getChatInviteLink}
  })
}));
vi.mock('@components/popups/pickUser', () => ({default: mocks.pickUser}));
vi.mock('@components/popups/peer', () => ({default: vi.fn()}));
vi.mock('@components/button', () => ({default: vi.fn()}));
vi.mock('@components/chat/giveaway', () => ({DelimiterWithText: vi.fn()}));
vi.mock('@components/slider', () => ({default: class {}}));
vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));
vi.mock('@components/wrappers/peerTitle', () => ({default: async() => 'Name'}));
vi.mock('@lib/solidjs/hotReloadGuardProvider', () => ({hotReloadGuard: {}}));
vi.mock('@lib/langPack', () => ({i18n: () => document.createElement('span'), join: () => ''}));
vi.mock('@helpers/fragmentLinkURL', () => ({
  buildFragmentLinkURLOrReport: async(getLink: () => {username: string}) => `https://web.teagram.io/#~${getLink().username}`
}));

import {handleMissingInvitees} from '@components/addChatUsers';

const invitees = [{_: 'missingInvitee' as const, pFlags: {}, user_id: 20}];

async function sentLink() {
  await handleMissingInvitees(7 as ChatId, invitees as any);
  if(!mocks.pickUser.mock.calls.length) return;
  await mocks.pickUser.mock.calls[0][0].onSelect([{peerId: 20}]);
  return mocks.sendText.mock.calls[0][0].text;
}

describe('invite link offered to members who could not be added', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pickUser.mockImplementation((options: any): any => {
      options.footerButtonProps.ref(document.createElement('button'));
      return {selector: {section: {content: document.createElement('div')}}};
    });
    mocks.chat.mockResolvedValue({_: 'channel', pFlags: {}});
    mocks.getChatInviteLink.mockResolvedValue(undefined);
  });

  it('is the chat\'s invite link', async() => {
    mocks.getChatInviteLink.mockResolvedValue('https://web.teagram.io/#~invite');

    await expect(sentLink()).resolves.toBe('https://web.teagram.io/#~invite');
  });

  it('is the public link of a public chat that has no invite link', async() => {
    mocks.chat.mockResolvedValue({_: 'channel', pFlags: {}, username: 'links_test'});

    await expect(sentLink()).resolves.toBe('https://web.teagram.io/#~links_test');
  });

  it('is said to be unsent when the server does not answer for it', async() => {
    mocks.getChatInviteLink.mockRejectedValue({type: 'TIMEOUT'});

    await expect(sentLink()).resolves.toBeUndefined();
    expect(mocks.pickUser).not.toHaveBeenCalled();
    expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Teagram.InviteViaLink.Failed'});
  });

  it('is not offered when there is none', async() => {
    await expect(sentLink()).resolves.toBeUndefined();
    expect(mocks.pickUser).not.toHaveBeenCalled();
  });
});
