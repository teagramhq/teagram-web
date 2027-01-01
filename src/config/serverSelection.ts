import type {MtprotoTarget} from '@config/mtprotoTarget';
import {validatePrivateEndpoint, validateMtprotoTarget} from '@config/mtprotoTarget';
import {TELEGRAM_BOT_API_ORIGIN} from '@config/telegramBotApi';
import {DEFAULT_SERVER_HOST, isOwnServerHost, normalizeServerHost} from '@config/serverHost';
import {OWN_SERVER_KEYS} from '@config/ownServerKeys';

export {DEFAULT_SERVER_HOST, isOwnServerHost, normalizeServerHost};
import {notifyGuestCredentialInvalidation} from '@lib/guestCredentialBroadcast';

export const SERVER_CHOICE_KEY = 'teagram.server-choice.v1';
export const SERVER_TARGET_KEY = 'teagram.server-target.v1';
export const SERVER_PINS_KEY = 'teagram.server-pins.v1';
export const ACTIVE_SERVER_ID_KEY = 'teagram.active-server-id.v1';
export const SERVER_LOGIN_USERNAME_KEY = 'teagram.server-login-username.v1';
export const SERVER_USERNAME_DRAFT_KEY = 'teagram.server-username-draft.v1';
export const SERVER_REGISTER_AFTER_SELECTION_KEY = 'teagram.server-register-after-selection.v1';
export const SERVER_READY_KEY = 'teagram.server-ready.v1';
export const SERVER_CHANGE_KEY = 'teagram.server-change.v1';
export const SERVER_RESTORE_FOCUS_KEY = 'teagram.server-restore-focus.v1';
const SERVER_PINS_LOCK = 'teagram.server-pins.v1';
const DEFAULT_SERVER_DISCOVERY_HOST = 'server.teagram.io';
export const DEMO_SERVER_HOST = 'demo.teagram.io';
const DISCOVERY_TOO_LARGE = 'not a Teagram server: discovery document is too large';
export const DISCOVERY_MAX_BYTES = 16 * 1024;
export const DISCOVERY_TIMEOUT_MS = 8000;

// The connected server, on a page where the visitor can use another one. Choosing happens before
// the app loads (@/bootstrapServerCard).
export type ServerSelectionAction = {
  host: string,
  // a linked-server or account tab: the server is fixed
  locked?: boolean,
  // false when this browser refuses to remember the choice, and nothing happened
  change: (username?: string) => boolean
};

let serverSelectionAction: ServerSelectionAction | undefined;

export function setServerSelectionAction(action?: ServerSelectionAction) {
  serverSelectionAction = action;
}

export function getServerSelectionAction() {
  return serverSelectionAction;
}

export function getSavedServerChoice() {
  try {
    return localStorage.getItem(SERVER_CHOICE_KEY) || undefined;
  } catch{
    return undefined;
  }
}

export function isServerSelectionOrigin(host: string) {
  return host.toLowerCase().replace(/\.+$/, '') === DEFAULT_SERVER_HOST;
}

export function getServerProfileId(host: string, serverId?: string) {
  if(host === DEFAULT_SERVER_HOST) return 'default';
  if(!serverId) throw new Error('A discovered server ID is required for a custom host');
  return serverId;
}

export function formatServerKeyId(fingerprint: string) {
  const keyId = fingerprint.toLowerCase();
  if(!/^[a-f0-9]{64}$/.test(keyId)) throw new Error('Invalid server key fingerprint');
  return keyId.match(/.{4}/g)!.join('-');
}

