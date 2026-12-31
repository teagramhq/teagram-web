import {afterEach, describe, expect, it, vi} from 'vitest';

import {
  capturePrivateUsernameInviteAccountHandoff,
  preparePrivateUsernameInviteAccountHandoff,
  rejectPrivateUsernameInviteAccountHandoff
} from '@helpers/privateUsernameInviteHandoff';
import {decodeFragmentLink, decodeV1InviteSecret, toHex} from '@/lib/fragmentLink';
import {encodeFragmentLink} from '@/tests/helpers/fragmentLink';
import {DEFAULT_SERVER_HOST, PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_KEY} from '@config/serverHost';

const SECRET = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
const INVITE_FRAGMENT = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
const INVITE_SECRET = decodeV1InviteSecret(INVITE_FRAGMENT)!;
const ORIGIN = window.location.origin;
const ACCOUNT_PROFILE = {
  host: 'chat.example',
  id: `custom-${'a'.repeat(64)}`,
  pin: {
    host: 'chat.example',
    endpoint: 'wss://chat.example/apiws',
    dc_id: 1,
    key_fingerprint: 'b'.repeat(64)
  }
};

function message(data: unknown, origin: string, source: object) {
  return new MessageEvent('message', {data, origin, source: source as MessageEventSource});
}

describe('v1 invite account handoff', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
  });

  it('transfers once to the newly opened account tab and keeps the secret out of its URL and storage', async() => {
    const child = new EventTarget() as any;
    const opener = {
      postMessage: vi.fn((data: unknown, targetOrigin: string) => {
        queueMicrotask(() => window.dispatchEvent(message(data, targetOrigin, child)));
      })
    } as unknown as WindowProxy;
    child.name = '';
    child.opener = opener;
    child.location = {origin: ORIGIN, replace: vi.fn()};
    child.setTimeout = window.setTimeout.bind(window) as any;
    child.clearTimeout = window.clearTimeout.bind(window) as any;
    (child as any).postMessage = vi.fn((data: unknown, targetOrigin: string) => {
      queueMicrotask(() => child.dispatchEvent(message(data, targetOrigin, opener)));
    }) as any;
    child.close = vi.fn() as any;
    vi.stubGlobal('open', vi.fn((_url: string, target: string) => {
      child.name = target;
      return child;
    }));

    const handoff = preparePrivateUsernameInviteAccountHandoff(INVITE_SECRET);
    expect(handoff).toBeDefined();
    const accountUrl = new URL('/?account=2', ORIGIN);
    const transfer = handoff!.transferTo(accountUrl);
    const captured: string[] = [];
    const receive = capturePrivateUsernameInviteAccountHandoff((fragment) => captured.push(fragment), child as any);

    expect(child.location.replace).toHaveBeenCalledWith(accountUrl.href);
    await expect(transfer).resolves.toBe(true);
    await expect(receive).resolves.toBe(true);
    expect(child.postMessage).toHaveBeenCalledTimes(1);
    const transferMessage = child.postMessage.mock.calls[0][0];
    expect(transferMessage).toEqual(expect.objectContaining({fragment: INVITE_FRAGMENT}));
    expect(transferMessage).not.toHaveProperty('secret');
    const invite = decodeFragmentLink(captured[0]);
    expect(invite.type).toBe(5);
    if(invite.type !== 5) throw new Error('Expected a v1 sign-up invite');
    expect(toHex(invite.secret)).toBe(SECRET);
    expect(captured).toEqual([INVITE_FRAGMENT]);
    expect(accountUrl.hash).toBe('');
    expect(accountUrl.searchParams.has('invite')).toBe(false);
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();
  });

  it('carries the confirmed server profile in the reserved account tab session', async() => {
    const child = new EventTarget() as any;
    const profileStorage = {removeItem: vi.fn(), setItem: vi.fn()};
    child.sessionStorage = profileStorage;
    child.location = {replace: vi.fn()};
    child.close = vi.fn();
    vi.stubGlobal('open', vi.fn((_url: string, target: string) => {
      child.name = target;
      return child;
    }));

    const handoff = preparePrivateUsernameInviteAccountHandoff(INVITE_SECRET, window, {accountProfile: ACCOUNT_PROFILE, timeoutMs: 1});
    const accountUrl = new URL('/?account=2', ORIGIN);
    const transfer = handoff!.transferTo(accountUrl);

    expect(profileStorage.removeItem).toHaveBeenCalledWith('teagram.cross-server-profile-context.v1');
    expect(profileStorage.setItem).toHaveBeenCalledWith(PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_KEY, expect.any(String));
    const [context] = profileStorage.setItem.mock.calls[0].slice(1).map((value: string) => JSON.parse(value));
    expect(context).toEqual({
      transferId: child.name.slice('teagram-v1-invite:'.length),
      ...ACCOUNT_PROFILE
    });
    expect(child.location.replace).toHaveBeenCalledWith(accountUrl.href);
    await expect(transfer).resolves.toBe(false);
  });

  it('requires the exact opener and origin before accepting the one-time secret', async() => {
    const opener = {postMessage: vi.fn()};
    const child = new EventTarget() as Window & {name: string, opener: WindowProxy};
    const transferId = '123e4567-e89b-12d3-a456-426614174000';
    child.name = `teagram-v1-invite:${transferId}`;
    child.opener = opener as unknown as WindowProxy;
    Object.defineProperty(child, 'location', {value: {origin: ORIGIN}});
    child.setTimeout = window.setTimeout.bind(window);
    child.clearTimeout = window.clearTimeout.bind(window);
    const received = vi.fn();
    const capture = capturePrivateUsernameInviteAccountHandoff(received, child);

    child.dispatchEvent(message({type: 'invite-secret', transferId, fragment: INVITE_FRAGMENT}, 'https://evil.example', opener));
    child.dispatchEvent(message({type: 'invite-secret', transferId, fragment: INVITE_FRAGMENT}, ORIGIN, {}));
    expect(received).not.toHaveBeenCalled();

    child.dispatchEvent(message({type: 'invite-secret', transferId, fragment: INVITE_FRAGMENT}, ORIGIN, opener));

    await expect(capture).resolves.toBe(true);
    expect(received).toHaveBeenCalledExactlyOnceWith(INVITE_FRAGMENT);
    expect(opener.postMessage).toHaveBeenCalledWith(expect.objectContaining({type: 'invite-secret-received'}), ORIGIN);
    expect(child.name).toBe('');
  });

  it('keeps the host in a v1 invite sent to a preopened custom profile', async() => {
    const child = new EventTarget() as any;
    const opener = {
      postMessage: vi.fn((data: unknown, targetOrigin: string) => {
        queueMicrotask(() => window.dispatchEvent(message(data, targetOrigin, child)));
      })
    } as unknown as WindowProxy;
    child.name = '';
    child.opener = opener;
    child.location = {origin: ORIGIN, replace: vi.fn()};
    child.setTimeout = window.setTimeout.bind(window) as any;
    child.clearTimeout = window.clearTimeout.bind(window) as any;
    child.postMessage = vi.fn((data: unknown, targetOrigin: string) => {
      queueMicrotask(() => child.dispatchEvent(message(data, targetOrigin, opener)));
    });
    child.close = vi.fn();
    vi.stubGlobal('open', vi.fn((_url: string, target: string) => {
      child.name = target;
      return child;
    }));

    const handoff = preparePrivateUsernameInviteAccountHandoff(INVITE_SECRET, window, {
      targetWindow: child,
      targetHost: 'chat.example',
      timeoutMs: 1000
    });
    expect(handoff).toBeDefined();
    const profileUrl = new URL('/?__tg_cross_server_profile=1', ORIGIN);
    const transfer = handoff!.transferTo(profileUrl);
    const captured: string[] = [];
    const receive = capturePrivateUsernameInviteAccountHandoff((fragment) => captured.push(fragment), child as any, 'chat.example');

    await expect(transfer).resolves.toBe(true);
    await expect(receive).resolves.toBe(true);

    const invite = decodeFragmentLink(captured[0]);
    expect(invite.type).toBe(5);
    if(invite.type !== 5) throw new Error('Expected a v1 sign-up invite');
    expect(invite.host).toBe('chat.example');
    expect(toHex(invite.secret)).toBe(SECRET);
    expect(profileUrl.hash).toBe('');
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();
  });

  it('accepts a hostless v1 invite only when the expected host is the default server', async() => {
    const transferId = '123e4567-e89b-12d3-a456-426614174000';
    const opener = {postMessage: vi.fn()};
    const child = new EventTarget() as Window & {name: string, opener: WindowProxy};
    child.name = `teagram-v1-invite:${transferId}`;
    child.opener = opener as unknown as WindowProxy;
    Object.defineProperty(child, 'location', {value: {origin: ORIGIN}});
    child.setTimeout = window.setTimeout.bind(window);
    child.clearTimeout = window.clearTimeout.bind(window);
    const received = vi.fn();
    const capture = capturePrivateUsernameInviteAccountHandoff(received, child, DEFAULT_SERVER_HOST);
    const fragment = encodeFragmentLink({type: 5, secret: new Uint8Array(32)});

    child.dispatchEvent(message({type: 'invite-secret', transferId, fragment}, ORIGIN, opener));

    await expect(capture).resolves.toBe(true);
    expect(received).toHaveBeenCalledExactlyOnceWith(fragment);
    expect(opener.postMessage).toHaveBeenLastCalledWith({type: 'invite-secret-received', transferId}, ORIGIN);
  });

  it('rejects a hostless v1 invite when the expected host is custom', async() => {
    const transferId = '123e4567-e89b-12d3-a456-426614174000';
    const opener = {postMessage: vi.fn()};
    const child = new EventTarget() as Window & {name: string, opener: WindowProxy};
    child.name = `teagram-v1-invite:${transferId}`;
    child.opener = opener as unknown as WindowProxy;
    Object.defineProperty(child, 'location', {value: {origin: ORIGIN}});
    child.setTimeout = window.setTimeout.bind(window);
    child.clearTimeout = window.clearTimeout.bind(window);
    const received = vi.fn();
    const capture = capturePrivateUsernameInviteAccountHandoff(received, child, 'chat.example');
    const fragment = encodeFragmentLink({type: 5, secret: new Uint8Array(32)});

    child.dispatchEvent(message({type: 'invite-secret', transferId, fragment}, ORIGIN, opener));

    await expect(capture).resolves.toBe(false);
    expect(received).not.toHaveBeenCalled();
    expect(opener.postMessage).toHaveBeenLastCalledWith({
      type: 'invite-secret-rejected',
      reason: 'invite-for-other-server',
      transferId
    }, ORIGIN);
  });

  it('drops the secret when the target rejects its server identity', async() => {
    const child = new EventTarget() as any;
    child.location = {origin: ORIGIN, replace: vi.fn()};
    child.close = vi.fn();
    child.postMessage = vi.fn();
    vi.stubGlobal('open', vi.fn((_url: string, target: string) => {
      child.name = target;
      return child;
    }));

    const onIdentityMismatch = vi.fn();
    const handoff = preparePrivateUsernameInviteAccountHandoff(INVITE_SECRET, window, {timeoutMs: 1000, onIdentityMismatch});
    const transfer = handoff!.transferTo(new URL('/?__tg_cross_server_profile=1', ORIGIN));
    let resolved = false;
    void transfer.then(() => { resolved = true; });
    const transferId = child.name.slice('teagram-v1-invite:'.length);
    window.dispatchEvent(message({type: 'invite-secret-rejected', reason: 'server-identity-mismatch', transferId}, ORIGIN, child));
    await Promise.resolve();

    expect(resolved).toBe(true);
    await expect(transfer).resolves.toBe(false);
    expect(onIdentityMismatch).toHaveBeenCalledOnce();
    expect(child.postMessage).not.toHaveBeenCalled();
    // the tab shows what changed: a sender that gives up does not close it
    handoff!.cancel();
    expect(child.close).not.toHaveBeenCalled();
  });

  it('reports an unavailable target identity to the source', async() => {
    const child = new EventTarget() as any;
    child.location = {origin: ORIGIN, replace: vi.fn()};
    child.close = vi.fn();
    child.postMessage = vi.fn();
    vi.stubGlobal('open', vi.fn((_url: string, target: string) => {
      child.name = target;
      return child;
    }));

    const onTargetUnavailable = vi.fn();
    const handoff = preparePrivateUsernameInviteAccountHandoff(INVITE_SECRET, window, {timeoutMs: 1000, onTargetUnavailable});
    const transfer = handoff!.transferTo(new URL('/?account=2', ORIGIN));
    const transferId = child.name.slice('teagram-v1-invite:'.length);
    window.dispatchEvent(message({type: 'invite-secret-rejected', reason: 'server-identity-unavailable', transferId}, ORIGIN, child));

    await expect(transfer).resolves.toBe(false);
    expect(onTargetUnavailable).toHaveBeenCalledOnce();
    handoff!.cancel();
    expect(child.close).toHaveBeenCalledOnce();
  });

  it('reports a wrong-server invite separately from an identity change', async() => {
    const child = new EventTarget() as any;
    child.location = {origin: ORIGIN, replace: vi.fn()};
    child.close = vi.fn();
    child.postMessage = vi.fn();
    vi.stubGlobal('open', vi.fn((_url: string, target: string) => {
      child.name = target;
      return child;
    }));

    const onInviteForOtherServer = vi.fn();
    const handoff = preparePrivateUsernameInviteAccountHandoff(INVITE_SECRET, window, {timeoutMs: 1000, onInviteForOtherServer});
    const transfer = handoff!.transferTo(new URL('/?account=2', ORIGIN));
    const transferId = child.name.slice('teagram-v1-invite:'.length);
    window.dispatchEvent(message({type: 'invite-secret-rejected', reason: 'invite-for-other-server', transferId}, ORIGIN, child));

    await expect(transfer).resolves.toBe(false);
    expect(onInviteForOtherServer).toHaveBeenCalledOnce();
  });

  it('rejects a handed-off invite whose host differs from the confirmed profile', async() => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const transferId = '123e4567-e89b-12d3-a456-426614174000';
    const rejectionError = new Error('postMessage failed');
    const opener = {postMessage: vi.fn((data: {type: string}) => {
      if(data.type === 'invite-secret-rejected') throw rejectionError;
    })};
    const child = new EventTarget() as Window & {name: string, opener: WindowProxy};
    child.name = `teagram-v1-invite:${transferId}`;
    child.opener = opener as unknown as WindowProxy;
    Object.defineProperty(child, 'location', {value: {origin: ORIGIN}});
    child.setTimeout = window.setTimeout.bind(window);
    child.clearTimeout = window.clearTimeout.bind(window);
    const receive = vi.fn();
    const capture = capturePrivateUsernameInviteAccountHandoff(receive, child, 'chat.example');
    const fragment = encodeFragmentLink({type: 5, host: 'other.example', secret: new Uint8Array(32)});

    child.dispatchEvent(message({type: 'invite-secret', transferId, fragment}, ORIGIN, opener));

    await expect(capture).resolves.toBe(false);
    expect(receive).not.toHaveBeenCalled();
    expect(opener.postMessage).toHaveBeenLastCalledWith({type: 'invite-secret-rejected', reason: 'invite-for-other-server', transferId}, ORIGIN);
    expect(consoleError).toHaveBeenCalledWith('could not reject an invite from a different server', rejectionError);
    expect(child.name).toBe('');
  });

  it('lets startup continue when the opener refuses the handoff request', async() => {
    const transferId = '123e4567-e89b-12d3-a456-426614174000';
    const child = new EventTarget() as Window & {name: string, opener: WindowProxy};
    child.name = `teagram-v1-invite:${transferId}`;
    const blocked = new Error('message blocked');
    child.opener = {postMessage: vi.fn(() => { throw blocked; })} as unknown as WindowProxy;
    Object.defineProperty(child, 'location', {value: {origin: ORIGIN}});
    child.setTimeout = window.setTimeout.bind(window);
    child.clearTimeout = window.clearTimeout.bind(window);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(capturePrivateUsernameInviteAccountHandoff(vi.fn(), child)).resolves.toBe(false);
    expect(consoleError).toHaveBeenCalledWith('Could not ask for the invite', blocked);
    expect(child.name).toBe('');
  });

  it('records why the sender could not be answered', () => {
    const blocked = new Error('message blocked');
    const child = new EventTarget() as Window & {name: string, opener: WindowProxy};
    child.name = 'teagram-v1-invite:123e4567-e89b-12d3-a456-426614174000';
    child.opener = {postMessage: vi.fn(() => { throw blocked; })} as unknown as WindowProxy;
    Object.defineProperty(child, 'location', {value: {origin: ORIGIN}});
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(rejectPrivateUsernameInviteAccountHandoff(child)).toBe(false);
    expect(consoleError).toHaveBeenCalledWith('Could not answer the invite handoff', blocked);
    expect(child.name).toBe('');
  });

  it('keeps the invite available when the browser refuses to open the account tab', () => {
    vi.stubGlobal('open', vi.fn(() => {
      throw new Error('popup blocked');
    }));

    expect(preparePrivateUsernameInviteAccountHandoff(INVITE_SECRET)).toBeUndefined();
  });

  it('cancels the handoff when opening the account URL throws', async() => {
    const child = new EventTarget() as any;
    child.location = {replace: vi.fn(() => { throw new Error('navigation failed'); })};
    child.close = vi.fn();
    vi.stubGlobal('open', vi.fn(() => child));

    const handoff = preparePrivateUsernameInviteAccountHandoff(INVITE_SECRET);
    expect(handoff).toBeDefined();
    await expect(handoff!.transferTo(new URL('/?account=2', ORIGIN))).resolves.toBe(false);
    expect(child.close).toHaveBeenCalledOnce();
  });
});
