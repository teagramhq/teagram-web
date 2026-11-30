import {afterEach, describe, expect, it, vi} from 'vitest';
import {
  capturePrivateUsernameInviteAccountHandoff,
  preparePrivateUsernameInviteAccountHandoff
} from '@helpers/privateUsernameInviteHandoff';

const SECRET = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
const ORIGIN = window.location.origin;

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

    const handoff = preparePrivateUsernameInviteAccountHandoff(SECRET);
    expect(handoff).toBeDefined();
    const accountUrl = new URL('/?account=2', ORIGIN);
    const transfer = handoff!.transferTo(accountUrl);
    const captured: string[] = [];
    const receive = capturePrivateUsernameInviteAccountHandoff((secret) => captured.push(secret), child as any);

    expect(child.location.replace).toHaveBeenCalledWith(accountUrl.href);
    await expect(transfer).resolves.toBe(true);
    await expect(receive).resolves.toBe(true);
    expect(child.postMessage).toHaveBeenCalledTimes(1);
    expect(child.postMessage).toHaveBeenCalledWith(expect.objectContaining({secret: SECRET}), ORIGIN);
    expect(captured).toEqual([SECRET]);
    expect(accountUrl.hash).toBe('');
    expect(accountUrl.searchParams.has('invite')).toBe(false);
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();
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

    child.dispatchEvent(message({type: 'invite-secret', transferId, secret: SECRET}, 'https://evil.example', opener));
    child.dispatchEvent(message({type: 'invite-secret', transferId, secret: SECRET}, ORIGIN, {}));
    expect(received).not.toHaveBeenCalled();

    child.dispatchEvent(message({type: 'invite-secret', transferId, secret: SECRET}, ORIGIN, opener));

    await expect(capture).resolves.toBe(true);
    expect(received).toHaveBeenCalledExactlyOnceWith(SECRET);
    expect(opener.postMessage).toHaveBeenCalledWith(expect.objectContaining({type: 'invite-secret-received'}), ORIGIN);
    expect(child.name).toBe('');
  });

  it('lets startup continue when the opener refuses the handoff request', async() => {
    const transferId = '123e4567-e89b-12d3-a456-426614174000';
    const child = new EventTarget() as Window & {name: string, opener: WindowProxy};
    child.name = `teagram-v1-invite:${transferId}`;
    child.opener = {postMessage: vi.fn(() => { throw new Error('message blocked'); })} as unknown as WindowProxy;
    Object.defineProperty(child, 'location', {value: {origin: ORIGIN}});
    child.setTimeout = window.setTimeout.bind(window);
    child.clearTimeout = window.clearTimeout.bind(window);

    await expect(capturePrivateUsernameInviteAccountHandoff(vi.fn(), child)).resolves.toBe(false);
    expect(child.name).toBe('');
  });

  it('keeps the invite available when the browser refuses to open the account tab', () => {
    vi.stubGlobal('open', vi.fn(() => {
      throw new Error('popup blocked');
    }));

    expect(preparePrivateUsernameInviteAccountHandoff(SECRET)).toBeUndefined();
  });

  it('cancels the handoff when opening the account URL throws', async() => {
    const child = new EventTarget() as any;
    child.location = {replace: vi.fn(() => { throw new Error('navigation failed'); })};
    child.close = vi.fn();
    vi.stubGlobal('open', vi.fn(() => child));

    const handoff = preparePrivateUsernameInviteAccountHandoff(SECRET);
    expect(handoff).toBeDefined();
    await expect(handoff!.transferTo(new URL('/?account=2', ORIGIN))).resolves.toBe(false);
    expect(child.close).toHaveBeenCalledOnce();
  });
});