export function cleanServerHost(input: string) {
  return input.trim().replace(/^https?:\/\//i, '').replace(/\/$/, '').trim().toLowerCase().replace(/\.+$/, '');
}

export function getSavedServerTarget(hostInput: string): DiscoveredServer | undefined {
  try {
    const host = normalizeServerHost(hostInput);
    const value: unknown = JSON.parse(localStorage.getItem(SERVER_TARGET_KEY) || 'null');
    if(!record(value) || value.host !== host || typeof value.id !== 'string' ||
      !record(value.pin) || !record(value.target) || typeof value.spkiFingerprint !== 'string') {
      return;
    }

    const target = validateMtprotoTarget(value.target);
    if(target.mode !== 'private' || !isAllowedServerEndpointHost(host, new URL(target.endpoint).hostname)) return;
    const pin = value.pin;
    if(pin.host !== host || pin.endpoint !== target.endpoint || typeof pin.dc_id !== 'number' ||
      typeof pin.key_fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(pin.key_fingerprint) ||
      value.spkiFingerprint !== pin.key_fingerprint ||
      isOwnServerHost(host) && !OWN_SERVER_KEYS.includes(pin.key_fingerprint)) {
      return;
    }

    return {
      host,
      id: value.id,
      target,
      pin: {
        host,
        endpoint: target.endpoint,
        dc_id: pin.dc_id,
        key_fingerprint: pin.key_fingerprint
      },
      spkiFingerprint: value.spkiFingerprint,
      turnstileSiteKey: typeof value.turnstileSiteKey === 'string' ? value.turnstileSiteKey : undefined,
      guestSignUpEnabled: value.guestSignUpEnabled === true
    };
  } catch{
    return;
  }
}

export function storeSavedServerTarget(server: DiscoveredServer) {
  localStorage.setItem(SERVER_TARGET_KEY, JSON.stringify(server));
}

export function shouldPromptForServerSelection(host: string, savedChoice?: string) {
  return isServerSelectionOrigin(host) && !savedChoice?.trim();
}

export function getServerConnectSources(host: string, target?: MtprotoTarget) {
  const httpsOrigin = `https://${host}`;
  const websocketOrigin = httpsOrigin.replace('https:', 'wss:');
  const isDefaultServerBootstrap = !target && isServerSelectionOrigin(host);

  const sources = ['\u0027self\u0027'];
  if(httpsOrigin !== location.origin) sources.push(httpsOrigin);
  if(target?.mode === 'private') sources.push(target.endpoint);
  else sources.push(isDefaultServerBootstrap ? 'wss:' : websocketOrigin);
  sources.push(TELEGRAM_BOT_API_ORIGIN);
  // The server endpoint is unknown until discovery, so bootstrap allows it briefly and narrows after discovery.
  if(isDefaultServerBootstrap) sources.push(`https://${DEFAULT_SERVER_DISCOVERY_HOST}`);
  return sources;
}

export type ServerPin = {
  host: string,
  endpoint: string,
  dc_id: number,
  key_fingerprint: string
};

type DiscoveredServerTarget = Extract<MtprotoTarget, {mode: 'private'}>;

export type DiscoveredServer = {
  host: string,
  id: string,
  target: DiscoveredServerTarget,
  pin: ServerPin,
  spkiFingerprint: string,
  turnstileSiteKey?: string,
  guestSignUpEnabled: boolean,
  wipeGeneration?: string
};

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// `endpointHost` comes from `URL.hostname`, which is already lower case; a trailing dot still names the same host.
function isAllowedServerEndpointHost(host: string, endpointHost: string) {
  const separator = host.lastIndexOf(':');
  const hostname = separator < 0 ? host : host.slice(0, separator);
  return endpointHost === hostname || host === DEFAULT_SERVER_HOST && !/(^|\.)ts\.net\.*$/.test(endpointHost);
}

function decodeBase64(value: string) {
  if(!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error('not a Teagram server: invalid RSA key encoding');
  }

  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for(let index = 0; index < binary.length; ++index) bytes[index] = binary.charCodeAt(index);
  if(btoa(String.fromCharCode(...bytes)) !== value) {
    throw new Error('not a Teagram server: non-canonical RSA key encoding');
  }
  return bytes;
}

function toHex(bytes: Uint8Array) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function fromBase64Url(value: string) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  return decodeBase64(padded);
}

function serializeTlBytes(value: Uint8Array) {
  const headerLength = value.length < 254 ? 1 : 4;
  const output = new Uint8Array(headerLength + value.length + (4 - (headerLength + value.length) % 4) % 4);
  if(headerLength === 1) {
    output[0] = value.length;
  } else {
    output[0] = 254;
    output[1] = value.length & 0xff;
    output[2] = value.length >> 8 & 0xff;
    output[3] = value.length >> 16 & 0xff;
  }
  output.set(value, headerLength);
  return output;
}

async function sha256(bytes: Uint8Array) {
  const input = new Uint8Array(bytes.length);
  input.set(bytes);
  return new Uint8Array(await crypto.subtle.digest('SHA-256', input.buffer));
}

