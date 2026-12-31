import {beforeAll, describe, expect, it, vi} from 'vitest';
import {webcrypto} from 'node:crypto';
import {TELEGRAM_BOT_API_ORIGIN} from '@config/telegramBotApi';
import {
  ACTIVE_SERVER_ID_KEY,
  DISCOVERY_MAX_BYTES,
  DISCOVERY_TIMEOUT_MS,
  SERVER_CHOICE_KEY,
  SERVER_PINS_KEY,
  SERVER_TARGET_KEY,
  cleanServerHost,
  fetchServerDiscovery,
  formatServerKeyId,
  getSavedServerTarget,
  getSavedServerChoice,
  getServerConnectSources,
  getServerProfileId,
  getServerPinState,
  isServerSelectionOrigin,
  normalizeServerHost,
  pinMatches,
  resolveServerProfile,
  shouldPromptForServerSelection,
  storeSavedServerTarget,
  validateDiscoveryDocument
} from '@config/serverSelection';

vi.stubGlobal('crypto', webcrypto);

// the generated key below stands in for the one Teagram's server holds
const ownServerKeys = vi.hoisted((): string[] => []);
vi.mock('@config/ownServerKeys', () => ({OWN_SERVER_KEYS: ownServerKeys}));

let document: any;

beforeAll(async() => {
  const pair = await crypto.subtle.generateKey({
    name: 'RSA-OAEP',
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256'
  }, true, ['encrypt', 'decrypt']);
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', spki));
  ownServerKeys.push([...digest].map((byte) => byte.toString(16).padStart(2, '0')).join(''));
  document = {
    version: 1,
    mtproto: {
      endpoint: 'demo.example:2443',
      dc_id: 2,
      rsa_spki: btoa(String.fromCharCode(...spki))
    },
    websocket: {endpoint: 'wss://demo.example/apiws'}
  };
});

