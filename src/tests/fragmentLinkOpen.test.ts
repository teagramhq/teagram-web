import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  openUsername: vi.fn(),
  processPrivatePostLink: vi.fn(),
  processJoinChatLink: vi.fn(),
  processStickerSetLink: vi.fn(),
  toastNew: vi.fn(),
  restoreInvite: vi.fn()
}));

vi.mock('@lib/appImManager', () => ({default: {openUsername: mocks.openUsername}}));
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
    mocks.openUsername.mockReset().mockResolvedValue(undefined);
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
    const rejected = Promise.reject(failure);
    rejected.catch(() => {});
    mocks.openUsername.mockReturnValue(rejected);

    await expect(openFragmentLink('#~QQHDpNc', true)).rejects.toBe(failure);
    expect(mocks.openUsername).toHaveBeenCalledWith({userName: 'alice', propagateErrors: true});
  });

  it('preserves a 63-bit public message ID when opening its target', async() => {
    const messageId = BigInt('9007199254740993');
    const fragment = encodeFragmentLink({type: 2, username: 'alice', messageId});

    await openFragmentLink(fragment, true);

    expect(mocks.openUsername).toHaveBeenCalledWith({
      userName: 'alice',
      lastMsgId: messageId,
      propagateErrors: true
    });
  });

  it('preserves a 63-bit private post ID when opening its target', async() => {
    const channelId = BigInt('9007199254740995');
    const messageId = BigInt('9007199254740997');
    const fragment = encodeFragmentLink({type: 3, channelId, messageId});

    await openFragmentLink(fragment, true);

    expect(mocks.processPrivatePostLink).toHaveBeenCalledWith({
      _: INTERNAL_LINK_TYPE.PRIVATE_POST,
      channel: channelId.toString(),
      post: messageId.toString()
    });
  });

  it('uses a discussion comment query with the decoded message link', async() => {
    const messageId = BigInt(42);
    const commentId = BigInt('9007199254740993');
    const fragment = encodeFragmentLink({type: 2, username: 'alice', messageId});
    window.history.replaceState({}, '', `/?comment=${commentId}#${fragment.slice(1)}`);

    await openFragmentHash(fragment, true);

    expect(mocks.openUsername).toHaveBeenCalledWith({
      userName: 'alice',
      lastMsgId: Number(messageId),
      commentId,
      propagateErrors: true
    });
  });
});