async function sha1(bytes: Uint8Array) {
  const input = new Uint8Array(bytes.length);
  input.set(bytes);
  return new Uint8Array(await crypto.subtle.digest('SHA-1', input.buffer));
}

export async function validateDiscoveryDocument(hostInput: string, value: unknown): Promise<DiscoveredServer> {
  const host = normalizeServerHost(hostInput);
  if(!record(value) || value.version !== 1 || !record(value.mtproto) || !record(value.websocket)) {
    throw new Error('not a Teagram server: unsupported discovery document');
  }

  let turnstileSiteKey: string | undefined;
  if(value.turnstile !== undefined) {
    if(!record(value.turnstile) || typeof value.turnstile.site_key !== 'string' ||
      !/^[A-Za-z0-9_-]{1,256}$/.test(value.turnstile.site_key)) {
      throw new Error('not a Teagram server: invalid Turnstile site key');
    }
    turnstileSiteKey = value.turnstile.site_key;
  }

  const {endpoint, dc_id, rsa_spki} = value.mtproto;
  const websocketEndpoint = value.websocket.endpoint;
  if(typeof dc_id !== 'number' || !Number.isInteger(dc_id) || dc_id <= 0 || dc_id > 0x7fffffff ||
    typeof rsa_spki !== 'string' || typeof endpoint !== 'string' || typeof websocketEndpoint !== 'string') {
    throw new Error('not a Teagram server: incomplete discovery document');
  }

  let socketUrl: URL;
  try {
    socketUrl = new URL(validatePrivateEndpoint(websocketEndpoint));
  } catch{
    throw new Error('not a Teagram server: invalid WebSocket endpoint');
  }
  if(!isAllowedServerEndpointHost(host, socketUrl.hostname)) {
    throw new Error('not a Teagram server: WebSocket endpoint host does not match the entered host');
  }

  const der = decodeBase64(rsa_spki);
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey('spki', der, {name: 'RSA-OAEP', hash: 'SHA-256'}, true, ['encrypt']);
  } catch{
    throw new Error('not a Teagram server: invalid RSA public key');
  }
  const jwk = await crypto.subtle.exportKey('jwk', key);
  if(jwk.kty !== 'RSA' || typeof jwk.n !== 'string' || typeof jwk.e !== 'string') {
    throw new Error('not a Teagram server: discovery key is not RSA');
  }
  const modulus = fromBase64Url(jwk.n);
  const exponent = fromBase64Url(jwk.e);
  if(modulus.length !== 256 || exponent.length !== 3 || toHex(exponent) !== '010001') {
    throw new Error('not a Teagram server: key must be RSA-2048 with exponent 65537');
  }

  const pemBody = btoa(String.fromCharCode(...der)).match(/.{1,64}/g)?.join('\n') || '';
  const publicKey = `-----BEGIN PUBLIC KEY-----\n${pemBody}\n-----END PUBLIC KEY-----\n`;
  const publicKeyHex = {modulus: toHex(modulus), exponent: toHex(exponent)};
  const tlModulus = serializeTlBytes(modulus);
  const tlExponent = serializeTlBytes(exponent);
  const tlBytes = new Uint8Array(tlModulus.length + tlExponent.length);
  tlBytes.set(tlModulus);
  tlBytes.set(tlExponent, tlModulus.length);
  const mtprotoFingerprintBytes = await sha1(tlBytes);
  let mtprotoFingerprint = '';
  for(let index = mtprotoFingerprintBytes.length - 1; index >= mtprotoFingerprintBytes.length - 8; index--) {
    mtprotoFingerprint += toHex(mtprotoFingerprintBytes.slice(index, index + 1));
  }

  const spkiFingerprint = toHex(await sha256(der));
  const target = validateMtprotoTarget({
    mode: 'private',
    endpoint: websocketEndpoint,
    fingerprint: mtprotoFingerprint,
    publicKey,
    publicKeyHex,
    routeLock: {
      mode: 'private',
      endpoint: websocketEndpoint,
      transport: 'websocket',
      dcIds: [1, 2, 3, 4, 5],
      connectionTypes: ['client', 'upload', 'download']
    }
  });
  if(target.mode !== 'private') throw new Error('not a Teagram server: invalid WebSocket target');
  const id = 'custom-' + toHex(await sha256(new TextEncoder().encode(host)));
  const pin = {host, endpoint: websocketEndpoint, dc_id, key_fingerprint: spkiFingerprint};
  const demo = record(value.demo) ? value.demo : undefined;
  const guestSignUpEnabled = demo?.guest_sign_up === true;
  const wipeGeneration = typeof demo?.wipe_generation === 'string' ? demo.wipe_generation : undefined;
  return {host, id, target, pin, spkiFingerprint, turnstileSiteKey, guestSignUpEnabled, wipeGeneration};
}

