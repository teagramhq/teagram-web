import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  resolveUsername: vi.fn(),
  op: vi.fn(),
  processPrivatePostLink: vi.fn(),
  processJoinChatLink: vi.fn(),
  processStickerSetLink: vi.fn(),
  toastNew: vi.fn(),
  restoreInvite: vi.fn(),
  takeInviteFragment: vi.fn(),
  handleSignedInInviteLink: vi.fn(),
  routeCrossServerFragment: vi.fn(),
  clearCrossServerProfileFragment: vi.fn()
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
vi.mock('@/pages/privateUsernameInviteFlow', () => ({
  handleSignedInInviteLink: mocks.handleSignedInInviteLink,
  handleSignedInInviteLinks: vi.fn()
}));
vi.mock('@/pages/privateUsernameInvite', () => ({
  isPrivateUsernameV1InviteFragment: (fragment: string) => /^#~[RZ][Q-Za-f]/.test(fragment),
  restorePrivateUsernameV1InviteSecretForRetry: mocks.restoreInvite,
  takePrivateUsernameV1InviteFragment: mocks.takeInviteFragment
}));

import {encodeFragmentLink} from '@/lib/fragmentLink';
import {INTERNAL_LINK_TYPE} from '@/lib/internalLink';
import {openFragmentHash, openFragmentLink, routeFragmentHash} from '@/lib/fragmentLinkOpen';

describe('open v1 fragment links', () => {
  beforeEach(() => {
    mocks.resolveUsername.mockReset().mockResolvedValue({_: 'user', id: 1});
    mocks.op.mockReset().mockResolvedValue(undefined);
    mocks.processPrivatePostLink.mockReset().mockResolvedValue(undefined);
    mocks.processJoinChatLink.mockReset().mockResolvedValue(undefined);
    mocks.processStickerSetLink.mockReset().mockResolvedValue(undefined);
    mocks.routeCrossServerFragment.mockReset().mockResolvedValue(false);
    mocks.clearCrossServerProfileFragment.mockReset();
    Object.assign(globalThis, {
      __TEAGRAM_ROUTE_CROSS_SERVER_FRAGMENT__: mocks.routeCrossServerFragment,
      __TEAGRAM_CLEAR_CROSS_SERVER_PROFILE_FRAGMENT__: mocks.clearCrossServerProfileFragment
    });
    mocks.toastNew.mockReset();
    mocks.restoreInvite.mockReset().mockReturnValue(true);
    mocks.takeInviteFragment.mockReset();
    mocks.handleSignedInInviteLink.mockReset().mockResolvedValue(undefined);
  });

  it('reports a rejected hosted-fragment route through the load failure handler', async() => {
    const fragment = encodeFragmentLink({type: 1, host: 'chat.example', username: 'alice'});
    const failure = new Error('cross-server fragment chunk failed to load');
    const rejectedRoute = Promise.reject(failure);
    void rejectedRoute.catch(() => {});
    const reportFailure = vi.fn();
    mocks.routeCrossServerFragment.mockReturnValueOnce(rejectedRoute);

    routeFragmentHash({latestFragmentRouteId: 1, fragmentLinksStartupReady: true}, fragment, 1, true, false, reportFailure);

    await vi.waitFor(() => expect(reportFailure).toHaveBeenCalledWith(failure));
  });

  it('routes a hosted v1 invite through host consent instead of the current server', () => {
    const fragment = encodeFragmentLink({type: 5, host: 'chat.example', secret: new Uint8Array(32)});
    const host = {latestFragmentRouteId: 1, fragmentLinksStartupReady: true};

    routeFragmentHash(host, fragment, 1, true, true, vi.fn());

    expect(mocks.routeCrossServerFragment).toHaveBeenCalledWith(fragment);
    expect(mocks.handleSignedInInviteLink).not.toHaveBeenCalled();
  });

  it('uses a non-secret route id to reject an outdated v1 invite route', () => {
    const fragment = encodeFragmentLink({type: 5, secret: Uint8Array.from({length: 32}, (_, index) => index)});
    const host = {latestFragmentRouteId: 2, fragmentLinksStartupReady: true};

    routeFragmentHash(host, fragment, 1, true, true, vi.fn());

    expect(host.latestFragmentRouteId).toBe(2);
    expect(JSON.stringify(host)).not.toContain(fragment);
  });

  it('releases the invite route identifier after handing off the captured invite', async() => {
    const fragment = encodeFragmentLink({type: 5, secret: Uint8Array.from({length: 32}, (_, index) => index)});
    const host = {latestFragmentRouteId: 1, fragmentLinksStartupReady: true};

    await routeFragmentHash(host, fragment, 1, true, true, vi.fn());

    expect(mocks.handleSignedInInviteLink).toHaveBeenCalledOnce();
    expect(host.latestFragmentRouteId).toBeUndefined();
    expect(JSON.stringify(host)).not.toContain(fragment);
  });

  it('clears the linked profile pending fragment after opening it', async() => {
    const fragment = encodeFragmentLink({type: 1, username: 'alice'});
    window.history.replaceState({}, '', `/${fragment}`);

    await openFragmentHash(fragment, true);

    expect(mocks.clearCrossServerProfileFragment).toHaveBeenCalledWith(fragment);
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
