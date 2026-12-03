import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  resolveUsername: vi.fn(),
  op: vi.fn(),
  processPrivatePostLink: vi.fn(),
  processJoinChatLink: vi.fn(),
  processStickerSetLink: vi.fn(),
  toastNew: vi.fn(),
  restoreInvite: vi.fn()
}));

vi.mock('@lib/appImManager', () => ({default: {op: mocks.op}}));
vi.mock('@lib/rootScope', () => ({default: {managers: {appUsersManager: {resolveUsername: mocks.resolveUsername}}}}));
vi.mock('@lib/internalLinkProcessor', () => ({
  default: {
    processPrivatePostLink: mocks.processPrivatePostLink,
    processJoinChatLink: mocks.processJoinChatLink,
    processStickerSetLink: mocks.processStickerSetLink
  }
}));
vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));
vi.mock('@/pages/privateUsernameInviteFlow', () => ({handleSignedInInviteLink: vi.fn(), handleSignedInInviteLinks: vi.fn()}));
vi.mock('@/pages/privateUsernameInvite', () => ({
  isPrivateUsernameV1InviteFragment: (fragment: string) => /^#~[RZ][Q-Za-f]/.test(fragment),
  restorePrivateUsernameV1InviteSecretForRetry: mocks.restoreInvite
}));

import {encodeFragmentLink} from '@/lib/fragmentLink';
import {INTERNAL_LINK_TYPE} from '@/lib/internalLink';
import {openFragmentHash, openFragmentLink} from '@/lib/fragmentLinkOpen';

describe('open v1 fragment links', () => {
  beforeEach(() => {
    mocks.resolveUsername.mockReset().mockResolvedValue({_: 'user', id: 1});
    mocks.op.mockReset().mockResolvedValue(undefined);
    mocks.processPrivatePostLink.mockReset().mockResolvedValue(undefined);
    mocks.processJoinChatLink.mockReset().mockResolvedValue(undefined);
    mocks.processStickerSetLink.mockReset().mockResolvedValue(undefined);
    mocks.toastNew.mockReset();
    mocks.restoreInvite.mockReset().mockReturnValue(true);
  });

  it('keeps v1 invite joins on the confirmation path', async() => {
    const fragment = encodeFragmentLink({type: 4, hash: Uint8Array.from([1, 2, 3])});

    await openFragmentLink(fragment, true);

    expect(mocks.processJoinChatLink).toHaveBeenCalledWith({
      _: INTERNAL_LINK_TYPE.JOIN_CHAT,
      invite: 'AQID'
    }, true);
  });

  it('waits for profile opening and propagates target failures', async() => {
    const failure = new Error('profile open failed');
    mocks.resolveUsername.mockRejectedValue(failure);

    await expect(openFragmentLink('#~QQHDpNc', true)).rejects.toBe(failure);
    expect(mocks.resolveUsername).toHaveBeenCalledWith('alice');
    expect(mocks.op).not.toHaveBeenCalled();
  });

  it('rejects a public message ID that app navigation cannot represent exactly', async() => {
    const messageId = BigInt('9007199254740993');
    const fragment = encodeFragmentLink({type: 2, username: 'alice', messageId});

    await expect(openFragmentLink(fragment, true)).rejects.toThrow(/cannot be represented/);

    expect(mocks.op).not.toHaveBeenCalled();
  });

  it('routes private post fragments through the shared private post opener', async() => {
    const channelId = BigInt(42);
    const messageId = BigInt(43);
    const fragment = encodeFragmentLink({type: 3, channelId, messageId});

    await openFragmentLink(fragment, true);

    expect(mocks.processPrivatePostLink).toHaveBeenCalledWith({
      _: INTERNAL_LINK_TYPE.PRIVATE_POST,
      channel: channelId.toString(),
      post: messageId.toString()
    });
  });

  it('opens the discussion reply message encoded in the fragment, ignoring query data', async() => {
    const messageId = BigInt(42);
    const fragment = encodeFragmentLink({type: 2, username: 'alice', messageId});
    window.history.replaceState({}, '', `/?comment=9007199254740993#${fragment.slice(1)}`);

    await openFragmentHash(fragment, true);

    expect(mocks.resolveUsername).toHaveBeenCalledWith('alice');
    expect(mocks.op).toHaveBeenCalledWith({peer: {_: 'user', id: 1}, lastMsgId: Number(messageId)});
  });
});
