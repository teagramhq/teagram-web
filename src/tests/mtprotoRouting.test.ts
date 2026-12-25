import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import {
  assertValidDcId,
  constructTelegramWebSocketUrl,
  resolveMtprotoRoute
} from '@lib/mtproto/dcConfigurator';
import {validateMtprotoTarget} from '@config/mtprotoTarget';

const PRIVATE_ENDPOINT = 'wss://private.example.test:2443/apiws';
const privateTarget = {
  mode: 'private' as const,
  endpoint: PRIVATE_ENDPOINT,
  fingerprint: 'c94b4d28b2d215b8',
  publicKey: '-----BEGIN RSA PUBLIC KEY-----\nAA==\n-----END RSA PUBLIC KEY-----',
  publicKeyHex: {
    modulus: 'a'.repeat(512),
    exponent: '010001'
  },
  routeLock: {
    mode: 'private' as const,
    endpoint: PRIVATE_ENDPOINT,
    transport: 'websocket' as const,
    dcIds: [1, 2, 3, 4, 5] as const,
    connectionTypes: ['client', 'upload', 'download'] as const
  }
};
const embeddedPrivateTarget = validateMtprotoTarget(privateTarget);

class FakeSocket extends EventTarget {
  constructor(
    public dcId: number,
    public url: string,
    public logSuffix: string
  ) {
    super();
  }

  public send(_data: Uint8Array) {}

  public close() {
    this.dispatchEvent(new Event('close'));
  }
}

type PrivateDcConfiguratorModule = typeof import('@lib/mtproto/dcConfigurator');
type PrivateModesModule = typeof import('@config/modes');
type PrivateHttp = typeof import('@lib/mtproto/transports/http').default;
type PrivateTransportController = typeof import('@lib/mtproto/transports/controller').default;
type PrivateTcpObfuscated = typeof import('@lib/mtproto/transports/tcpObfuscated').default;
type PrivateApiManager = typeof import('@lib/appManagers/apiManager').ApiManager;
type PrivateAuthorizer = typeof import('@lib/mtproto/authorizer').Authorizer;
type PrivateAccountController = typeof import('@lib/accounts/accountController').default;
type PrivateSessionStorage = typeof import('@lib/sessionStorage').default;

let privateDcConfigurator: PrivateDcConfiguratorModule;
let privateModes: PrivateModesModule;
let PrivateHTTP: PrivateHttp;
let privateTransportController: PrivateTransportController;
let PrivateTcpObfuscated: PrivateTcpObfuscated;
let privateApiManager: PrivateApiManager;
let PrivateAuthorizer: PrivateAuthorizer;
let PrivateAccountController: PrivateAccountController;
let privateSessionStorage: PrivateSessionStorage;

describe('private MTProto routing', () => {
  it.each([1, 2, 3, 4, 5])('keeps migration DC %s logical', (migrationDcId) => {
    expect(resolveMtprotoRoute({
      target: privateTarget,
      dcId: 1,
      migrationDcId,
      connectionType: 'client',
      transportType: 'websocket'
    })).toMatchObject({dcId: migrationDcId, endpoint: PRIVATE_ENDPOINT});
  });

  it.each([0, 6, 1.5, NaN, Infinity, -1])('rejects invalid migration DC %s before routing', (migrationDcId) => {
    expect(() => resolveMtprotoRoute({
      target: privateTarget,
      dcId: 1,
      migrationDcId,
      connectionType: 'client',
      transportType: 'websocket'
    })).toThrow(/invalid dcId/i);
  });

  it.each(['http', 'https'] as const)('rejects private %s transport selection', (transportType) => {
    expect(() => resolveMtprotoRoute({
      target: privateTarget,
      dcId: 5,
      connectionType: 'download',
      transportType
    })).toThrow(/private.*websocket/i);
  });

  it.each([0, 6, 1.5, NaN, Infinity, -1])('rejects invalid DC %s before routing', (dcId) => {
    expect(() => assertValidDcId(dcId)).toThrow(/invalid dcId/i);
  });

  it.each([
    {...privateTarget, endpoint: 'https://private.example.test/apiws'},
    {...privateTarget, endpoint: 'wss://private.example.test/apiws?http=1'},
    {...privateTarget, endpoint: 'wss://telegram.org/apiws'},
    {...privateTarget, endpoint: ''},
    {...privateTarget, fingerprint: ''},
    {...privateTarget, fingerprint: '0000000000000000'},
    {...privateTarget, publicKey: ''}
  ])('fails closed for inconsistent embedded metadata', (target) => {
    expect(() => resolveMtprotoRoute({
      target,
      dcId: 1,
      connectionType: 'client',
      transportType: 'websocket'
    })).toThrow(/private.*target|endpoint|fingerprint|public key/i);
  });

  it.each([
    {...privateTarget, routeLock: {...privateTarget.routeLock, endpoint: 'wss://other.example.test/apiws'}},
    ({...privateTarget, routeLock: {...privateTarget.routeLock, transport: 'https' as const}} as unknown as typeof privateTarget),
    {...privateTarget, routeLock: {...privateTarget.routeLock, dcIds: [1, 2, 3, 4] as const}}
  ])('fails closed for inconsistent private route-lock metadata', (target) => {
    expect(() => resolveMtprotoRoute({
      target,
      dcId: 1,
      connectionType: 'client',
      transportType: 'websocket'
    })).toThrow(/route.?lock|private.*target|endpoint/i);
  });

  it('keeps ordinary Telegram routing unchanged', () => {
    expect(constructTelegramWebSocketUrl(1, 'client')).toBe('wss://kws1.web.telegram.org/apiws');
  });
});

