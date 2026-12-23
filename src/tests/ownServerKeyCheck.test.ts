import {createHash, createPublicKey, generateKeyPairSync, webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {
  getSavedServerTarget,
  getServerPin,
  OwnServerKeyError,
  resolveServerProfile,
  storeSavedServerTarget,
  updateServerPins,
  validateDiscoveryDocument
} from '@config/serverSelection';
import {matchingGuestRecords} from '@lib/guestAccountRecords';
import {getActiveGuestServerIdentity} from '@lib/guestAccountIdentity';

const spki = (pem: string) => createPublicKey(pem).export({type: 'spki', format: 'der'}).toString('base64');
const reviewed = spki(readFileSync(resolve('ci/private-mtproto-server-public.pem'), 'utf8'));
const other = generateKeyPairSync('rsa', {modulusLength: 2048}).publicKey.export({type: 'spki', format: 'der'}).toString('base64');
const digest = (base64: string) => createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex');

const document = (host: string, key: string, dcId = 2) => ({
  version: 1,
  mtproto: {endpoint: `${host}:2443`, dc_id: dcId, rsa_spki: key},
  websocket: {endpoint: `wss://${host}:2443/apiws`}
});
const serve = (host: string, key: string, dcId?: number) => vi.fn(async() => new Response(JSON.stringify(
  document(host === 'web.teagram.io' ? 'server.teagram.io' : host.split(':')[0], key, dcId)
))) as unknown as typeof fetch;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('crypto', webcrypto);
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {request: (_name: string, run: () => unknown) => Promise.resolve(run())}
  });
});

describe.each(['web.teagram.io', 'server.teagram.io'])('Teagram\'s own server as %s', (host) => {
  it('connects with a listed key and pins it without a question', async() => {
    const profile = await resolveServerProfile(host, serve(host, reviewed));
    expect(profile.pinState).toBe('match');
    expect(getServerPin(host)).toEqual(profile.server.pin);
  });

  it('replaces a pin that differs in key, endpoint or DC when the presented key is listed', async() => {
    const stale = await validateDiscoveryDocument(host, document('server.teagram.io', other, 4));
    await updateServerPins((pins) => { pins[host] = stale.pin; });
    const profile = await resolveServerProfile(host, serve(host, reviewed));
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
    expect(error).toMatchObject({presented: digest(other), expected: [digest(reviewed)]});
    expect(getServerPin(host)).toEqual(pinned ? wrong.pin : undefined);
  });

  it('does not start from stored server data that holds an unlisted key', async() => {
    storeSavedServerTarget(await validateDiscoveryDocument(host, document('server.teagram.io', other)));
    expect(getSavedServerTarget(host)).toBeUndefined();
    storeSavedServerTarget(await validateDiscoveryDocument(host, document('server.teagram.io', reviewed)));
    expect(getSavedServerTarget(host)).toBeDefined();
  });
});

it.each(['server.teagram.io:443', 'server.teagram.io.example.org', 'notserver.teagram.io'])(
  '%s is another server and still asks for the fingerprint',
  async(host) => {
    const profile = await resolveServerProfile(host, serve(host, other));
    expect(profile.pinState).toBe('first-use');
    expect(getServerPin(profile.server.host)).toBeUndefined();
  }
);

it('keeps saved guest passwords of Teagram\'s server across a key change', () => {
  const runtime = window as any;
  runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = 'default';
  runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = 'web.teagram.io';
  const record = {
    version: 1 as const, serverId: 'default', keyFingerprint: 'f'.repeat(16),
    username: 'guest_abcdefghijklmnop', password: 'p'.repeat(43), status: 'committed' as const
  };
  expect(matchingGuestRecords([record], getActiveGuestServerIdentity())).toEqual([record]);
  expect(matchingGuestRecords([{...record, serverId: 'custom-' + 'a'.repeat(64)}], getActiveGuestServerIdentity())).toEqual([]);
  delete runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
  delete runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
});