describe('custom server discovery', () => {
  it('formats the SPKI fingerprint as the server key_id', () => {
    expect(formatServerKeyId('30863C14188A34A4286DE6DA8E801EE5DC56AE7EB6388FE3E268C2A4CDD92684'))
    .toBe('3086-3c14-188a-34a4-286d-e6da-8e80-1ee5-dc56-ae7e-b638-8fe3-e268-c2a4-cdd9-2684');
  });

  it('only prompts on the public multi-server origin and narrows connections to the active server', () => {
    expect(isServerSelectionOrigin('web.teagram.io')).toBe(true);
    expect(isServerSelectionOrigin('teagram.tailaa4918.ts.net')).toBe(false);
    expect(shouldPromptForServerSelection('web.teagram.io')).toBe(true);
    expect(shouldPromptForServerSelection('web.teagram.io', 'second-server.example')).toBe(false);
    expect(shouldPromptForServerSelection('teagram.tailaa4918.ts.net')).toBe(false);
    const defaultBootstrapSources = getServerConnectSources('web.teagram.io');
    expect(defaultBootstrapSources).toContain('https://server.teagram.io');
    expect(defaultBootstrapSources).toContain(TELEGRAM_BOT_API_ORIGIN);
    expect(defaultBootstrapSources).toContain('wss:');
    expect(defaultBootstrapSources).not.toContain('wss://web.teagram.io');
    expect(getServerConnectSources('demo.example')).toContain('wss://demo.example');
    expect(getServerConnectSources('demo.example', {
      mode: 'private',
      endpoint: 'wss://demo.example:2443/apiws'
    } as any)).toEqual([
      '\u0027self\u0027',
      'https://demo.example',
      'wss://demo.example:2443/apiws',
      'https://api.telegram.org'
    ]);
  });

  it('uses the default profile only for the exact default server host', () => {
    const discoveredId = 'custom-' + 'a'.repeat(64);

    expect(getServerProfileId('web.teagram.io', discoveredId)).toBe('default');
    expect(getServerProfileId('WEB.teagram.io', discoveredId)).toBe(discoveredId);
    expect(getServerProfileId('web.teagram.io.', discoveredId)).toBe(discoveredId);
    expect(getServerProfileId('server.teagram.io', discoveredId)).toBe(discoveredId);
    expect(getServerProfileId('web.teagram.io:443', discoveredId)).toBe(discoveredId);
    expect(() => getServerProfileId('chat.example')).toThrow(/discovered server ID/);
  });

  it('keeps the server field empty until a visitor saves a choice', () => {
    localStorage.removeItem(SERVER_CHOICE_KEY);
    expect(getSavedServerChoice()).toBeUndefined();

    localStorage.setItem(SERVER_CHOICE_KEY, 'second-server.example');
    expect(getSavedServerChoice()).toBe('second-server.example');
  });

  it('normalizes hosts to lower-case ASCII and removes a trailing dot', () => {
    expect(normalizeServerHost('BÜCHER.Example.')).toBe('xn--bcher-kva.example');
  });

  it('keeps a valid discovery port as part of the server profile address', () => {
    expect(normalizeServerHost('BÜCHER.Example.:08443')).toBe('xn--bcher-kva.example:8443');
  });

  it('gives a port-specific custom server its own profile identity', async() => {
    const withoutPort = await validateDiscoveryDocument('demo.example', document);
    const withPort = await validateDiscoveryDocument('demo.example:8443', document);

    expect(withPort.host).toBe('demo.example:8443');
    expect(withPort.id).not.toBe(withoutPort.id);
  });

  it('silently cleans a URL-like server address before validation', () => {
    expect(cleanServerHost('  HTTPS://Example.COM./  ')).toBe('example.com');
  });

  it.each([
    'https://demo.example',
    'user@demo.example',
    'demo.example/path',
    'demo.example?x=1',
    'demo.example#fragment',
    'chat.example:',
    'chat.example:0',
    'chat.example:65536',
    'a:b:c',
    '[::1]:443',
    'telegram.org',
    'chat.telegram.org'
  ])('rejects an unsafe entered host: %s', (host) => {
    expect(() => normalizeServerHost(host)).toThrow();
  });

  it('validates the version, endpoint host, TLS scheme, and 2048-bit key', async() => {
    await expect(validateDiscoveryDocument('demo.example', document)).resolves.toMatchObject({
      host: 'demo.example',
      pin: {host: 'demo.example', endpoint: 'wss://demo.example/apiws', dc_id: 2}
    });
    await expect(validateDiscoveryDocument('demo.example', {...document, version: 2})).rejects.toThrow(/unsupported/);
    await expect(validateDiscoveryDocument('demo.example', {
      ...document,
      websocket: {endpoint: 'ws://demo.example/apiws'}
    })).rejects.toThrow(/invalid WebSocket endpoint/);
    await expect(validateDiscoveryDocument('demo.example', {
      ...document,
      websocket: {endpoint: 'wss://user@demo.example/apiws'}
    })).rejects.toThrow(/invalid WebSocket endpoint/);
    await expect(validateDiscoveryDocument('demo.example', {
      ...document,
      websocket: {endpoint: 'wss://evil.example/apiws'}
    })).rejects.toThrow(/does not match/);
    await expect(validateDiscoveryDocument('demo.example', {
      ...document,
      websocket: {endpoint: 'wss://telegram.org/apiws'}
    })).rejects.toThrow(/invalid WebSocket endpoint/);
    await expect(validateDiscoveryDocument('telegram.org', document)).rejects.toThrow(/not allowed/);

    const smallPair = await crypto.subtle.generateKey({
      name: 'RSA-OAEP',
      modulusLength: 1024,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256'
    }, true, ['encrypt', 'decrypt']);
    const smallKey = new Uint8Array(await crypto.subtle.exportKey('spki', smallPair.publicKey));
    await expect(validateDiscoveryDocument('demo.example', {
      ...document,
      mtproto: {...document.mtproto, rsa_spki: btoa(String.fromCharCode(...smallKey))}
    })).rejects.toThrow(/RSA-2048/);

    const wrongExponentPair = await crypto.subtle.generateKey({
      name: 'RSA-OAEP',
      modulusLength: 2048,
      publicExponent: new Uint8Array([3]),
      hash: 'SHA-256'
    }, true, ['encrypt', 'decrypt']);
    const wrongExponentKey = new Uint8Array(await crypto.subtle.exportKey('spki', wrongExponentPair.publicKey));
    await expect(validateDiscoveryDocument('demo.example', {
      ...document,
      mtproto: {...document.mtproto, rsa_spki: btoa(String.fromCharCode(...wrongExponentKey))}
    })).rejects.toThrow(/exponent 65537/);
  });

  it('enables guest sign-up only for the literal discovery boolean true', async() => {
    const values: Array<[Record<string, unknown>, boolean]> = [
      [{demo: {guest_sign_up: true}}, true],
      [{demo: {guest_sign_up: false}}, false],
      [{demo: {guest_sign_up: 'true'}}, false],
      [{demo: {guest_sign_up: 1}}, false],
      [{demo: {guest_sign_up: null}}, false],
      [{demo: {}}, false],
      [{demo: null}, false],
      [{demo: 'guest sign-up'}, false],
      [{}, false]
    ];

    for(const [extra, expected] of values) {
      const discovered = await validateDiscoveryDocument('demo.example', {...document, ...extra});
      expect(discovered.guestSignUpEnabled).toBe(expected);
    }
  });

  it('preserves the opaque demo wipe generation only when discovery provides a string', async() => {
    await expect(validateDiscoveryDocument('demo.example', {
      ...document,
      demo: {wipe_generation: 'week-42'}
    })).resolves.toMatchObject({wipeGeneration: 'week-42'});
    await expect(validateDiscoveryDocument('demo.example', document)).resolves.toMatchObject({wipeGeneration: undefined});
    await expect(validateDiscoveryDocument('demo.example', {
      ...document,
      demo: {wipe_generation: 42}
    })).resolves.toMatchObject({wipeGeneration: undefined});
  });

  it('fetches directly with redirect rejection and no credentials, and bounds response bytes', async() => {
    const fetcher = vi.fn(async(_url: string, _options: RequestInit) => new Response(JSON.stringify(document)));
    await fetchServerDiscovery('demo.example', fetcher as any);
    expect(fetcher).toHaveBeenCalledWith(
      'https://demo.example/.well-known/teagramd/client',
      expect.objectContaining({redirect: 'error', credentials: 'omit'})
    );

    const redirectFetcher = vi.fn(async() => { throw new TypeError('redirect rejected'); });
    await expect(fetchServerDiscovery('demo.example', redirectFetcher as any)).rejects.toThrow('redirect rejected');

    const oversized = new Response(new Uint8Array(DISCOVERY_MAX_BYTES + 1));
    await expect(fetchServerDiscovery('demo.example', vi.fn(async() => oversized) as any)).rejects.toThrow(/too large/);
  });

  it('resolves the existing default profile from the server discovery host', async() => {
    const advertisedDocument = {
      ...document,
      mtproto: {...document.mtproto, endpoint: 'server.teagram.io:443'},
      websocket: {endpoint: 'wss://server.teagram.io/apiws'},
      turnstile: {site_key: 'production-site-key'},
      demo: {guest_sign_up: true}
    };
    const fetcher = vi.fn(async(_url: string, _options: RequestInit) => new Response(JSON.stringify(advertisedDocument)));
    const previousState = {
      choice: localStorage.getItem(SERVER_CHOICE_KEY),
      activeId: localStorage.getItem(ACTIVE_SERVER_ID_KEY),
      target: localStorage.getItem(SERVER_TARGET_KEY),
      pins: localStorage.getItem(SERVER_PINS_KEY)
    };

    try {
      localStorage.removeItem(SERVER_CHOICE_KEY);
      localStorage.removeItem(ACTIVE_SERVER_ID_KEY);
      localStorage.removeItem(SERVER_TARGET_KEY);
      localStorage.removeItem(SERVER_PINS_KEY);

      Object.defineProperty(navigator, 'locks', {
        configurable: true,
        value: {request: (_name: string, run: () => unknown) => Promise.resolve(run())}
      });
      const freshProfile = await resolveServerProfile('web.teagram.io', fetcher as any);
      expect(freshProfile.id).toBe('default');
      // Teagram's own server is pinned without a question
      expect(freshProfile.pinState).toBe('match');
      expect(fetcher).toHaveBeenNthCalledWith(
        1,
        'https://server.teagram.io/.well-known/teagramd/client',
        expect.objectContaining({credentials: 'omit', redirect: 'error'})
      );

      const savedServer = await validateDiscoveryDocument('web.teagram.io', advertisedDocument);
      localStorage.setItem(SERVER_CHOICE_KEY, 'web.teagram.io');
      localStorage.setItem(ACTIVE_SERVER_ID_KEY, 'default');
      storeSavedServerTarget(savedServer);
      localStorage.setItem(SERVER_PINS_KEY, JSON.stringify({'web.teagram.io': savedServer.pin}));
      const savedTarget = localStorage.getItem(SERVER_TARGET_KEY);
      const savedPins = localStorage.getItem(SERVER_PINS_KEY);

      const profile = await resolveServerProfile('web.teagram.io', fetcher as any);

      expect(fetcher).toHaveBeenNthCalledWith(
        2,
        'https://server.teagram.io/.well-known/teagramd/client',
        expect.objectContaining({credentials: 'omit', redirect: 'error'})
      );
      expect(profile.id).toBe('default');
      expect(profile.pinState).toBe('match');
      expect(profile.server.target).toMatchObject({endpoint: 'wss://server.teagram.io/apiws'});
      expect(profile.server.turnstileSiteKey).toBe('production-site-key');
      expect(profile.server.guestSignUpEnabled).toBe(true);
      expect(getServerConnectSources('web.teagram.io', profile.server.target)).toEqual([
        '\u0027self\u0027',
        ...(new URL('https://web.teagram.io').origin !== location.origin ? ['https://web.teagram.io'] : []),
        'wss://server.teagram.io/apiws',
        'https://api.telegram.org'
      ]);
      expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe('web.teagram.io');
      expect(localStorage.getItem(ACTIVE_SERVER_ID_KEY)).toBe('default');
      expect(localStorage.getItem(SERVER_TARGET_KEY)).toBe(savedTarget);
      expect(localStorage.getItem(SERVER_PINS_KEY)).toBe(savedPins);
      expect(getSavedServerTarget('web.teagram.io')?.target).toMatchObject({endpoint: 'wss://server.teagram.io/apiws'});

      localStorage.setItem(SERVER_PINS_KEY, JSON.stringify({
        'web.teagram.io': {...profile.server.pin, endpoint: 'wss://old.server.teagram.io/apiws'}
      }));
      await expect(resolveServerProfile('web.teagram.io', fetcher as any)).resolves.toMatchObject({pinState: 'match'});
      expect(localStorage.getItem(SERVER_PINS_KEY)).toBe(savedPins);
      expect(fetcher.mock.calls.map(([url]) => url)).toEqual(Array(3).fill('https://server.teagram.io/.well-known/teagramd/client'));

      const tailnetDocument = {
        ...advertisedDocument,
        websocket: {endpoint: 'wss://teagram.tailaa4918.ts.net/apiws'}
      };
      await expect(resolveServerProfile('web.teagram.io', vi.fn(async() => new Response(JSON.stringify(tailnetDocument))) as any))
      .rejects.toThrow(/WebSocket endpoint host does not match/);
    } finally {
      delete (navigator as any).locks;
      const restore = (key: string, value: string | null) => {
        if(value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      };
      restore(SERVER_CHOICE_KEY, previousState.choice);
      restore(ACTIVE_SERVER_ID_KEY, previousState.activeId);
      restore(SERVER_TARGET_KEY, previousState.target);
      restore(SERVER_PINS_KEY, previousState.pins);
    }
  });

  it('does not fall back to the web host when default-server discovery fails', async() => {
    const fetcher = vi.fn(async() => { throw new TypeError('network down'); });
    await expect(resolveServerProfile('web.teagram.io', fetcher as any)).rejects.toThrow('network down');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(
      'https://server.teagram.io/.well-known/teagramd/client',
      expect.objectContaining({credentials: 'omit', redirect: 'error'})
    );
  });

  it('aborts a stalled discovery request after the timeout', async() => {
    vi.useFakeTimers();
    let aborted = false;
    try {
      const fetcher = vi.fn((_url: string, options: RequestInit) => new Promise<Response>((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new DOMException('Aborted', 'AbortError'));
        });
      }));
      const request = fetchServerDiscovery('demo.example', fetcher as any).catch((error) => error);

      await vi.advanceTimersByTimeAsync(DISCOVERY_TIMEOUT_MS);
      await expect(request).resolves.toMatchObject({reason: {name: 'AbortError'}});
      expect(aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses changed pin fields without an override path', async() => {
    const discovered = await validateDiscoveryDocument('demo.example', document);
    expect(getServerPinState(discovered)).toBe('first-use');
    expect(getServerPinState(discovered, discovered.pin)).toBe('match');
    expect(pinMatches(discovered, discovered.pin)).toBe(true);
    const mismatch = {...discovered.pin, key_fingerprint: '0'.repeat(64)};
    expect(pinMatches(discovered, mismatch)).toBe(false);
    expect(getServerPinState(discovered, mismatch)).toBe('mismatch');
    expect(pinMatches(discovered, {...discovered.pin, endpoint: 'wss://demo.example/new'})).toBe(false);
    expect(pinMatches(discovered, {...discovered.pin, dc_id: 3})).toBe(false);
  });
});