// the request to a server did not get through, as opposed to the page failing on its own
export class ServerUnreachableError extends Error {
  constructor(message: string, readonly reason?: unknown) {
    super(message);
  }
}

function unreachable(error: unknown): never {
  throw new ServerUnreachableError(String(error), error);
}

export async function fetchServerDiscovery(hostInput: string, fetcher: typeof fetch = fetch, signal?: AbortSignal): Promise<DiscoveredServer> {
  const host = normalizeServerHost(hostInput);
  const controller = new AbortController();
  const abort = () => controller.abort();
  if(signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', abort, {once: true});
  const timer = setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS);
  try {
    const response = await fetcher(`https://${isServerSelectionOrigin(host) ? DEFAULT_SERVER_DISCOVERY_HOST : host}/.well-known/teagramd/client`, {
      redirect: 'error',
      credentials: 'omit',
      signal: controller.signal,
      headers: {accept: 'application/json'}
    }).catch(unreachable);
    if(!response.ok) throw new Error(`Server discovery failed (${response.status})`);
    const declaredLength = Number(response.headers.get('content-length'));
    if(Number.isFinite(declaredLength) && declaredLength > DISCOVERY_MAX_BYTES) {
      throw new Error(DISCOVERY_TOO_LARGE);
    }

    const reader = response.body?.getReader();
    if(!reader) throw new Error('not a Teagram server: empty discovery document');
    const chunks: Uint8Array[] = [];
    let size = 0;
    while(true) {
      const {done, value} = await reader.read().catch(unreachable);
      if(done) break;
      size += value.byteLength;
      if(size > DISCOVERY_MAX_BYTES) {
        await reader.cancel();
        throw new Error(DISCOVERY_TOO_LARGE);
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for(const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    let document: unknown;
    try {
      document = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
    } catch{
      throw new Error('not a Teagram server: invalid discovery document');
    }
    return await validateDiscoveryDocument(host, document);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

export function formatSPKIFingerprint(fingerprint: string) {
  return fingerprint.match(/.{1,4}/g)?.join(':').toUpperCase() || fingerprint.toUpperCase();
}

// `undefined` for a store that does not parse
function parseServerPins(): Record<string, ServerPin> | undefined {
  try {
    const parsed = JSON.parse(localStorage.getItem(SERVER_PINS_KEY) || '{}');
    if(record(parsed)) return parsed as Record<string, ServerPin>;
    console.error('Could not read the saved server pins', new Error('Not an object'));
  } catch(error) {
    console.error('Could not read the saved server pins', error);
  }
}

export function readServerPins(): Record<string, ServerPin> {
  return parseServerPins() || {};
}

// `false` means no pin can be written: `updateServerPins` refuses such a store
export function canReadServerPins() {
  return !!parseServerPins();
}

// `settle` runs once the lock is held, before `update` looks at anything: a wait for the lock can be long
export function updateServerPins(update: (pins: Record<string, ServerPin>) => void, settle?: () => Promise<unknown>) {
  if(typeof navigator === 'undefined' || !navigator.locks) {
    return Promise.reject(new Error('This browser cannot safely confirm this server'));
  }

  return navigator.locks.request(SERVER_PINS_LOCK, async() => {
    await settle?.();
    const pins = parseServerPins();
    // writing over it would drop every other server's pin
    if(!pins) throw new DOMException('The saved server pins cannot be read', 'DataError');
    update(pins);
    localStorage.setItem(SERVER_PINS_KEY, JSON.stringify(pins));
  });
}

export function getServerPin(host: string) {
  return readServerPins()[host];
}

export function pinMatches(discovered: DiscoveredServer, pin: ServerPin) {
  return pin.host === discovered.pin.host && pin.endpoint === discovered.pin.endpoint &&
    pin.dc_id === discovered.pin.dc_id && pin.key_fingerprint === discovered.pin.key_fingerprint;
}

export function getServerPinState(discovered: DiscoveredServer, pin?: ServerPin) {
  if(!pin) return 'first-use' as const;
  return pinMatches(discovered, pin) ? 'match' as const : 'mismatch' as const;
}

// A saved pin that can't be shown against the server's. It is kept, and nothing connects past it
export class ServerPinError extends Error {
  constructor() {
    super('The saved server pin cannot be read');
  }
}

function canShowPin(pin: ServerPin) {
  return typeof pin.endpoint === 'string' && typeof pin.key_fingerprint === 'string' &&
    /^[a-f0-9]{64}$/i.test(pin.key_fingerprint);
}

// what the browser throws when it can't keep something, as opposed to a request that did not get through
export function isStorageError(error: unknown) {
  return error instanceof DOMException && error.name !== 'AbortError' && error.name !== 'NetworkError';
}

// Teagram's own server presented a key this release does not carry. There is no way to accept it.
export class OwnServerKeyError extends Error {
  readonly expected = OWN_SERVER_KEYS;

  constructor(readonly presented: string) {
    super('Teagram\'s server presented an unexpected key');
  }
}

// The build is at fault here, not the server: it carries no key to check the server's against.
export class OwnServerKeyListError extends Error {
  constructor() {
    super('This build lists no key for Teagram\'s own server');
  }
}

// What a failed check says on any card. Anything else is the caller's to tell
export function serverFailureKey(error: unknown) {
  if(error instanceof OwnServerKeyError) return 'Teagram.Server.OwnKeyMismatch' as const;
  if(error instanceof OwnServerKeyListError) return 'Teagram.Server.LoadFailed' as const;
  if(error instanceof ServerPinError || isStorageError(error)) return 'Teagram.Server.SaveFailed' as const;
}

// `beforePin` resolves once whatever may still supersede the attempt has had its say
export async function resolveServerProfile(
  hostInput: string,
  fetcher?: typeof fetch,
  signal?: AbortSignal,
  beforePin?: () => Promise<unknown>
) {
  const discovered = await fetchServerDiscovery(hostInput, fetcher, signal);
  let pin = getServerPin(discovered.host);
  // Own server: the page checks the key itself, so the pin follows it without a question. This
  // throws for every caller, before a WebSocket to that server can open.
  if(isOwnServerHost(discovered.host)) {
    if(!OWN_SERVER_KEYS.length) throw new OwnServerKeyListError();
    if(!OWN_SERVER_KEYS.includes(discovered.spkiFingerprint)) throw new OwnServerKeyError(discovered.spkiFingerprint);
    if(!pin || !pinMatches(discovered, pin)) {
      await updateServerPins((pins) => {
        // a superseded attempt pins nothing
        signal?.throwIfAborted();
        pins[discovered.host] = discovered.pin;
      }, beforePin);
      pin = discovered.pin;
    }
  } else if(pin && !canShowPin(pin)) {
    throw new ServerPinError();
  }
  return {
    id: getServerProfileId(hostInput, discovered.id),
    server: discovered,
    pin,
    pinState: getServerPinState(discovered, pin)
  };
}

export function writeServerPin(discovered: DiscoveredServer, signal?: AbortSignal, beforePin?: () => Promise<unknown>) {
  if(discovered.pin.host !== discovered.host) {
    return Promise.reject(new Error('The server identity does not match the confirmed host'));
  }

  return updateServerPins((pins) => {
    // a superseded attempt pins nothing
    signal?.throwIfAborted();
    const current = pins[discovered.host];
    if(current && !pinMatches(discovered, current)) {
      throw new Error('This server identity changed. Forget this server before confirming it again.');
    }
    if(!current) pins[discovered.host] = discovered.pin;
  }, beforePin);
}

export async function forgetServer(hostInput: string, profileId: string) {
  if(typeof navigator === 'undefined' || !navigator.locks) {
    throw new Error('This browser cannot safely update server pins');
  }
  const host = normalizeServerHost(hostInput);
  const id = getServerProfileId(host, profileId);
  const {forgetServerData} = await import('./forgetServer');
  return forgetServerData(host, id, updateServerPins, notifyGuestCredentialInvalidation);
}
