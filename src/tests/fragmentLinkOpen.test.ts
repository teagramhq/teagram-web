import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  resolveUsername: vi.fn(),
  op: vi.fn(),
  openPrivatePostLink: vi.fn(),
  processJoinChatLink: vi.fn(),
  processStickerSetLink: vi.fn(),
  toastNew: vi.fn(),
  myId: 1,
  restoreInvite: vi.fn(),
  restoreInviteFragment: vi.fn(),
  takeInviteFragment: vi.fn(),
  handleSignedInInviteLink: vi.fn(),
  routeCrossServerFragment: vi.fn(),
  clearCrossServerProfileFragment: vi.fn()
}));

vi.mock('@lib/appImManager', () => ({default: {op: mocks.op}}));
vi.mock('@lib/openPrivatePostLink', () => ({
  CANCELLED: new Error('cancelled'),
  cancelPrivatePostLink: vi.fn(),
  openPrivatePostLinkOrThrow: mocks.openPrivatePostLink,
  retireFragment: (fragment: string) => {
    history.replaceState(history.state, '', `${location.pathname}${location.search}`);
    mocks.clearCrossServerProfileFragment(fragment);
  }
}));
vi.mock('@lib/rootScope', () => ({default: {get myId() { return mocks.myId; }, managers: {appUsersManager: {resolveUsername: mocks.resolveUsername}}}}));
vi.mock('@lib/internalLinkProcessor', () => ({
  default: {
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
  restorePrivateUsernameV1InviteFragment: mocks.restoreInviteFragment,
  restorePrivateUsernameV1InviteSecretForRetry: mocks.restoreInvite,
  takePrivateUsernameV1InviteFragment: mocks.takeInviteFragment
}));

import {INTERNAL_LINK_TYPE} from '@/lib/internalLink';
import {openFragmentHash, openFragmentLink, resumePendingFragment, routeFragmentHash} from '@/lib/fragmentLinkOpen';
import type {FragmentRouteHost} from '@/lib/fragmentLinkOpen';
import {encodeFragmentLink} from '@/tests/helpers/fragmentLink';

const createStartupState = (): FragmentRouteHost => ({phase: 'starting', sequence: 0});

describe('open v1 fragment links', () => {
  beforeEach(() => {
    mocks.resolveUsername.mockReset().mockResolvedValue({_: 'user', id: 1});
    mocks.op.mockReset().mockResolvedValue(undefined);
    mocks.openPrivatePostLink.mockReset().mockResolvedValue(undefined);
    mocks.processJoinChatLink.mockReset().mockResolvedValue(undefined);
    mocks.processStickerSetLink.mockReset().mockResolvedValue(undefined);
    mocks.routeCrossServerFragment.mockReset().mockResolvedValue(false);
    mocks.clearCrossServerProfileFragment.mockReset();
    Object.assign(globalThis, {
      __TEAGRAM_ROUTE_CROSS_SERVER_FRAGMENT__: mocks.routeCrossServerFragment,
      __TEAGRAM_CLEAR_CROSS_SERVER_PROFILE_FRAGMENT__: mocks.clearCrossServerProfileFragment
    });
    mocks.toastNew.mockReset();
    mocks.myId = 1;
    mocks.restoreInviteFragment.mockReset().mockReturnValue(true);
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

    routeFragmentHash({phase: 'ready', sequence: 1, routeId: 1}, fragment, 1, true, false, reportFailure);

    await vi.waitFor(() => expect(reportFailure).toHaveBeenCalledWith(failure));
  });

  it('routes a hosted v1 invite through host consent instead of the current server', () => {
    const fragment = encodeFragmentLink({type: 5, host: 'chat.example', secret: new Uint8Array(32)});
    const host: FragmentRouteHost = {phase: 'ready', sequence: 1, routeId: 1};

    routeFragmentHash(host, fragment, 1, true, true, vi.fn());

    expect(mocks.routeCrossServerFragment).toHaveBeenCalledWith(fragment);
    expect(mocks.handleSignedInInviteLink).not.toHaveBeenCalled();
  });

  it('propagates a same-host invite processing failure to its caller', async() => {
    const runtime = globalThis as typeof globalThis & {__TEAGRAM_ACTIVE_SERVER_HOST__?: string};
    const previousHost = runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
    runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = 'chat.example';
    const failure = new Error('invite handoff failed');
    const fragment = encodeFragmentLink({type: 5, host: 'chat.example', secret: new Uint8Array(32)});
    mocks.handleSignedInInviteLink.mockImplementationOnce(() => { throw failure; });

    try {
      await expect(openFragmentLink(fragment, false)).rejects.toBe(failure);
    } finally {
      if(previousHost === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = previousHost;
    }
  });

  it('holds a link that arrives before startup is ready and replays it after readiness', () => {
    const fragment = encodeFragmentLink({type: 1, username: 'alice'});
    const state = createStartupState();
    state.sequence = 1;
    state.routeId = 1;

    routeFragmentHash(state, fragment, 1, true, false, vi.fn());

    expect(state.pending).toEqual({fragment, routeId: 1});
    state.phase = 'ready';
    const replay = vi.fn();
    resumePendingFragment(state, replay);

    expect(replay).toHaveBeenCalledOnce();
    expect(state.pending).toBeUndefined();
  });

  it('opens a link immediately when startup is already ready', async() => {
    const fragment = encodeFragmentLink({type: 1, username: 'alice'});
    const state: FragmentRouteHost = {phase: 'ready', sequence: 1, routeId: 1};

    await routeFragmentHash(state, fragment, 1, true, false, vi.fn());

    expect(mocks.resolveUsername).toHaveBeenCalledWith('alice');
    expect(state.pending).toBeUndefined();
  });

  it('replaces a pending link when a later route arrives before startup is ready', () => {
    const first = encodeFragmentLink({type: 1, username: 'alice'});
    const second = encodeFragmentLink({type: 1, username: 'bob'});
    const state = createStartupState();
    state.sequence = 1;
    state.routeId = 1;
    routeFragmentHash(state, first, 1, true, false, vi.fn());

    state.sequence = 2;
    state.routeId = 2;
    routeFragmentHash(state, second, 2, true, false, vi.fn());

    expect(state.pending).toEqual({fragment: second, routeId: 2});
  });

  it('uses a non-secret route id to reject an outdated v1 invite route', () => {
    const fragment = encodeFragmentLink({type: 5, secret: Uint8Array.from({length: 32}, (_, index) => index)});
    const host = {phase: 'ready' as const, sequence: 2, routeId: 2};

    routeFragmentHash(host, fragment, 1, true, true, vi.fn());

    expect(host.routeId).toBe(2);
    expect(JSON.stringify(host)).not.toContain(fragment);
  });

  it('keeps a default-server v1 invite for sign-in when the route arrives before the sign-in card mounts', () => {
    const fragment = encodeFragmentLink({type: 5, secret: Uint8Array.from({length: 32}, (_, index) => index)});
    const host = {phase: 'ready' as const, sequence: 1, routeId: 1};
    mocks.myId = undefined;

    routeFragmentHash(host, fragment, 1, true, false, vi.fn());

    expect(mocks.restoreInviteFragment).toHaveBeenCalledWith(fragment);
    expect(mocks.takeInviteFragment).not.toHaveBeenCalled();
    expect(mocks.handleSignedInInviteLink).not.toHaveBeenCalled();
    expect(host.routeId).toBeUndefined();
  });

  it('releases the invite route identifier after handing off the captured invite', async() => {
    const fragment = encodeFragmentLink({type: 5, secret: Uint8Array.from({length: 32}, (_, index) => index)});
    const host = {phase: 'ready' as const, sequence: 1, routeId: 1};

    await routeFragmentHash(host, fragment, 1, true, true, vi.fn());

    expect(mocks.handleSignedInInviteLink).toHaveBeenCalledOnce();
    expect(host.routeId).toBeUndefined();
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

    expect(mocks.openPrivatePostLink).toHaveBeenCalledWith({
      _: INTERNAL_LINK_TYPE.PRIVATE_POST,
      channel: channelId.toString(),
      post: messageId.toString()
    });
  });

  it('passes the single-item album option from a fragment URL query', async() => {
    const channelId = BigInt(42);
    const messageId = BigInt(43);
    const fragment = encodeFragmentLink({type: 3, channelId, messageId});
    window.history.replaceState({}, '', `/?single#${fragment.slice(1)}`);

    await openFragmentLink(fragment, true);

    expect(mocks.openPrivatePostLink).toHaveBeenCalledWith({
      _: INTERNAL_LINK_TYPE.PRIVATE_POST,
      channel: channelId.toString(),
      post: messageId.toString(),
      single: ''
    });
  });

  it('opens the discussion reply message encoded in the fragment, ignoring query data', async() => {
    const messageId = BigInt(42);
    const fragment = encodeFragmentLink({type: 2, username: 'alice', messageId});
    window.history.replaceState({}, '', `/?comment=9007199254740993#${fragment.slice(1)}`);

    await openFragmentHash(fragment, true);

    expect(mocks.resolveUsername).toHaveBeenCalledWith('alice');
    expect(mocks.op).toHaveBeenCalledWith({
      peer: {_: 'user', id: 1},
      lastMsgId: Number(messageId),
      wholeAlbum: true
    });
  });

  it('opens one message from a fragment when the single query option is present', async() => {
    const messageId = BigInt(42);
    const fragment = encodeFragmentLink({type: 2, username: 'alice', messageId});
    window.history.replaceState({}, '', `/?single#${fragment.slice(1)}`);

    await openFragmentHash(fragment, true);

    expect(mocks.op).toHaveBeenCalledWith({
      peer: {_: 'user', id: 1},
      lastMsgId: Number(messageId),
      wholeAlbum: false
    });
  });
});
