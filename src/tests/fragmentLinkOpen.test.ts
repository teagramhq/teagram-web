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
vi.mock('@/pages/privateUsernameInviteV1', () => ({restorePrivateUsernameV1InviteSecretForRetry: mocks.restoreInvite}));

import {encodeFragmentLink} from '@/lib/fragmentLink';
import {INTERNAL_LINK_TYPE} from '@/lib/internalLink';
import {openFragmentLink} from '@/lib/fragmentLinkOpen';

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
});
