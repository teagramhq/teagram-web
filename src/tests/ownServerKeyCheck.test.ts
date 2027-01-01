import {createHash, generateKeyPairSync, webcrypto} from 'node:crypto';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {
  getSavedServerTarget,
  getServerPin,
  OwnServerKeyError,
  OwnServerKeyListError,
  resolveServerProfile,
  SERVER_PINS_KEY,
  serverFailureKey,
  ServerUnreachableError,
  storeSavedServerTarget,
  updateServerPins,
  validateDiscoveryDocument
} from '@config/serverSelection';
import {discoveryErrorKey, lockedServerErrorKey} from '@config/serverFailureKeys';
import {matchingGuestRecords} from '@lib/guestAccountRecords';
import {getActiveGuestServerIdentity} from '@lib/guestAccountIdentity';

// the list this build carries is the test's own, so a key change in the repository changes nothing here
const listed = vi.hoisted((): string[] => []);
vi.mock('@config/ownServerKeys', () => ({OWN_SERVER_KEYS: listed}));

const generate = () => generateKeyPairSync('rsa', {modulusLength: 2048}).publicKey.export({type: 'spki', format: 'der'}).toString('base64');
const current = generate();
const next = generate();
const other = generate();
const digest = (base64: string) => createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex');

const document = (host: string, key: string, dcId = 2) => ({
  version: 1,
  mtproto: {endpoint: `${host}:2443`, dc_id: dcId, rsa_spki: key},
  websocket: {endpoint: `wss://${host}:2443/apiws`}
});
const serve = (host: string, key: string, dcId?: number) => vi.fn(async() => new Response(JSON.stringify(
  document(host === 'web.teagram.io' ? 'server.teagram.io' : host.split(':')[0], key, dcId)
))) as unknown as typeof fetch;

const carry = (...keys: string[]) => listed.splice(0, listed.length, ...keys.map(digest));

beforeEach(() => {
  carry(current);
  localStorage.clear();
  vi.stubGlobal('crypto', webcrypto);
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {request: (_name: string, run: () => unknown) => Promise.resolve(run())}
  });
});