describe('private embedded target runtime routing', () => {
  const originalUrl = location.href;

  beforeAll(async() => {
    history.replaceState({}, '', '/?test=1&http=1&pfs=1');
    vi.resetModules();
    vi.doMock('@config/mtprotoTarget', () => ({
      MTProtoTarget: embeddedPrivateTarget,
      getMtprotoTarget: () => embeddedPrivateTarget,
      isPrivateMtprotoTarget: () => true,
      validateMtprotoTarget: (target: unknown) => target
    }));
    vi.doMock('@lib/mtproto/transports/websocket', () => ({default: FakeSocket}));

    [privateDcConfigurator, privateModes, {default: PrivateHTTP}, {default: privateTransportController}, {default: PrivateTcpObfuscated}, {ApiManager: privateApiManager}, {Authorizer: PrivateAuthorizer}, {default: PrivateAccountController}, {default: privateSessionStorage}] = await Promise.all([
      import('@lib/mtproto/dcConfigurator'),
      import('@config/modes'),
      import('@lib/mtproto/transports/http'),
      import('@lib/mtproto/transports/controller'),
      import('@lib/mtproto/transports/tcpObfuscated'),
      import('@lib/appManagers/apiManager'),
      import('@lib/mtproto/authorizer'),
      import('@lib/accounts/accountController'),
      import('@lib/sessionStorage')
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    (privateApiManager as any).fillTimeManagerOffsetPromise = undefined;
  });

  afterAll(() => {
    history.replaceState({}, '', originalUrl);
    vi.doUnmock('@config/mtprotoTarget');
    vi.doUnmock('@lib/mtproto/transports/websocket');
    vi.resetModules();
  });

  it('freezes test and HTTP query selectors and skips auth test-mode rewrites', () => {
    expect(privateModes.default.test).toBe(false);
    expect(privateModes.default.http).toBe(false);
    expect(privateModes.default.multipleTransports).toBe(false);
    expect(privateModes.default.transport).toBe('websocket');
    expect(privateModes.default.pfs).toBe(false);
    expect(privateModes.shouldRewriteAuthTestMode(true)).toBe(false);
    expect(privateModes.shouldRewriteAuthTestMode(false)).toBe(false);
  });

  it('keeps private targets off PFS with ?pfs=1 and does not request temporary keys', async() => {
    const permanentAuthKey = {key: new Uint8Array(256), id: new Uint8Array(8)};
    const transport = {destroy: vi.fn()} as any;
    const networker: any = {
      log: vi.fn(),
      sentMessages: {},
      changeTransport: vi.fn(function(this: any, nextTransport: unknown) {
        this.transport = nextTransport;
      })
    };
    const networkerFactory = {getNetworker: vi.fn(() => networker)};
    const authTemp = vi.fn();
    const manager = Object.create(privateApiManager.prototype) as any;
    Object.assign(manager, {
      cachedNetworkers: {websocket: {client: {}, download: {}, upload: {}}},
      gettingNetworkers: {},
      transportType: 'websocket',
      timeManager: {},
      rootScope: {myId: 0, premium: false},
      dcConfigurator: {chosenServers: {}, chooseServer: vi.fn(() => transport)},
      networkerFactory,
      authorizer: {authTemp},
      tempAuthKeys: {},
      getAccountNumber: () => 1,
      getAuthKeyFromHex: vi.fn().mockResolvedValue(permanentAuthKey),
      createLogger: () => Object.assign(vi.fn(), {error: vi.fn(), warn: vi.fn()}),
      setOnDrainIfNeeded: vi.fn(),
      log: Object.assign(vi.fn(), {error: vi.fn()})
    });
    const getTempAuthKeys = vi.spyOn(manager, 'getTempAuthKeys');
    (privateApiManager as any).fillTimeManagerOffsetPromise = undefined;
    vi.spyOn(PrivateAccountController, 'get').mockResolvedValue({
      dc1_auth_key: 'aa'.repeat(256),
      dc1_server_salt: '11'.repeat(8)
    } as any);
    vi.spyOn(privateSessionStorage, 'get').mockResolvedValue(undefined as any);
    // getNetworker does not await this write: unmocked, it opens IndexedDB and logs after the file has ended
    vi.spyOn(PrivateAccountController, 'update').mockResolvedValue(undefined as any);

    await expect(manager.getNetworker(1)).resolves.toBe(networker);

    expect(privateModes.default.pfs).toBe(false);
    expect(networkerFactory.getNetworker).toHaveBeenCalledWith(expect.objectContaining({
      permAuthKey: permanentAuthKey,
      authKey: permanentAuthKey,
      tempAuthKeys: undefined
    }));
    expect(getTempAuthKeys).not.toHaveBeenCalled();
    expect(authTemp).not.toHaveBeenCalled();
  });

  it('does not let a private target create temporary auth even if PFS is forced on', async() => {
    const previousPfs = privateModes.default.pfs;
    privateModes.default.pfs = true;
    const authorizer = Object.create(PrivateAuthorizer.prototype) as any;
    const sendReqPQ = vi.spyOn(authorizer, 'sendReqPQ').mockResolvedValue({} as any);

    try {
      await expect(authorizer.authTemp(1, false, new FakeSocket(1, PRIVATE_ENDPOINT, 'test') as any, 86400))
      .rejects.toThrow(/private|disabled/i);
      expect(sendReqPQ).not.toHaveBeenCalled();
    } finally {
      privateModes.default.pfs = previousPfs;
    }
  });

  it.each(
    [1, 2, 3, 4, 5].flatMap((dcId) =>
      (['client', 'upload', 'download'] as const).flatMap((connectionType) =>
        [false, true].flatMap((premium) =>
          [[dcId, connectionType, premium] as const]
        )
      )
    )
  )('uses the embedded WSS endpoint for %s in %s (premium=%s)', (dcId, connectionType, premium) => {
    const configurator = new privateDcConfigurator.DcConfigurator();
    const transport = configurator.chooseServer(dcId, connectionType, 'websocket', false, premium);
    const transportUrl = (transport as unknown as {url: string}).url;

    expect({route: privateDcConfigurator.constructTelegramWebSocketUrl(dcId, connectionType, premium), transport: transportUrl}).toEqual({
      route: PRIVATE_ENDPOINT,
      transport: PRIVATE_ENDPOINT
    });

    transport.destroy();
  });

  it.each(['http', 'https'] as const)('rejects private %s through the real server selector', (transportType) => {
    expect(() => new privateDcConfigurator.DcConfigurator().chooseServer(1, 'client', transportType, false)).toThrow(/private.*websocket/i);
  });

  it('does not probe HTTP or WebSocket transports in private mode', async() => {
    await expect(privateTransportController.pingTransports()).resolves.toEqual({https: false, websocket: true});
    await expect(privateTransportController.waitForWebSocket()).resolves.toBeUndefined();
    expect(() => new PrivateHTTP(1, 'https://telegram.org/apiw1', '')).toThrow(/private.*HTTP/i);
  });

  it('keeps the private endpoint immutable in the real TCP dialer', () => {
    const transport = new PrivateTcpObfuscated(FakeSocket as any, 1, PRIVATE_ENDPOINT, '', 3000);

    expect(() => transport.changeUrl('wss://other.example.test/apiws')).toThrow(/endpoint is immutable/i);
    transport.destroy();
  });
});