describe.each(['web.teagram.io', 'server.teagram.io'])('Teagram\'s own server as %s', (host) => {
  it('connects with a listed key and pins it without a question', async() => {
    const profile = await resolveServerProfile(host, serve(host, current));
    expect(profile.pinState).toBe('match');
    expect(getServerPin(host)).toEqual(profile.server.pin);
  });

  it('pins nothing for an attempt that is superseded while the pin waits for a link', async() => {
    const controller = new AbortController();
    const beforePin = vi.fn(async() => controller.abort());

    await expect(resolveServerProfile(host, serve(host, current), controller.signal, beforePin)).rejects.toThrow();

    expect(beforePin).toHaveBeenCalledOnce();
    expect(getServerPin(host)).toBeUndefined();
  });

  it('pins nothing when a link arrives while the pin lock is queued and is read after it opens', async() => {
    let open: () => void;
    const lock = new Promise<void>((resolve) => open = resolve);
    const request = vi.fn(async(_name: string, run: () => unknown) => (await lock, run()));
    Object.defineProperty(navigator, 'locks', {configurable: true, value: {request}});
    const controller = new AbortController();
    let pending: Promise<unknown> = Promise.resolve();
    const resolving = resolveServerProfile(host, serve(host, current), controller.signal, async() => pending);
    const refused = expect(resolving).rejects.toThrow(/abort/i);
    await vi.waitFor(() => expect(request).toHaveBeenCalled());

    let read: () => void;
    pending = new Promise<void>((resolve) => read = resolve).then(() => controller.abort());
    open();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(getServerPin(host)).toBeUndefined();
    read();

    await refused;
    expect(getServerPin(host)).toBeUndefined();
  });

  it('replaces a pin that differs in key, endpoint or DC when the presented key is listed', async() => {
    const stale = await validateDiscoveryDocument(host, document('server.teagram.io', other, 4));
    await updateServerPins((pins) => { pins[host] = stale.pin; });
    const profile = await resolveServerProfile(host, serve(host, current));
    expect(profile.pinState).toBe('match');
    expect(getServerPin(host)).toEqual(profile.server.pin);
  });

  it.each([
    ['without a pin', false],
    ['even when an old pin matches it', true]
  ])('refuses a key that is not listed, %s', async(_name, pinned) => {
    const wrong = await validateDiscoveryDocument(host, document('server.teagram.io', other));
    if(pinned) await updateServerPins((pins) => { pins[host] = wrong.pin; });
    const error = await resolveServerProfile(host, serve(host, other)).then(() => undefined as unknown, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(OwnServerKeyError);
    expect(error).toMatchObject({presented: digest(other), expected: [digest(current)]});
    expect(getServerPin(host)).toEqual(pinned ? wrong.pin : undefined);
  });

  it('does not start from stored server data that holds an unlisted key', async() => {
    storeSavedServerTarget(await validateDiscoveryDocument(host, document('server.teagram.io', other)));
    expect(getSavedServerTarget(host)).toBeUndefined();
    storeSavedServerTarget(await validateDiscoveryDocument(host, document('server.teagram.io', current)));
    expect(getSavedServerTarget(host)).toBeDefined();
  });
});

describe.each(['web.teagram.io', 'server.teagram.io'])('a key change of %s', (host) => {
  const pinned = async(key: string) => {
    const {pin} = await validateDiscoveryDocument(host, document('server.teagram.io', key));
    await updateServerPins((pins) => { pins[host] = pin; });
    return pin;
  };

  it('accepts either key while the release carries both, and moves the pin without a question', async() => {
    carry(current, next);
    for(const key of [current, next, current]) {
      const profile = await resolveServerProfile(host, serve(host, key));
      expect(profile.pinState).toBe('match');
      expect(getServerPin(host)).toEqual(profile.server.pin);
    }
  });

  it('keeps the saved guest password across the change', async() => {
    await pinned(current);
    carry(current, next);
    const profile = await resolveServerProfile(host, serve(host, next));
    expect(getServerPin(host)).toEqual(profile.server.pin);
    const runtime = window as any;
    runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = profile.id;
    runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = host;
    // saved while the old key was in use
    const record = {
      version: 1 as const, serverId: profile.id, keyFingerprint: digest(current),
      username: 'guest_abcdefghijklmnop', password: 'p'.repeat(43), status: 'committed' as const
    };

    expect(matchingGuestRecords([record], getActiveGuestServerIdentity())).toEqual([record]);
    expect(matchingGuestRecords([{...record, serverId: 'custom-' + 'f'.repeat(64)}], getActiveGuestServerIdentity())).toEqual([]);
    delete runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
    delete runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
  });

  it('blocks the old key once the release no longer carries it, also with its pin', async() => {
    const pin = await pinned(current);
    carry(next);
    await expect(resolveServerProfile(host, serve(host, current))).rejects.toBeInstanceOf(OwnServerKeyError);
    expect(getServerPin(host)).toEqual(pin);
    expect((await resolveServerProfile(host, serve(host, next))).pinState).toBe('match');
  });
});

it('blames the build, not the server, when it lists no key', async() => {
  carry();
  await expect(resolveServerProfile('web.teagram.io', serve('web.teagram.io', current)))
  .rejects.toBeInstanceOf(OwnServerKeyListError);
});

it('reads a build that lists no key as an empty list', async() => {
  vi.resetModules();
  vi.stubGlobal('__TEAGRAM_OWN_SERVER_KEYS__', 'teagram-own-server-keys:');
  const {OWN_SERVER_KEYS} = await vi.importActual<typeof import('@config/ownServerKeys')>('@config/ownServerKeys');
  vi.unstubAllGlobals();
  // the next import reads the build's own list again
  vi.resetModules();
  expect(OWN_SERVER_KEYS).toEqual([]);
});

it('the build carries every reviewed key file', async() => {
  const {OWN_SERVER_KEYS} = await vi.importActual<typeof import('@config/ownServerKeys')>('@config/ownServerKeys');
  const {readOwnServerKeys} = await vi.importActual<any>('../../scripts/private-artifact.mjs');
  expect(OWN_SERVER_KEYS).toEqual(readOwnServerKeys());
});

it.each(['server.teagram.io:443', 'server.teagram.io.example.org', 'notserver.teagram.io'])(
  '%s is another server and still asks for the fingerprint',
  async(host) => {
    const profile = await resolveServerProfile(host, serve(host, other));
    expect(profile.pinState).toBe('first-use');
    expect(getServerPin(profile.server.host)).toBeUndefined();
  }
);

// writing over a pin store that does not parse would drop every other server's pin
it.each([
  ['is cut off', '{"chat.example":{"host":"chat.example","key_fingerprint":"ab"}'],
  ['is not an object', '["chat.example"]']
])('writes nothing over a pin store that %s, and says so', async(_name, stored) => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  localStorage.setItem(SERVER_PINS_KEY, stored);

  const error = await resolveServerProfile('web.teagram.io', serve('web.teagram.io', current))
  .then(() => undefined as unknown, (reason: unknown) => reason);

  expect(serverFailureKey(error)).toBe('Teagram.Server.SaveFailed');
  await expect(updateServerPins((pins) => { delete pins['chat.example']; })).rejects.toThrow();
  expect(localStorage.getItem(SERVER_PINS_KEY)).toBe(stored);
  expect(log).toHaveBeenCalledWith('Could not read the saved server pins', expect.any(Error));
  log.mockRestore();
});

// the store parses, so only the one pin in it is at fault
it.each<[string, unknown]>([
  ['a short key fingerprint', {host: 'chat.example', endpoint: 'wss://chat.example:2443/apiws', dc_id: 2, key_fingerprint: 'ab'}],
  ['no endpoint', {host: 'chat.example', dc_id: 2, key_fingerprint: 'a'.repeat(64)}],
  ['no fields', 'chat.example']
])('keeps a saved pin with %s, and says that it cannot be used', async(_name, pin) => {
  const stored = JSON.stringify({'chat.example': pin});
  localStorage.setItem(SERVER_PINS_KEY, stored);

  const error = await resolveServerProfile('chat.example', serve('chat.example', current))
  .then(() => undefined as unknown, (reason: unknown) => reason);

  expect(discoveryErrorKey('chat.example', error)).toBe('Teagram.Server.SaveFailed');
  expect(lockedServerErrorKey('chat.example', error)).toBe('Teagram.Server.SaveFailed');
  expect(localStorage.getItem(SERVER_PINS_KEY)).toBe(stored);
});

it.each([
  ['the request fails', async(): Promise<Response> => { throw new TypeError('Failed to fetch'); }],
  ['the response breaks off', async() => new Response(new ReadableStream({pull: (controller) => controller.error(new TypeError('network error'))}))]
])('tells a discovery where %s apart from a fault of the page', async(_name, fetcher) => {
  await expect(resolveServerProfile('web.teagram.io', fetcher as typeof fetch)).rejects.toBeInstanceOf(ServerUnreachableError);
});
