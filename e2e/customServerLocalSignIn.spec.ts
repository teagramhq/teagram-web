import {createPublicKey, randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {request as httpRequest, type IncomingMessage, type ServerResponse} from 'node:http';
import type {Duplex} from 'node:stream';
import {createServer, request as httpsRequest} from 'node:https';
import {chromium, expect, test, type BrowserContext, type Page, type TestInfo} from '@playwright/test';
import {WebSocket, WebSocketServer} from 'ws';
import {waitForAppSignInCard} from './appSignInCard';
import {createObfuscatedReader, getAuthKeyId, isKeyExchangeStart} from './obfuscatedSocket';
import {captureWorkerTarget, countAccountWorkers, readWorkerTarget} from './workerTarget';
import {createPhaseTracker, type PhaseDiagnostic} from './customServerPhaseTracker';
import {
  clickWithPrivateAuthDiagnostics,
  type DiscoveryDiagnostic,
  type PrivateAuthDiagnosticScenario
} from './privateAuthDiagnostics';
import {setupRegistrationMocks} from './registrationMocks';

const SERVER_HOST = 'second-server.example.test';
const CROSS_SERVER_HOST = 'cross-server.example.test';
const CANCEL_SERVER_HOST = 'cancel-server.example.test';
const APP_HOST = 'web.teagram.io';
const DEFAULT_DISCOVERY_HOST = 'server.teagram.io';
const SERVER_WSS_ENDPOINT = `wss://${SERVER_HOST}/apiws`;
const SERVER_USER = process.env.TEAGRAM_CUSTOM_SERVER_TEST_USER || 'custom_server_user';
const SERVER_USER_TWO = process.env.TEAGRAM_CUSTOM_SERVER_TEST_USER_TWO || 'custom_server_user_two';
const SERVER_PASSWORD = process.env.TEAGRAM_CUSTOM_SERVER_TEST_PASSWORD || 'Teagram-Test-Password-123!';

const TEXT_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz-._:';

function encodeHostedInviteFragment(host: string, secret: string) {
  let hostValue = BigInt(0);
  for(const character of host) hostValue = hostValue * BigInt(40) + BigInt(TEXT_ALPHABET.indexOf(character) + 1);
  const hostBytes: number[] = [];
  while(hostValue > BigInt(0)) {
    hostBytes.unshift(Number(hostValue & BigInt(255)));
    hostValue >>= BigInt(8);
  }
  const payload = Buffer.from([0x65, hostBytes.length, ...hostBytes, ...Buffer.from(secret, 'hex')]);
  return `#~${payload.toString('base64url')}`;
}

function issueRegistrationInvite(handle: string) {
  const runnerTemp = process.env.RUNNER_TEMP;
  if(!runnerTemp) throw new Error('the disposable Teagram server binary is unavailable');
  const secret = execFileSync(resolve(runnerTemp, 'teagramd'), ['invite', 'issue', handle], {encoding: 'utf8'}).trim();
  if(!/^[\da-f]{64}$/i.test(secret)) throw new Error('the disposable Teagram server returned an invalid invite');
  return secret;
}

async function installHostedInviteAuthCallRecorder(context: BrowserContext) {
  await context.addInitScript(() => {
    Object.defineProperty(window, 'apiManagerProxy', {
      configurable: true,
      set(proxy: any) {
        delete (window as any).apiManagerProxy;
        (window as any).apiManagerProxy = proxy;
        const invoke = proxy.invoke.bind(proxy);
        const calls: Array<{method: string, params?: Record<string, unknown>}> =
          ((window as any).__hostedInviteAuthCalls = []);
        proxy.invoke = (type: string, payload: any, ...args: any[]) => {
          if(type === 'manager' && payload?.name === 'apiManager' && payload.method === 'invokeApi') {
            const [method, params] = payload.args;
            if(typeof method === 'string' && method.startsWith('auth.')) calls.push({method, params});
          }
          return invoke(type, payload, ...args);
        };
      }
    });
  });
}

// Everything an invite code could leave the page through: what is sent over HTTP, what the app hands its
// workers, the console, the history and the stored data. Returns where either encoding of it turned up.
async function watchInviteLeaks(page: Page, encodings: string[]) {
  const sent: string[] = [];
  const logged: Array<Promise<string>> = [];
  const context = page.context();
  context.on('request', (request) => {
    sent.push(`${request.url()}\n${JSON.stringify(request.headers())}\n${request.postData() || ''}`);
  });
  context.on('console', (message) => {
    logged.push(Promise.all(message.args().map((arg) => arg.jsonValue().then((value) => JSON.stringify(value), () => '')))
    .then((values) => [message.text(), ...values].join(' ')));
  });
  await context.addInitScript(() => {
    const seen = {calls: [] as string[], history: [] as string[], storage: [] as string[]};
    (window as any).__inviteLeaks = seen;
    const text = (value: unknown) => JSON.stringify(value, (_key, item) => typeof(item) === 'bigint' ? String(item) : item) || '';
    for(const name of ['pushState', 'replaceState'] as const) {
      const native = history[name].bind(history);
      history[name] = (state: unknown, unused: string, url?: string | URL | null) => {
        seen.history.push(`${text(state)} ${url ?? ''}`);
        native(state, unused, url);
      };
    }
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function(this: Storage, key: string, value: string) {
      seen.storage.push(`${key} ${value}`);
      setItem.call(this, key, value);
    };
    // the recorder installed before this one still gets the proxy
    const earlier = Object.getOwnPropertyDescriptor(window, 'apiManagerProxy')?.set;
    Object.defineProperty(window, 'apiManagerProxy', {
      configurable: true,
      set(proxy: any) {
        delete (window as any).apiManagerProxy;
        if(earlier) earlier.call(window, proxy);
        else (window as any).apiManagerProxy = proxy;
        const invoke = proxy.invoke.bind(proxy);
        proxy.invoke = (type: string, payload: any, ...args: any[]) => {
          // the one place the code belongs
          const signIn = type === 'manager' && payload?.method === 'invokeApi' && payload.args[0] === 'auth.signIn';
          seen.calls.push(text(signIn ? {...payload, args: [payload.args[0], {...payload.args[1], phone_code: undefined}]} : payload));
          return invoke(type, payload, ...args);
        };
      }
    });
  });

  return async() => {
    const kept = await page.evaluate(async() => {
      const read = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const stored = [JSON.stringify({...localStorage}), JSON.stringify({...sessionStorage})];
      for(const {name} of await indexedDB.databases()) {
        const database = await read(indexedDB.open(name!));
        for(const store of Array.from(database.objectStoreNames)) {
          const objects = database.transaction(store).objectStore(store);
          const [keys, values] = await Promise.all([read(objects.getAllKeys()), read(objects.getAll())]);
          stored.push(JSON.stringify([keys, values], (_key, item) => typeof(item) === 'bigint' ? String(item) : item));
        }
        database.close();
      }
      const seen = (window as any).__inviteLeaks as {calls: string[], history: string[], storage: string[]};
      return {
        calls: seen.calls,
        history: [...seen.history, location.href, JSON.stringify(history.state), ...(window as any).navigation.entries().map((entry: any) => entry.url)],
        storage: [...seen.storage, ...stored]
      };
    });
    const places = {requests: sent, console: await Promise.all(logged), ...kept};
    // a recorder that saw nothing would prove nothing
    for(const [place, texts] of Object.entries(places)) expect(texts.length, place).toBeGreaterThan(0);
    return Object.entries(places)
    .filter(([, texts]) => texts.some((text) => encodings.some((code) => text.toLowerCase().includes(code.toLowerCase()))))
    .map(([place]) => place);
  };
}

function deleteUnboundCustomServerAuthKeys() {
  const databaseUrl = process.env.TG_POSTGRES_DSN;
  if(process.env.CI !== 'true' || !databaseUrl) {
    throw new Error('auth-key deletion requires the disposable CI Postgres fixture');
  }

  const target = new URL(databaseUrl);
  if(!['localhost', '127.0.0.1', '::1'].includes(target.hostname) || target.pathname !== '/teagram') {
    throw new Error('auth-key deletion requires the local teagram CI database');
  }

  const sql = `
    WITH deleted AS (
      DELETE FROM public.auth_keys
      WHERE user_id IS NULL
        AND pending_user_id = (
          SELECT id FROM public.users WHERE username = lower(:'server_user')
        )
      RETURNING 1
    )
    SELECT count(*) FROM deleted;
  `;
  const deletedCount = execFileSync('psql', [
    '-X',
    '-q',
    '-t',
    '-A',
    '-v',
    'ON_ERROR_STOP=1',
    '-v',
    `server_user=${SERVER_USER}`,
    databaseUrl
  ], {encoding: 'utf8', input: sql}).trim();
  const count = Number(deletedCount);
  if(!Number.isSafeInteger(count) || count < 1) {
    throw new Error(`expected to delete an unbound auth key, got ${deletedCount || 'no count'}`);
  }
  return count;
}

function trackTlsServerSockets(server: ReturnType<typeof createServer>) {
  const sockets = new Map<Duplex, 'https' | 'websocket'>();
  const track = (socket: Duplex, kind: 'https' | 'websocket') => {
    sockets.set(socket, kind);
    socket.once('close', () => sockets.delete(socket));
  };
  server.on('connection', (socket) => {
    track(socket, 'https');
  });
  return {
    markUpgrade(socket: Duplex) {
      track(socket, 'websocket');
    },
    async closeAll() {
      const closing = [...sockets.keys()].map((socket) => new Promise<void>((resolve) => {
        socket.once('close', resolve);
        socket.destroy();
      }));
      await Promise.all(closing);
    },
    snapshot() {
      return {
        https: [...sockets.values()].filter((kind) => kind === 'https').length,
        websocket: [...sockets.values()].filter((kind) => kind === 'websocket').length
      };
    }
  };
}

// The worker is shared by every tab of the origin, so a tab that keeps its own server
// can be controlled by another server's worker: `activeServerId` is the tab's own server.
async function waitForServiceWorkerServerId(page: Page, serverId: string, activeServerId = serverId) {
  await page.waitForFunction(({expectedServerId, expectedActiveServerId}) => {
    const scriptUrl = navigator.serviceWorker.controller?.scriptURL;
    return (window as any).__TEAGRAM_ACTIVE_SERVER_ID__ === expectedActiveServerId && !!scriptUrl &&
      new URL(scriptUrl).searchParams.get('__tg_server') === expectedServerId;
  }, {expectedServerId: serverId, expectedActiveServerId: activeServerId}, {timeout: 30_000});
}

async function closeTlsServer(
  server: ReturnType<typeof createServer>,
  socketTracker?: ReturnType<typeof trackTlsServerSockets>,
  reportListenerClose?: (stage: 'pending' | 'completed') => void
) {
  let listenerClose: Promise<void> | undefined;
  if(server.listening) {
    listenerClose = new Promise<void>((resolve, reject) => {
      server.close((error) => {
        reportListenerClose?.('completed');
        if(error) reject(error);
        else resolve();
      });
    });
    reportListenerClose?.('pending');
  }
  server.closeAllConnections();
  const shutdownResults = await Promise.allSettled([
    listenerClose || Promise.resolve(),
    socketTracker?.closeAll() || Promise.resolve()
  ]);
  const shutdownError = shutdownResults.find((result) => result.status === 'rejected');
  if(shutdownError?.status === 'rejected') throw shutdownError.reason;
}

async function cleanupTlsTestFixture(
  destroyClient: () => void,
  closeTask: Promise<void>,
  temporaryDirectory: string
) {
  try {
    destroyClient();
    await closeTask;
  } finally {
    rmSync(temporaryDirectory, {recursive: true, force: true});
  }
}

async function withTlsTestDirectory<T>(prefix: string, action: (directory: string) => Promise<T>) {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), prefix));
  try {
    return await action(temporaryDirectory);
  } finally {
    rmSync(temporaryDirectory, {recursive: true, force: true});
  }
}

function throwTlsTestErrors(testError: unknown, cleanupError: unknown) {
  if(testError !== undefined && cleanupError !== undefined) {
    throw Object.assign(new Error('TLS fixture test and cleanup failed'), {
      cause: testError,
      errors: [testError, cleanupError]
    });
  }
  if(testError !== undefined) throw testError;
  if(cleanupError !== undefined) throw cleanupError;
}

function holdTlsResponseOpen(response: ServerResponse) {
  response.writeHead(200, {'content-type': 'text/plain'});
  response.flushHeaders();
}

function getTlsConnectionCount(server: ReturnType<typeof createServer>) {
  return new Promise<number>((resolve, reject) => {
    server.getConnections((error, count) => error ? reject(error) : resolve(count));
  });
}

function hasOnlyConnectionResetErrors(errors: Error[]) {
  return errors.every((error) => (error as Error & {code?: string}).code === 'ECONNRESET');
}

function createTlsFixtureCredentials(directory: string, hostnames: string[]) {
  const privateKeyPath = join(directory, 'server-key.pem');
  const certificatePath = join(directory, 'server-cert.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', privateKeyPath,
    '-out', certificatePath,
    '-days', '1',
    '-subj', `/CN=${hostnames[0]}`,
    '-addext', `subjectAltName=${hostnames.map((hostname) => `DNS:${hostname}`).join(',')}`
  ]);
  return {privateKeyPath, certificatePath};
}

async function startLocalTlsProxy(options: {
  directoryPrefix: string,
  hostnames: string[],
  port: number,
  requestHandler?: (request: IncomingMessage, response: ServerResponse) => void,
  upgradeHandler: (request: IncomingMessage, socket: Duplex, head: Buffer, webSocketServer: WebSocketServer) => void
}) {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), options.directoryPrefix));
  let server: ReturnType<typeof createServer> | undefined;
  let socketTracker: ReturnType<typeof trackTlsServerSockets> | undefined;
  const webSocketServer = new WebSocketServer({noServer: true});
  let closeTask: Promise<void> | undefined;
  const close = () => {
    if(closeTask) return closeTask;
    closeTask = (async() => {
      try {
        for(const client of webSocketServer.clients) client.terminate();
        await new Promise<void>((resolveClose, reject) => {
          webSocketServer.close((error) => error ? reject(error) : resolveClose());
        });
      } finally {
        try {
          if(server?.listening) await closeTlsServer(server, socketTracker);
        } finally {
          rmSync(temporaryDirectory, {recursive: true, force: true});
        }
      }
    })();
    return closeTask;
  };

  try {
    const credentials = createTlsFixtureCredentials(temporaryDirectory, options.hostnames);
    server = createServer({
      key: readFileSync(credentials.privateKeyPath),
      cert: readFileSync(credentials.certificatePath)
    }, options.requestHandler);
    socketTracker = trackTlsServerSockets(server);
    server.on('upgrade', (request, socket, head) => {
      socketTracker!.markUpgrade(socket);
      options.upgradeHandler(request, socket, head, webSocketServer);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server!.listen(options.port, '127.0.0.1', resolve);
    });
    return {webSocketServer, close};
  } catch(error) {
    try {
      await close();
    } catch(cleanupError) {
      throwTlsTestErrors(error, cleanupError);
    }
    throw error;
  }
}

function readDeploymentCsp() {
  const securityHeaders = readFileSync(resolve('deploy/teagram-web/security-headers.conf'), 'utf8');
  const edgeCsp = securityHeaders.match(/add_header Content-Security-Policy "([^"]+)" always;/)?.[1];
  if(!edgeCsp) throw new Error('deployment CSP is missing from deploy/teagram-web/security-headers.conf');
  return edgeCsp;
}

async function startTeagramEdgeProxy(options: {
  appPort: number,
  appProxyHost: string,
  appProxyHosts: string[],
  cspForAppResponse: (url: URL) => boolean,
  directoryPrefix: string,
  hostnames: string[],
  onDiscovery: (host: string, url: URL, response: ServerResponse) => boolean,
  onUpgrade: (request: IncomingMessage, socket: Duplex, head: Buffer, webSocketServer: WebSocketServer) => void
}) {
  const edgeCsp = readDeploymentCsp();
  const fixture = await startLocalTlsProxy({
    directoryPrefix: options.directoryPrefix,
    hostnames: options.hostnames,
    port: 18443,
    requestHandler: (request, response) => {
      const host = (request.headers.host || '').replace(/:\d+$/, '');
      const url = new URL(request.url || '/', `https://${host}`);
      if(url.pathname === '/.well-known/teagramd/client' && options.onDiscovery(host, url, response)) return;
      if(!options.appProxyHosts.includes(host)) {
        response.writeHead(404);
        response.end();
        return;
      }

      const upstream = httpRequest({
        host: options.appProxyHost,
        port: options.appPort,
        method: request.method,
        path: request.url,
        headers: {...request.headers, host: `localhost:${options.appPort}`}
      }, (upstreamResponse) => {
        const headers = {...upstreamResponse.headers};
        if(options.cspForAppResponse(url)) headers['content-security-policy'] = edgeCsp;
        response.writeHead(upstreamResponse.statusCode || 502, headers);
        upstreamResponse.pipe(response);
      });
      upstream.on('error', () => response.destroy());
      request.pipe(upstream);
    },
    upgradeHandler: options.onUpgrade
  });
  return fixture;
}

function getGuestSignupApp(testInfo: TestInfo) {
  const appBaseUrl = new URL(testInfo.project.use.baseURL as string);
  const appOrigin = new URL(appBaseUrl);
  appOrigin.protocol = 'https:';
  appOrigin.hostname = APP_HOST;
  appOrigin.port = '';
  return {appPort: Number(appBaseUrl.port), appOrigin};
}

async function expectCustomServerFixture(serverHttpUrl: string) {
  const response = await fetch(`${serverHttpUrl}/.well-known/teagramd/client`);
  expect(response.ok).toBe(true);
  const discovery = await response.json() as {
    demo?: {guest_sign_up?: boolean},
    websocket?: {endpoint?: string}
  };
  expect(discovery.websocket?.endpoint).toBe(SERVER_WSS_ENDPOINT);
  return discovery;
}

async function expectGuestSignupFixture(serverHttpUrl: string) {
  const discovery = await expectCustomServerFixture(serverHttpUrl);
  expect(discovery.demo?.guest_sign_up).toBe(true);
}

async function setupGuestSignupFlow(options: {
  appPort: number,
  appOrigin: URL,
  serverHttpUrl: string,
  serverWebSocketUrl: string,
  discoveryHost: string,
  directoryPrefix: string,
  // sees each of the app's sockets first; `true` keeps it from reaching the server
  tapSocket?: (client: WebSocket) => boolean,
  // `discoveryHost` advertises its own socket, as server.teagram.io does to a page that saved it
  ownSocket?: boolean
}) {
  const turnstileRequests: string[] = [];
  const backendTraffic: Array<{kind: 'discovery' | 'websocket', host: string}> = [];
  const discoveryAttempts: Array<{status: 'pending' | 'completed' | 'failed'}> = [];
  const discoveryDiagnostic = (): DiscoveryDiagnostic => ({
    tracked: true,
    started: discoveryAttempts.length,
    pending: discoveryAttempts.filter(({status}) => status === 'pending').length,
    completed: discoveryAttempts.filter(({status}) => status === 'completed').length,
    failed: discoveryAttempts.filter(({status}) => status === 'failed').length
  });
  const prepareContext = (context: BrowserContext) => context.grantPermissions(['local-network-access'], {origin: options.appOrigin.origin});
  const routeContext = (context: BrowserContext) => context.route('**/*', async(route) => {
    const url = new URL(route.request().url());
    if((url.hostname === APP_HOST && url.protocol === 'https:' && !url.port) ||
      url.hostname === options.discoveryHost || url.hostname === SERVER_HOST ||
      url.hostname === CROSS_SERVER_HOST || url.hostname === CANCEL_SERVER_HOST) await route.continue();
    else await route.abort();
  });
  const edgeProxy = await startTeagramEdgeProxy({
    appPort: options.appPort,
    appProxyHost: '::1',
    appProxyHosts: [APP_HOST],
    cspForAppResponse: (url) => url.pathname === '/',
    directoryPrefix: options.directoryPrefix,
    hostnames: [...new Set([APP_HOST, options.discoveryHost, SERVER_HOST, CROSS_SERVER_HOST, CANCEL_SERVER_HOST])],
    onDiscovery: (host, url, response) => {
      if(host !== options.discoveryHost && host !== CROSS_SERVER_HOST && host !== CANCEL_SERVER_HOST) return false;
      backendTraffic.push({kind: 'discovery', host});
      const attempt: {status: 'pending' | 'completed' | 'failed'} = {status: 'pending'};
      discoveryAttempts.push(attempt);
      void fetch(`${options.serverHttpUrl}${url.pathname}${url.search}`).then(async(upstreamResponse) => {
        let body = await upstreamResponse.text();
        const headers = Object.fromEntries(upstreamResponse.headers.entries());
        if(host === CROSS_SERVER_HOST || host === CANCEL_SERVER_HOST || options.ownSocket && host === options.discoveryHost) {
          const discovery = JSON.parse(body);
          discovery.websocket.endpoint = `wss://${host}/apiws`;
          body = JSON.stringify(discovery);
          delete headers['content-length'];
        }
        response.writeHead(upstreamResponse.status, headers);
        response.end(body, () => { attempt.status = upstreamResponse.ok ? 'completed' : 'failed'; });
      }).catch(() => {
        attempt.status = 'failed';
        response.writeHead(502);
        response.end();
      });
      return true;
    },
    onUpgrade: (request, socket, head, webSocketServer) => {
      if(request.url !== '/apiws') {
        socket.destroy();
        return;
      }
      backendTraffic.push({kind: 'websocket', host: (request.headers.host || '').split(':')[0]});
      webSocketServer.handleUpgrade(request, socket, head, (client) => {
        if(options.tapSocket?.(client)) return;
        const upstream = new WebSocket(options.serverWebSocketUrl, {
          headers: {origin: request.headers.origin || ''}
        });
        const pending: Array<{data: Buffer | ArrayBuffer | Buffer[], binary: boolean}> = [];
        client.on('message', (data, binary) => {
          if(upstream.readyState === WebSocket.OPEN) upstream.send(data, {binary});
          else pending.push({data, binary});
        });
        upstream.on('open', () => {
          for(const message of pending) upstream.send(message.data, {binary: message.binary});
          pending.length = 0;
        });
        upstream.on('message', (data, binary) => {
          if(client.readyState === WebSocket.OPEN) client.send(data, {binary});
        });
        client.on('close', () => upstream.close());
        upstream.on('close', () => client.close());
        client.on('error', () => upstream.close());
        upstream.on('error', () => client.close(1011, 'local Teagram server unavailable'));
      });
    }
  });

  return {
    edgeProxy,
    backendTraffic,
    turnstileRequests,
    discoveryDiagnostic,
    prepareContext,
    routeContext,
    async signUpGuest(
      page: Page,
      testInfo: TestInfo,
      serverHost: string,
      scenario: PrivateAuthDiagnosticScenario = 'custom-server-guest-signup'
    ) {
      page.on('request', (browserRequest) => {
        if(browserRequest.url().includes('challenges.cloudflare.com')) turnstileRequests.push(browserRequest.url());
      });
      await page.goto(`${options.appOrigin.origin}/?noServiceWorker=1`, {waitUntil: 'domcontentloaded'});
      await expect(page.locator('#auth-pages')).toBeVisible({timeout: 30_000});
      // Teagram's own server is connected without a choice
      if(serverHost !== APP_HOST) {
        await page.getByRole('button', {name: 'Use another server'}).click({timeout: 30_000});
        const hostInput = page.getByRole('textbox', {name: 'Server address'});
        await expect(hostInput).toHaveValue('');
        await hostInput.fill(serverHost);
        const usernameInput = page.getByRole('textbox', {name: 'Username'});
        await expect(usernameInput).toBeVisible();
        await usernameInput.fill('Guest_Test_123');
        const nextButton = page.getByRole('button', {name: 'Next', exact: true});
        await clickWithPrivateAuthDiagnostics(
          page,
          testInfo,
          nextButton,
          'server-selection-next',
          discoveryDiagnostic,
          scenario,
          async() => {
            await expect(usernameInput).toHaveValue('Guest_Test_123');
            await expect(nextButton).toBeEnabled();
          }
        );
        const confirmation = page.getByRole('dialog', {name: 'Confirm this server'});
        await expect(confirmation.getByText(serverHost, {exact: true})).toBeVisible();
        await confirmation.getByRole('button', {name: 'Confirm', exact: true}).click();
      }

      const auth = page.locator('#auth-pages');
      const guestButton = auth.getByRole('button', {name: 'Try it as a guest'});
      // the app loads only once a server is chosen, so this includes its first load
      await expect(guestButton).toBeVisible({timeout: 90_000});
      await expect(auth.getByTestId('turnstile-challenge')).toHaveCount(0);
      await guestButton.click();
      const terms = page.getByRole('dialog', {name: 'Terms of service'});
      await expect(terms).toBeVisible();
      await expect(auth.getByTestId('turnstile-challenge')).toHaveCount(0);
      await terms.getByRole('button', {name: 'Accept'}).click();
      await expect(page.locator('#page-chats')).toBeVisible({timeout: 60_000});
      expect(turnstileRequests).toEqual([]);
    },
    async signInUser(page: Page, serverHost: string, testInfo: TestInfo) {
      await page.goto(`${options.appOrigin.origin}/?noServiceWorker=1`, {waitUntil: 'domcontentloaded'});
      const auth = page.locator('#auth-pages');
      await expect(auth).toBeVisible({timeout: 30_000});
      await auth.getByRole('button', {name: 'Use another server'}).click({timeout: 30_000});
      const hostInput = auth.getByRole('textbox', {name: 'Server address'});
      await expect(hostInput).toHaveValue('');
      await hostInput.fill(serverHost);
      const username = auth.getByRole('textbox', {name: 'Username'});
      await expect(username).toBeVisible({timeout: 30_000});
      await expect(username).toBeEnabled({timeout: 60_000});
      await username.fill(SERVER_USER);
      const nextButton = auth.getByRole('button', {name: 'Next', exact: true});
      await clickWithPrivateAuthDiagnostics(
        page,
        testInfo,
        nextButton,
        'server-selection-next',
        discoveryDiagnostic,
        'hosted-invite-existing-account',
        async() => {
          await expect(username).toHaveValue(SERVER_USER);
          await expect(nextButton).toBeEnabled({timeout: 60_000});
        }
      );
      const confirmation = page.getByRole('dialog', {name: 'Confirm this server'});
      await expect(confirmation.getByText(serverHost, {exact: true})).toBeVisible({timeout: 90_000});
      await confirmation.getByRole('button', {name: 'Confirm', exact: true}).click();

      // that one "Next" is enough: the app's card sends the username on the chosen server itself
      await waitForAppSignInCard(page, serverHost);
      const password = auth.locator('input[name="notsearch_password"]');
      await expect(password).toBeVisible({timeout: 30_000});
      await password.fill(SERVER_PASSWORD);
      await auth.getByRole('button', {name: 'Next', exact: true}).click();
      await expect(page.locator('#page-chats')).toBeVisible({timeout: 60_000});
    }
  };
}

async function withPrivateArtifactWebSocketFixture<T>(
  endpoint: URL,
  action: (fixture: {unrelatedRequests: string[], unrelatedUrl: string}) => Promise<T>
) {
  const unrelatedRequests: string[] = [];
  const fixture = await startLocalTlsProxy({
    directoryPrefix: 'teagram-private-artifact-websocket-',
    hostnames: [endpoint.hostname],
    port: Number(endpoint.port),
    upgradeHandler: (request, socket, head, webSocketServer) => {
      const pathname = new URL(request.url || '/', `https://${endpoint.host}`).pathname;
      if(pathname === '/unrelated') unrelatedRequests.push(request.url || '');
      if(pathname !== endpoint.pathname && pathname !== '/unrelated') {
        socket.destroy();
        return;
      }
      webSocketServer.handleUpgrade(request, socket, head, (client) => {
        client.on('error', () => {});
      });
    }
  });

  try {
    return await action({unrelatedRequests, unrelatedUrl: `${endpoint.origin}/unrelated`});
  } finally {
    await fixture.close();
  }
}

function streamingDocument(id: string) {
  return {
    _: 'document',
    id,
    access_hash: '1',
    file_reference: [] as number[],
    date: 1,
    mime_type: 'video/mp4',
    size: 1,
    dc_id: 2,
    pFlags: {},
    attributes: [{
      _: 'documentAttributeVideo',
      duration: 1,
      w: 1,
      h: 1,
      pFlags: {}
    }]
  };
}

async function readWorkerState(page: Page) {
  return page.evaluate(async() => {
    const registration = await navigator.serviceWorker.getRegistration();
    return {
      controlled: !!navigator.serviceWorker.controller,
      activeServerId: registration?.active ? new URL(registration.active.scriptURL).searchParams.get('__tg_server') : null
    };
  });
}

function observeDocumentReload(page: Page, windowMs: number) {
  return new Promise<string | undefined>((resolve) => {
    let timer: ReturnType<typeof setTimeout>;
    const onReload = () => {
      clearTimeout(timer);
      resolve(new URL(page.url()).searchParams.has('swfix') ? 'service-worker recovery' : 'document navigation');
    };
    timer = setTimeout(() => {
      page.off('domcontentloaded', onReload);
      resolve(undefined);
    }, windowMs);
    page.once('domcontentloaded', onReload);
  });
}

test('closes a TLS listener with an active HTTPS response', async() => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'teagram-custom-server-cleanup-'));
  let privateKeyPath: string | undefined;
  let server: ReturnType<typeof createServer> | undefined;
  let socketTracker: ReturnType<typeof trackTlsServerSockets> | undefined;
  let response: IncomingMessage | undefined;
  let responseClosed = false;
  let closeTask: Promise<void> | undefined;
  let testError: unknown;
  const responseErrors: Error[] = [];

  try {
    const credentials = createTlsFixtureCredentials(temporaryDirectory, ['localhost']);
    privateKeyPath = credentials.privateKeyPath;
    server = createServer({
      key: readFileSync(credentials.privateKeyPath),
      cert: readFileSync(credentials.certificatePath)
    }, (_request, serverResponse) => {
      holdTlsResponseOpen(serverResponse);
    });
    socketTracker = trackTlsServerSockets(server);

    await new Promise<void>((resolve, reject) => {
      server!.once('error', reject);
      server!.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if(!address || typeof address === 'string') throw new Error('TLS fixture did not bind to a TCP port');

    response = await new Promise<IncomingMessage>((resolve, reject) => {
      const request = httpsRequest({
        host: '127.0.0.1',
        port: address.port,
        path: '/',
        servername: 'localhost',
        rejectUnauthorized: false
      }, resolve);
      request.once('error', reject);
      request.end();
    });
    response.on('error', (error) => responseErrors.push(error));
    const responseClosePromise = new Promise<void>((resolve) => {
      response!.once('close', () => {
        responseClosed = true;
        resolve();
      });
    });
    response.resume();

    closeTask = closeTlsServer(server, socketTracker);
    const closeCompleted = await Promise.race([
      closeTask.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000))
    ]);
    expect(closeCompleted).toBe(true);
    const responseWasClosed = await Promise.race([
      responseClosePromise.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000))
    ]);
    expect(responseWasClosed).toBe(true);
    const remainingConnections = await getTlsConnectionCount(server);
    expect(remainingConnections).toBe(0);
  } catch(error) {
    testError = error;
  }

  let cleanupError: unknown;
  try {
    await cleanupTlsTestFixture(
      () => response?.destroy(),
      closeTask || (server ? closeTlsServer(server, socketTracker) : Promise.resolve()),
      temporaryDirectory
    );
  } catch(error) {
    cleanupError = error;
  }
  throwTlsTestErrors(testError, cleanupError);

  expect(responseClosed).toBe(true);
  expect(hasOnlyConnectionResetErrors(responseErrors)).toBe(true);
  if(privateKeyPath) expect(existsSync(privateKeyPath)).toBe(false);
});

test('removes a partial TLS key when fixture credential setup fails', async() => {
  let temporaryDirectory = '';
  const setupError = new Error('OpenSSL setup failed');
  const setupTask = withTlsTestDirectory('teagram-custom-server-setup-failure-', async(directory) => {
    temporaryDirectory = directory;
    writeFileSync(join(directory, 'server-key.pem'), 'partial private key');
    throw setupError;
  });

  await expect(setupTask).rejects.toBe(setupError);
  expect(temporaryDirectory).not.toBe('');
  expect(existsSync(temporaryDirectory)).toBe(false);
});

async function verifyStalledTlsShutdownCleanup(temporaryDirectory: string) {
  const credentials = createTlsFixtureCredentials(temporaryDirectory, ['localhost']);
  const shutdownError = new Error('TLS shutdown stalled');
  const assertionError = new Error('TLS listener did not close before the deadline');
  let clientDestroyed = false;
  let rejectShutdown!: (error: Error) => void;
  let shutdownTimer: ReturnType<typeof setTimeout> | undefined;
  const closeTask = new Promise<void>((_resolve, reject) => {
    rejectShutdown = reject;
    shutdownTimer = setTimeout(() => reject(shutdownError), 100);
  });

  try {
    let cleanupError: unknown;
    try {
      await cleanupTlsTestFixture(
        () => {
          clientDestroyed = true;
          if(shutdownTimer) clearTimeout(shutdownTimer);
          shutdownTimer = setTimeout(() => rejectShutdown(shutdownError), 10);
        },
        closeTask,
        temporaryDirectory
      );
    } catch(error) {
      cleanupError = error;
    }
    expect(cleanupError).toBe(shutdownError);
    expect(clientDestroyed).toBe(true);
    expect(existsSync(credentials.privateKeyPath)).toBe(false);
    let reportedError: unknown;
    try {
      throwTlsTestErrors(assertionError, cleanupError);
    } catch(error) {
      reportedError = error;
    }
    expect(reportedError).toBeInstanceOf(Error);
    expect((reportedError as Error & {errors: unknown[], cause?: unknown}).errors).toEqual([assertionError, shutdownError]);
    expect((reportedError as Error & {errors: unknown[], cause?: unknown}).cause).toBe(assertionError);
  } finally {
    if(shutdownTimer) clearTimeout(shutdownTimer);
  }
}

test('removes TLS keys when a stalled shutdown rejects after client teardown', () => withTlsTestDirectory(
  'teagram-custom-server-stalled-cleanup-',
  verifyStalledTlsShutdownCleanup
));

test('does not wait on a pending TLS upgrade after stopping the listener', async() => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'teagram-custom-server-upgrade-'));
  let server: ReturnType<typeof createServer> | undefined;
  let socketTracker: ReturnType<typeof trackTlsServerSockets> | undefined;
  let upgradeSocket: Duplex | undefined;
  let clientRequest: ReturnType<typeof httpsRequest> | undefined;
  let closeTask: Promise<void> | undefined;
  let testError: unknown;
  const requestErrors: Error[] = [];

  try {
    const credentials = createTlsFixtureCredentials(temporaryDirectory, ['localhost']);
    server = createServer({
      key: readFileSync(credentials.privateKeyPath),
      cert: readFileSync(credentials.certificatePath)
    });
    socketTracker = trackTlsServerSockets(server);
    const upgradeReceived = new Promise<void>((resolve, reject) => {
      server!.once('upgrade', (_request, socket) => {
        upgradeSocket = socket;
        socketTracker!.markUpgrade(socket);
        resolve();
      });
      server!.once('error', reject);
    });
    await new Promise<void>((resolve, reject) => {
      server!.once('error', reject);
      server!.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if(!address || typeof address === 'string') throw new Error('TLS fixture did not bind to a TCP port');

    clientRequest = httpsRequest({
      host: '127.0.0.1',
      port: address.port,
      path: '/apiws',
      servername: 'localhost',
      rejectUnauthorized: false,
      headers: {connection: 'Upgrade', upgrade: 'websocket'}
    });
    clientRequest.on('error', (error) => requestErrors.push(error));
    clientRequest.end();
    await upgradeReceived;

    closeTask = closeTlsServer(server, socketTracker);
    const closeCompleted = await Promise.race([
      closeTask.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000))
    ]);
    expect(closeCompleted).toBe(true);
  } catch(error) {
    testError = error;
  }

  let cleanupError: unknown;
  try {
    await cleanupTlsTestFixture(
      () => {
        clientRequest?.destroy();
        upgradeSocket?.destroy();
      },
      closeTask || (server ? closeTlsServer(server, socketTracker) : Promise.resolve()),
      temporaryDirectory
    );
  } catch(error) {
    cleanupError = error;
  }
  throwTlsTestErrors(testError, cleanupError);

  expect(hasOnlyConnectionResetErrors(requestErrors)).toBe(true);
  expect(socketTracker?.snapshot()).toEqual({https: 0, websocket: 0});
});

test('private artifact boots from a direct sticker set URL', async({page}, testInfo) => {
  test.skip(testInfo.project.name !== 'private-artifact-chromium', 'requires the production artifact preview');

  const brokenScripts: string[] = [];
  const requestsUnderSharePath: string[] = [];
  const pageErrors: string[] = [];
  const appOrigin = new URL(testInfo.project.use.baseURL as string).origin;
  page.on('request', (request) => {
    if(request.isNavigationRequest()) return;
    const url = new URL(request.url());
    if(url.origin === appOrigin && url.pathname.startsWith('/addstickers/')) requestsUnderSharePath.push(url.href);
  });
  page.on('response', (response) => {
    if(response.request().resourceType() !== 'script') return;
    const contentType = response.headers()['content-type'] || '';
    if(response.status() !== 200 || !/javascript/i.test(contentType)) {
      brokenScripts.push(`${response.status()} ${contentType} ${response.url()}`);
    }
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const response = await page.goto('/addstickers/cats_a');
  expect(response?.status()).toBe(200);
  expect(brokenScripts).toEqual([]);
  await expect(page.locator('#auth-flow-root')).toBeAttached({timeout: 30_000});
  expect(new URL(page.url()).pathname).toBe('/');
  const fragmentTargetPaths = await page.evaluate(() => [
    new URL('#message-tail', document.baseURI).pathname,
    new URL('#star-sparkle', document.baseURI).pathname
  ]);
  expect(fragmentTargetPaths).toEqual(['/', '/']);
  expect(requestsUnderSharePath).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('private artifact discovers a server from web.teagram.io without CSP violations', async({browser, page}, testInfo) => {
  test.skip(testInfo.project.name !== 'private-artifact-chromium', 'requires the production artifact preview');
  const manifest = JSON.parse(readFileSync(resolve('dist/mtproto-target.json'), 'utf8')) as {mode: string, endpoint: string};
  if(manifest.mode !== 'private') throw new Error('private artifact browser test requires a private build');
  const buildEndpoint = new URL(manifest.endpoint);
  // another server than Teagram's own, whose key the page does not have to carry
  const serverHost = SERVER_HOST;
  const privateEndpoint = new URL(SERVER_WSS_ENDPOINT);

  const appBaseUrl = new URL(testInfo.project.use.baseURL as string);
  const appPort = Number(appBaseUrl.port);
  const appOrigin = `https://${APP_HOST}`;

  const rsaPublicKey = createPublicKey(readFileSync(resolve('scripts/fixtures/private-mtproto-public.pem')));
  const discovery = {
    version: 1,
    mtproto: {
      endpoint: `${serverHost}:2443`,
      dc_id: 2,
      rsa_spki: rsaPublicKey.export({format: 'der', type: 'spki'}).toString('base64')
    },
    websocket: {endpoint: privateEndpoint.href}
  };
  const discoveryRequests: string[] = [];
  let delayNextDiscovery = false;
  let delayNextWebSocketProbe = false;
  let resolveWebSocketProbeStarted: (() => void) | undefined;
  let resolveWebSocketProbeClosed: (() => void) | undefined;
  let releaseWebSocketProbe: (() => void) | undefined;
  const edgeProxy = await startTeagramEdgeProxy({
    appPort,
    appProxyHost: 'localhost',
    appProxyHosts: [APP_HOST, serverHost, CANCEL_SERVER_HOST, buildEndpoint.hostname],
    cspForAppResponse: () => true,
    directoryPrefix: 'teagram-private-artifact-discovery-',
    hostnames: [APP_HOST, serverHost, CANCEL_SERVER_HOST, buildEndpoint.hostname],
    onDiscovery: (host, url, response) => {
      if(host !== serverHost && host !== CANCEL_SERVER_HOST) return false;
      discoveryRequests.push(url.pathname);
      const cancelDiscovery = {
        ...discovery,
        mtproto: {...discovery.mtproto, endpoint: `${host}:2443`},
        websocket: {endpoint: new URL(privateEndpoint.href.replace(serverHost, host)).href}
      };
      const sendDiscovery = () => {
        response.writeHead(200, {
          'access-control-allow-origin': '*',
          'content-type': 'application/json'
        });
        response.end(JSON.stringify(cancelDiscovery));
      };
      if(delayNextDiscovery) {
        delayNextDiscovery = false;
        setTimeout(sendDiscovery, 1800);
      } else {
        sendDiscovery();
      }
      return true;
    },
    onUpgrade: (request, socket, head, webSocketServer) => {
      if(request.url !== privateEndpoint.pathname) {
        socket.destroy();
        return;
      }
      if(delayNextWebSocketProbe && request.headers.host?.startsWith(CANCEL_SERVER_HOST)) {
        delayNextWebSocketProbe = false;
        socket.once('close', () => resolveWebSocketProbeClosed?.());
        resolveWebSocketProbeStarted?.();
        releaseWebSocketProbe = () => {
          if(socket.destroyed) return;
          webSocketServer.handleUpgrade(request, socket, head, (client) => {
            client.on('error', () => {});
          });
        };
        return;
      }
      webSocketServer.handleUpgrade(request, socket, head, (client) => {
        client.on('error', () => {});
      });
    }
  });

  try {
    const referenceContext = await browser.newContext({
      viewport: {width: 689, height: 750},
      deviceScaleFactor: 2,
      colorScheme: 'dark',
      ignoreHTTPSErrors: true
    });
    try {
      await referenceContext.addInitScript(() => {
        Object.defineProperty(window, 'apiManagerProxy', {
          configurable: true,
          set(proxy: any) {
            delete (window as any).apiManagerProxy;
            (window as any).apiManagerProxy = proxy;
            const invoke = proxy.invoke.bind(proxy);
            proxy.invoke = (type: string, payload: any, ...args: any[]) => {
              if(type === 'manager' && payload?.name === 'apiManager' && payload.method === 'getAppConfig') {
                return Promise.resolve({registration_mode: 'open', username_min_length: 2, username_max_length: 32});
              }
              return invoke(type, payload, ...args);
            };
          }
        });
      });
      const referencePage = await referenceContext.newPage();
      await referencePage.goto(appOrigin, {waitUntil: 'domcontentloaded'});
      await expect(referencePage.locator('#auth-pages')).toBeVisible({timeout: 30_000});
      // nothing is saved, so the card before the app follows the system's colour scheme
      await expect(referencePage.locator('html')).toHaveClass(/night/);
      await expect(referencePage.getByRole('textbox', {name: 'Username'})).toBeEnabled();
      await referencePage.getByRole('button', {name: 'Use another server'}).click();
      const referenceHost = referencePage.getByRole('textbox', {name: 'Server address'});
      await referenceHost.fill(serverHost);
      await referencePage.getByRole('button', {name: 'Create account', exact: true}).click();
      const referenceConfirmation = referencePage.getByRole('dialog', {name: 'Confirm this server'});
      await expect(referenceConfirmation).toBeVisible();
      await referenceConfirmation.getByRole('button', {name: 'Confirm', exact: true}).click();
      await expect(referencePage.getByRole('textbox', {name: 'Display name'})).toBeVisible({timeout: 30_000});
      await referencePage.getByRole('button', {name: 'Sign in', exact: true}).click();
      await expect(referencePage.getByRole('button', {name: 'Use another server'})).toBeVisible();
      await expect(referencePage.getByRole('button', {name: 'Create account', exact: true})).toBeVisible();
      await expect(referenceHost).toHaveValue(serverHost);
      await referencePage.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await referencePage.screenshot({path: testInfo.outputPath('built-target-first-screen.png')});
    } finally {
      await referenceContext.close();
    }
    discoveryRequests.length = 0;

    const cspViolations: string[] = [];
    page.on('console', (message) => {
      if(message.type() === 'error' && /violates the following directive|Refused to .* because it violates/i.test(message.text())) {
        cspViolations.push(message.text());
      }
    });
    await page.goto(appOrigin, {waitUntil: 'domcontentloaded'});
    await page.setViewportSize({width: 1280, height: 800});
    await expect(page.locator('#auth-pages')).toBeVisible({timeout: 30_000});
    await page.getByRole('button', {name: 'Use another server'}).click();
    const screenshots = resolve('test-results/main-2778-built');
    mkdirSync(screenshots, {recursive: true});
    const themeButton = page.locator('#auth-pages button.btn-icon');
    const hostInput = page.getByRole('textbox', {name: 'Server address'});
    const usernameInput = page.getByRole('textbox', {name: 'Username'});
    const expectThemeButtonInsideViewport = async() => {
      const bounds = await themeButton.evaluate((element) => {
        const {left, top, right, bottom} = element.getBoundingClientRect();
        return {left, top, right, bottom, width: window.innerWidth, height: window.innerHeight};
      });
      expect(bounds.left).toBeGreaterThanOrEqual(0);
      expect(bounds.top).toBeGreaterThanOrEqual(0);
      expect(bounds.right).toBeLessThanOrEqual(bounds.width);
      expect(bounds.bottom).toBeLessThanOrEqual(bounds.height);
    };
    const enterServerChange = async() => {
      const navigation = page.waitForNavigation({waitUntil: 'domcontentloaded', timeout: 5000});
      await page.getByRole('button', {name: 'Use another server'}).click();
      await navigation;
      await expect(hostInput).not.toHaveAttribute('readonly', '');
    };
    // The app's card mounts hidden under the card shown before it, both with the same fields.
    const appTookOver = async() => {
      await expect(page.locator('#auth-flow-root')).toBeAttached({timeout: 30_000});
      await expect(page.locator('#auth-pages')).toHaveCount(1, {timeout: 30_000});
    };
    await expect(hostInput).toHaveValue('');
    await expect(page.locator('.input-field-placeholder')).toHaveText('your.server.host');
    await expect(usernameInput).toBeEnabled();
    await expect(usernameInput).not.toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByText('Sign in with your username')).toBeVisible();
    await expect(page.getByRole('button', {name: 'Next', exact: true})).toBeDisabled();
    await expect(page.getByRole('button', {name: 'Create account', exact: true})).toBeDisabled();
    await expect(page.getByRole('button', {name: 'Continue', exact: true})).toHaveCount(0);
    const authCard = page.locator('#auth-pages .input-wrapper').locator('xpath=..');
    await expect.poll(() => authCard.evaluate((card) => getComputedStyle(card).backgroundColor))
    .toBe('rgb(255, 255, 255)');
    expect(await page.evaluate(() => {
      const username = document.querySelector('input[aria-label="Username"]');
      const nextButton = [...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Next');
      return !!username && !!nextButton && !!(username.compareDocumentPosition(nextButton) & Node.DOCUMENT_POSITION_FOLLOWING);
    })).toBe(true);
    await page.screenshot({path: join(screenshots, 'S1.png')});
    await hostInput.focus();
    await page.keyboard.press('Tab');
    await expect(usernameInput).toBeFocused();
    await page.setViewportSize({width: 390, height: 844});
    await page.screenshot({path: join(screenshots, 'P1.png')});
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.setViewportSize({width: 1280, height: 800});
    await page.emulateMedia({colorScheme: 'light'});

    await usernameInput.fill('Alice_123');
    await hostInput.fill('invalid.example.test/path');
    await usernameInput.focus();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', {name: 'Next', exact: true})).toBeFocused();
    await page.getByRole('button', {name: 'Next', exact: true}).click();
    await expect(page.getByRole('alert')).toHaveText('This is not a valid address. Use a host name, for example server.example.com.');
    await expect(hostInput).toHaveAttribute('aria-invalid', 'true');
    expect(discoveryRequests).toEqual([]);

    await hostInput.fill(serverHost);
    await page.getByRole('button', {name: 'Next', exact: true}).click();

    const confirmation = page.getByRole('dialog', {name: 'Confirm this server'});
    await expect(confirmation).toBeVisible();
    await expect(confirmation.locator('[tabindex="0"]')).toHaveCSS('outline-style', 'none');
    await expect(confirmation.getByText(`This browser hasn't connected to ${serverHost} before. Whoever runs this server can read your messages, so continue only if you trust them.`)).toBeVisible();
    await expect(confirmation.getByText('Advertised WSS endpoint')).toBeVisible();
    await expect(confirmation.locator('code.server-picker__endpoint')).toHaveText([privateEndpoint.href]);
    await expect(confirmation.getByText(/^(?:[0-9a-f]{4}-){15}[0-9a-f]{4}$/)).toHaveCount(1);
    const fingerprint = confirmation.locator('[dir="ltr"]:has(span)');
    await expect(fingerprint.locator('span')).toHaveText([
      '3086-3c14-188a-34a4-',
      '286d-e6da-8e80-1ee5-',
      'dc56-ae7e-b638-8fe3-',
      'e268-c2a4-cdd9-2684'
    ]);
    const confirmationPadding = await confirmation.evaluate((dialog) => {
      const selectors = [
        'h2',
        '[tabindex="0"] > p',
        '[class*="serverSelectionFingerprintLabel"]',
        '[class*="serverSelectionPopupParagraph"]'
      ];
      return selectors.map((selector) => {
        const element = dialog.querySelector<HTMLElement>(selector);
        if(!element) throw new Error(`Missing confirmation content: ${selector}`);
        const style = getComputedStyle(element);
        return element.getBoundingClientRect().left + parseFloat(style.paddingInlineStart || '0');
      });
    });
    expect(Math.max(...confirmationPadding) - Math.min(...confirmationPadding)).toBeLessThanOrEqual(1);
    await page.screenshot({path: join(screenshots, 'S5.png')});
    await page.setViewportSize({width: 390, height: 844});
    await page.screenshot({path: join(screenshots, 'S5-phone.png')});
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.setViewportSize({width: 1280, height: 800});
    expect(discoveryRequests).toEqual(['/.well-known/teagramd/client']);
    await confirmation.locator('[tabindex="0"]').focus();
    await page.keyboard.press('Enter');
    await expect(confirmation).toBeVisible();
    await expect(confirmation.getByRole('button', {name: 'Confirm', exact: true})).toBeVisible();
    const selectionReload = page.waitForNavigation({waitUntil: 'domcontentloaded'});
    await confirmation.getByRole('button', {name: 'Confirm', exact: true}).focus();
    await page.keyboard.press('Enter');
    await selectionReload;

    await expect(page.locator('#auth-pages')).toBeVisible({timeout: 30_000});
    await expect(page.getByRole('button', {name: 'Please wait…'})).toBeVisible({timeout: 10_000});
    await page.reload({waitUntil: 'domcontentloaded'});
    await appTookOver();
    await expect(page.locator('#auth-pages')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(hostInput).toHaveValue(serverHost);
    await expect(hostInput).toHaveAttribute('readonly', '');
    await expect(page.getByRole('button', {name: 'Use another server'})).toBeVisible();
    await expect(usernameInput).toBeEnabled();
    await expect(usernameInput).toBeFocused();
    await expect(hostInput).toHaveCSS('text-overflow', 'ellipsis');
    expect(await hostInput.evaluate((input) => {
      const hostField = input.closest('[class*="serverSelectionReadOnly"]');
      const inputField = input.closest('.input-field');
      return [hostField, inputField].map((element) => element ? getComputedStyle(element).minWidth : undefined);
    })).toEqual(['0px', '0px']);
    await page.screenshot({path: join(screenshots, 'S7.png')});
    await page.setViewportSize({width: 390, height: 844});
    await page.screenshot({path: join(screenshots, 'S7-phone.png')});
    await page.setViewportSize({width: 1280, height: 800});
    await themeButton.click();
    await expect(page.locator('html')).toHaveClass(/night/);
    await expect(page.locator('html')).not.toHaveClass(/no-view-transition/);
    await expect.poll(() => authCard.evaluate((card) => getComputedStyle(card).backgroundColor))
    .not.toBe('rgb(255, 255, 255)');
    await page.screenshot({path: join(screenshots, 'S7-dark.png')});
    await page.setViewportSize({width: 390, height: 844});
    await expectThemeButtonInsideViewport();
    await page.screenshot({path: join(screenshots, 'S7-dark-phone.png')});
    await page.setViewportSize({width: 1280, height: 800});
    expect(await page.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__)).toBe(serverHost);
    expect(await page.locator('meta[data-server-policy]').getAttribute('content'))
    .toBe(`connect-src 'self' https://${serverHost} ${privateEndpoint.href} https://api.telegram.org;`);
    expect(discoveryRequests).toEqual([
      '/.well-known/teagramd/client',
      '/.well-known/teagramd/client'
    ]);
    expect(cspViolations).toEqual([]);

    await enterServerChange();
    await expect(page.locator('meta[data-server-policy]')).toHaveAttribute('content', 'connect-src \'self\' https: wss:;');
    await expect(usernameInput).toBeEnabled();
    expect(await page.evaluate(() => {
      const username = document.querySelector('input[aria-label="Username"]');
      const nextButton = [...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Next');
      return !!username && !!nextButton && !!(username.compareDocumentPosition(nextButton) & Node.DOCUMENT_POSITION_FOLLOWING);
    })).toBe(true);
    await expect(page.getByRole('button', {name: 'Next', exact: true})).toBeEnabled();
    await expect(page.getByRole('button', {name: 'Cancel', exact: true})).toBeVisible();
    await page.screenshot({path: join(screenshots, 'S8.png')});

    // the card before the app keeps the theme the app last applied
    await expect(page.locator('html')).toHaveClass(/night/);

    await page.reload({waitUntil: 'domcontentloaded'});
    await appTookOver();
    await expect(page.getByRole('button', {name: 'Use another server'})).toBeVisible();
    await expect(hostInput).toHaveAttribute('readonly', '');
    await expect(usernameInput).toBeEnabled();
    await expect(usernameInput).toBeFocused();

    await enterServerChange();
    const restoreReload = page.waitForNavigation({waitUntil: 'domcontentloaded', timeout: 5000});
    await page.getByRole('button', {name: 'Cancel', exact: true}).click();
    await restoreReload;
    await expect(page.getByRole('button', {name: 'Use another server'})).toBeFocused();
    await expect(usernameInput).toBeEnabled();
    await expect(page.locator('meta[data-server-policy-enforcement]'))
    .toHaveAttribute('content', `connect-src 'self' https://${serverHost} ${privateEndpoint.href} https://api.telegram.org;`);
    const requestsBeforePolicyCheck = discoveryRequests.length;
    const unrelatedDiscovery = await page.evaluate(async(url) => {
      try {
        await fetch(url);
        return 'allowed';
      } catch{
        return 'blocked';
      }
    }, `https://${CANCEL_SERVER_HOST}/.well-known/teagramd/client`);
    expect(unrelatedDiscovery).toBe('blocked');
    expect(discoveryRequests.length).toBe(requestsBeforePolicyCheck);
    expect(cspViolations.some((message) => message.includes(CANCEL_SERVER_HOST))).toBe(true);

    const probeStarted = new Promise<void>((resolveProbe) => { resolveWebSocketProbeStarted = resolveProbe; });
    const probeClosed = new Promise<void>((resolveProbe) => { resolveWebSocketProbeClosed = resolveProbe; });
    delayNextWebSocketProbe = true;
    await enterServerChange();
    await hostInput.fill(CANCEL_SERVER_HOST);
    await hostInput.press('Enter');
    const cancelServerConfirmation = page.getByRole('dialog', {name: 'Confirm this server'});
    await expect(cancelServerConfirmation).toBeVisible();
    await page.screenshot({path: join(screenshots, 'S5-dark.png')});
    await page.setViewportSize({width: 390, height: 844});
    await page.screenshot({path: join(screenshots, 'S5-dark-phone.png')});
    await page.setViewportSize({width: 1280, height: 800});
    await cancelServerConfirmation.getByRole('button', {name: 'Confirm', exact: true}).click();
    await expect(page.getByRole('button', {name: 'Connecting…'})).toBeVisible();
    await probeStarted;
    const lockedCancel = page.locator('#auth-pages').getByRole('button', {name: 'Cancel', exact: true});
    await expect(lockedCancel).toBeDisabled();
    await expect(page.getByRole('button', {name: 'Use Teagram\'s server'})).toBeDisabled();
    // leaving the page stops the check: nothing of it is saved
    await page.reload({waitUntil: 'domcontentloaded'});
    const probeWasClosed = await Promise.race([
      probeClosed.then(() => true),
      new Promise<boolean>((resolveProbe) => setTimeout(() => resolveProbe(false), 1000))
    ]);
    expect(probeWasClosed).toBe(true);
    releaseWebSocketProbe?.();
    await appTookOver();
    await expect(page.getByRole('button', {name: 'Use another server'})).toBeVisible();
    await expect(hostInput).toHaveValue(serverHost);
    expect(await page.evaluate(() => localStorage.getItem('teagram.server-choice.v1'))).toBe(serverHost);
    expect(await page.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__)).toBe(serverHost);

    delayNextDiscovery = true;
    await page.reload({waitUntil: 'domcontentloaded'});
    await expect(page.locator('#auth-pages')).toBeVisible({timeout: 30_000});
    await expect(page.getByRole('button', {name: /Checking/})).toBeVisible();
    await expect(hostInput).toHaveAttribute('readonly', '');
    await page.screenshot({path: join(screenshots, 'S6.png')});
    await appTookOver();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(hostInput).toHaveValue(serverHost);
    await expect(usernameInput).toBeFocused();
    expect(await page.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__)).toBe(serverHost);
    expect(cspViolations.every((message) => message.includes(CANCEL_SERVER_HOST))).toBe(true);

    const mismatchedPin = await page.evaluate((host) => {
      const pins = JSON.parse(localStorage.getItem('teagram.server-pins.v1') || '{}');
      if(!pins[host]) throw new Error('confirmed server pin was not saved');
      pins[host].key_fingerprint = '9b1f04c277ae51d0c3e82f96a41b0d7c6e25b9f31a84e07d5c62d8a93f1784b0';
      localStorage.setItem('teagram.server-pins.v1', JSON.stringify(pins));
      return pins[host];
    }, serverHost);
    await page.reload({waitUntil: 'domcontentloaded'});
    const mismatch = page.getByRole('dialog', {name: 'Server identity changed'});
    await expect(mismatch).toBeVisible();
    await page.setViewportSize({width: 1280, height: 800});
    const mismatchContainer = mismatch;
    const mismatchHeader = mismatch.locator('h2');
    const mismatchBody = mismatch.locator('[tabindex="0"]');
    const mismatchContinue = mismatch.getByRole('button', {name: 'Continue to confirmation'});
    const mismatchCancel = mismatch.getByRole('button', {name: 'Cancel', exact: true});
    const mismatchWarning = mismatch.getByText('The client cannot distinguish a legitimate key rotation from an interception, so the connection is blocked.');
    const expectMismatchControlsInViewport = async() => {
      await expect(mismatchContainer).toBeInViewport({ratio: 1});
      await expect(mismatchHeader).toBeInViewport({ratio: 1});
      await expect(mismatchContinue).toBeInViewport({ratio: 1});
      await expect(mismatchCancel).toBeInViewport({ratio: 1});
    };
    await expectMismatchControlsInViewport();
    await expect(mismatch.getByText(`The identity of ${serverHost}, pinned in this browser, has changed.`)).toBeVisible();
    await expect(mismatch.getByText('Pinned fingerprint', {exact: true})).toBeVisible();
    await expect(mismatch.getByText('Presented fingerprint', {exact: true})).toBeVisible();
    await expect(mismatch.getByText('The client cannot distinguish a legitimate key rotation from an interception, so the connection is blocked.')).toBeVisible();
    await expect(mismatch.getByText('Cancel keeps this server\'s data and its current pin unchanged. Continue opens a final confirmation. Nothing is deleted until that final confirmation is explicitly accepted.')).toBeVisible();
    await expect(mismatch.getByText('Pinned WSS endpoint')).toBeVisible();
    await expect(mismatch.getByText('Current WSS endpoint')).toBeVisible();
    await expect(mismatch.locator('code.server-picker__endpoint')).toHaveText([privateEndpoint.href, privateEndpoint.href]);
    await expect(mismatch.getByText(/^(?:[0-9a-f]{4}-){15}[0-9a-f]{4}$/)).toHaveCount(2);
    const mismatchFingerprints = mismatch.locator('[dir="ltr"]:has(span)');
    await expect(mismatchFingerprints).toHaveCount(2);
    await expect(mismatchFingerprints.nth(0).locator('span')).toHaveText([
      '9b1f-04c2-77ae-51d0-',
      'c3e8-2f96-a41b-0d7c-',
      '6e25-b9f3-1a84-e07d-',
      '5c62-d8a9-3f17-84b0'
    ]);
    await expect(mismatchFingerprints.nth(1).locator('span')).toHaveText([
      '3086-3c14-188a-34a4-',
      '286d-e6da-8e80-1ee5-',
      'dc56-ae7e-b638-8fe3-',
      'e268-c2a4-cdd9-2684'
    ]);
    await mismatchWarning.scrollIntoViewIfNeeded();
    await expect(mismatchWarning).toBeInViewport({ratio: 1});
    await expectMismatchControlsInViewport();
    await mismatchBody.evaluate((element) => { element.scrollTop = 0; });
    await page.screenshot({path: join(screenshots, 'S9.png')});
    await page.setViewportSize({width: 360, height: 760});
    await expectMismatchControlsInViewport();
    await expect(mismatchBody).toBeVisible();
    await mismatchWarning.scrollIntoViewIfNeeded();
    await expect(mismatchWarning).toBeInViewport({ratio: 1});
    await expectMismatchControlsInViewport();
    await mismatchBody.evaluate((element) => { element.scrollTop = 0; });
    await page.screenshot({path: join(screenshots, 'S9-phone.png')});
    await page.setViewportSize({width: 1280, height: 800});
    await mismatchContinue.click();
    const deletion = page.getByRole('dialog', {name: 'Confirm data deletion'});
    await expect(deletion).toBeVisible();
    await expect(deletion.getByText(`This is the final confirmation. Accepting permanently deletes the keys, sessions, cached messages and peers, endpoint, and server identity this browser keeps for ${serverHost}, before returning to server selection. A guest account used here can't be recovered. This cannot be undone.`)).toBeVisible();
    await deletion.getByRole('button', {name: 'Cancel', exact: true}).click();
    await expect(deletion).toBeHidden();
    await expect(page.getByRole('alert')).toHaveText('This server no longer matches the identity pinned in this browser, so the connection is blocked. Contact your server administrator.');
    await page.screenshot({path: join(screenshots, 'S11.png')});
    await page.getByRole('button', {name: 'Next', exact: true}).click();
    const retryMismatch = page.getByRole('dialog', {name: 'Server identity changed'});
    await expect(retryMismatch).toBeVisible();
    await retryMismatch.getByRole('button', {name: 'Cancel', exact: true}).click();
    await expect(retryMismatch).toBeHidden();
    await expect(page.getByRole('alert')).toHaveText('This server no longer matches the identity pinned in this browser, so the connection is blocked. Contact your server administrator.');
    await expect(hostInput).toHaveValue(serverHost);
    await expect(hostInput).toBeEditable();
    await page.setViewportSize({width: 320, height: 720});
    await expect(hostInput).toBeInViewport();
    await expect(page.getByRole('alert')).toBeInViewport();
    await page.screenshot({path: testInfo.outputPath('server-sign-in-identity-mismatch-mobile.png')});
    await page.setViewportSize({width: 1280, height: 800});
    await hostInput.fill(CANCEL_SERVER_HOST);
    await usernameInput.fill('Alice_123');
    await page.getByRole('button', {name: 'Next', exact: true}).click();
    await expect(page.getByRole('button', {name: 'Use another server'})).toBeVisible();
    await expect(hostInput).toHaveValue(CANCEL_SERVER_HOST);
    expect(await page.evaluate(() => localStorage.getItem('teagram.server-choice.v1'))).toBe(CANCEL_SERVER_HOST);
    expect(await page.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__)).toBe(CANCEL_SERVER_HOST);
    expect(await page.evaluate((host) => JSON.parse(localStorage.getItem('teagram.server-pins.v1') || '{}')[host], serverHost))
    .toEqual(mismatchedPin);

    const pinnedPage = await page.context().newPage();
    const pinnedCspViolations: string[] = [];
    pinnedPage.on('console', (message) => {
      if(message.type() === 'error' && /violates the following directive|Refused to .* because it violates/i.test(message.text())) {
        pinnedCspViolations.push(message.text());
      }
    });
    await pinnedPage.goto(`https://${buildEndpoint.hostname}`, {waitUntil: 'domcontentloaded'});
    await expect(pinnedPage.locator('#auth-pages')).toBeVisible({timeout: 30_000});
    expect(await pinnedPage.getByRole('dialog').count()).toBe(0);
    expect(await pinnedPage.locator('meta[data-server-policy]').getAttribute('content'))
    .toBe(`connect-src 'self' ${buildEndpoint.href} https://api.telegram.org;`);
    expect(pinnedCspViolations).toEqual([]);
    await pinnedPage.close();
  } finally {
    await edgeProxy.close();
  }
});

test('private artifact keeps the dark theme of a custom server from the first paint after a reload', async({browser}, testInfo) => {
  test.skip(testInfo.project.name !== 'private-artifact-chromium', 'requires the production artifact preview');
  const manifest = JSON.parse(readFileSync(resolve('dist/mtproto-target.json'), 'utf8')) as {endpoint: string};
  const privateEndpoint = new URL(manifest.endpoint);
  const appOrigin = `https://${APP_HOST}`;
  const rsaPublicKey = createPublicKey(readFileSync(resolve('scripts/fixtures/private-mtproto-public.pem')));
  const edgeProxy = await startTeagramEdgeProxy({
    appPort: Number(new URL(testInfo.project.use.baseURL as string).port),
    appProxyHost: 'localhost',
    appProxyHosts: [APP_HOST, CANCEL_SERVER_HOST],
    cspForAppResponse: () => true,
    directoryPrefix: 'teagram-private-artifact-theme-',
    hostnames: [APP_HOST, CANCEL_SERVER_HOST],
    onDiscovery: (host, url, response) => {
      if(host !== CANCEL_SERVER_HOST) return false;
      response.writeHead(200, {'access-control-allow-origin': '*', 'content-type': 'application/json'});
      response.end(JSON.stringify({
        version: 1,
        mtproto: {
          endpoint: `${host}:2443`,
          dc_id: 2,
          rsa_spki: rsaPublicKey.export({format: 'der', type: 'spki'}).toString('base64')
        },
        websocket: {endpoint: `wss://${host}${privateEndpoint.pathname}`}
      }));
      return true;
    },
    onUpgrade: (request, socket, head, webSocketServer) => {
      webSocketServer.handleUpgrade(request, socket, head, (client) => client.on('error', () => {}));
    }
  });
  const context = await browser.newContext({colorScheme: 'light', ignoreHTTPSErrors: true});

  try {
    await context.addInitScript(() => {
      // every theme the page draws, `true` for a dark one
      const drawn: boolean[] = (window as any).__drawnThemes = [];
      (window as any).__transitions = 0;
      const startViewTransition = document.startViewTransition.bind(document);
      document.startViewTransition = (callback: any) => {
        (window as any).__transitions++;
        return startViewTransition(callback);
      };
      new MutationObserver(() => {
        const root = document.documentElement;
        if(root?.style.getPropertyValue('--primary-color')) drawn.push(root.classList.contains('night'));
        // as the saved chat list first stands there
        if((window as any).__savedListDark === undefined && document.querySelector('.chat-page-snapshot')) {
          (window as any).__savedListDark = root.classList.contains('night');
        }
      }).observe(document, {subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style']});
      Object.defineProperty(window, 'apiManagerProxy', {
        configurable: true,
        set(proxy: any) {
          delete (window as any).apiManagerProxy;
          (window as any).apiManagerProxy = proxy;
          const invoke = proxy.invoke.bind(proxy);
          proxy.invoke = (type: string, payload: any, ...args: any[]) => {
            if(type === 'manager' && payload?.name === 'apiManager' && payload.method === 'getAppConfig') {
              return Promise.resolve({registration_mode: 'open', username_min_length: 2, username_max_length: 32});
            }
            // the worker answers the start push late
            if(type === 'state') {
              return new Promise((resolve) => setTimeout(resolve, 2000))
              .then(() => invoke(type, payload, ...args))
              .finally(() => (window as any).__stateAnswered = true);
            }
            return invoke(type, payload, ...args);
          };
        }
      });
    });
    let page = await context.newPage();
    await page.goto(appOrigin, {waitUntil: 'domcontentloaded'});
    await expect(page.locator('#auth-pages')).toBeVisible({timeout: 30_000});
    await page.getByRole('button', {name: 'Use another server'}).click();
    await page.getByRole('textbox', {name: 'Server address'}).fill(CANCEL_SERVER_HOST);
    await page.getByRole('button', {name: 'Create account', exact: true}).click();
    await page.getByRole('dialog', {name: 'Confirm this server'}).getByRole('button', {name: 'Confirm', exact: true}).click();
    await expect(page.getByRole('textbox', {name: 'Display name'})).toBeVisible({timeout: 30_000});
    await page.locator('#auth-pages button.btn-icon').click();

    /** The session stores of the default server and of the chosen one */
    const readStore = (isOwn: boolean, key: string) => page.evaluate(async({isOwn, key}) => {
      const names = (await indexedDB.databases()).map(({name}) => name!);
      const name = isOwn ? names.find((name) => /^tweb-custom-.*-common$/.test(name))! : 'tweb-common';
      const db = await new Promise<IDBDatabase>((resolve) => indexedDB.open(name).onsuccess = (e: any) => resolve(e.target.result));
      return new Promise<any>((resolve) => db.transaction('session').objectStore('session').get(key).onsuccess = (e: any) => resolve(e.target.result));
    }, {isOwn, key});
    await expect(page.locator('html')).toHaveClass(/night/);
    await expect.poll(async() => (await readStore(true, 'settings'))?.theme).toBe('night');

    // the other settings a reload has to keep, each changed once, as their controls do
    const changedSettings = {messagesTextSize: 20, notifications: {sound: true}, autoDownload: {photo: {contacts: false}}};
    await page.evaluate(() => {
      const [, setSettings] = (window as any).useAppSettings();
      return Promise.all([
        setSettings('messagesTextSize', 20),
        setSettings('notifications', 'sound', true),
        setSettings('autoDownload', 'photo', 'contacts', false)
      ]);
    });
    await expect.poll(() => readStore(true, 'settings')).toMatchObject(changedSettings);

    // the default server is light from here on
    await page.evaluate(async() => {
      const db = await new Promise<IDBDatabase>((resolve) => indexedDB.open('tweb-common').onsuccess = (e: any) => resolve(e.target.result));
      const transaction = db.transaction('session', 'readwrite');
      const session = transaction.objectStore('session');
      session.get('settings').onsuccess = (e: any) => session.put({...e.target.result, theme: 'system'}, 'settings');
      await new Promise((resolve) => transaction.oncomplete = resolve);
    });

    await page.reload({waitUntil: 'domcontentloaded'});
    await expect(page.getByRole('textbox', {name: 'Username'})).toBeEnabled({timeout: 30_000});
    await expect(page.locator('html')).toHaveClass(/night/);
    const afterReload = await page.evaluate(() => (window as any).__drawnThemes as boolean[]);
    console.log('reload', JSON.stringify(afterReload));
    expect(afterReload[0]).toBe(true);
    expect(afterReload).not.toContain(false);
    // the theme stands there from the start: nothing to cross over to, and clicks are not held up
    expect(await page.evaluate(() => (window as any).__transitions)).toBe(0);
    expect((await readStore(false, 'settings')).theme).toBe('system');
    expect(await page.evaluate(() => JSON.parse(JSON.stringify((window as any).useAppSettings()[0])))).toMatchObject(changedSettings);
    expect(await readStore(true, 'settings')).toMatchObject(changedSettings);

    // a signed-in account with a saved chat list, which the app draws before its start push
    await page.evaluate(async(endpoint) => {
      const {name} = (await indexedDB.databases()).find(({name}) => /^tweb-custom-.*-common$/.test(name!))!;
      const prefix = `teagram-${name!.slice('tweb-'.length, -'-common'.length)}:`;
      const authKey = 'ab'.repeat(256);
      localStorage.setItem(prefix + 'account1', JSON.stringify({userId: '5', dcId: 2, dc2_auth_key: authKey}));
      localStorage.setItem(prefix + 'auth_key_fingerprint', JSON.stringify(authKey.slice(0, 8)));
      const bytes = Uint8Array.from(authKey.match(/../g)!, (byte) => parseInt(byte, 16));
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes));
      const authKeyId = [...digest.slice(-8)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
      const db = await new Promise<IDBDatabase>((resolve) => indexedDB.open(name!).onsuccess = (e: any) => resolve(e.target.result));
      const transaction = db.transaction('session', 'readwrite');
      transaction.objectStore('session').put({
        key: {accountNumber: 1, userId: 5, server: endpoint, authKeyId},
        rows: [{peerId: 5, title: 'Saved chat', preview: 'hello', date: 0, unread: 0, markedUnread: false, muted: false, pinned: false}]
      }, 'chatPageSnapshot:1');
      await new Promise((resolve) => transaction.oncomplete = resolve);
    }, `wss://${CANCEL_SERVER_HOST}${privateEndpoint.pathname}`);
    await page.reload({waitUntil: 'domcontentloaded'});
    await page.waitForFunction(() => (window as any).__savedListDark !== undefined, undefined, {timeout: 30_000});
    expect(await page.evaluate(() => (window as any).__savedListDark)).toBe(true);
    expect(await page.evaluate(() => (window as any).__drawnThemes)).not.toContain(false);

    // a passcode turned on for this server
    await page.evaluate(async() => {
      const {name} = (await indexedDB.databases()).find(({name}) => /^tweb-custom-.*-common$/.test(name!))!;
      const prefix = `teagram-${name!.slice('tweb-'.length, -'-common'.length)}:`;
      const encoder = new TextEncoder();
      const salt = new Uint8Array([1]);
      const params = {name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256'};
      const material = await crypto.subtle.importKey('raw', encoder.encode('1234'), {name: 'PBKDF2'}, false, ['deriveBits', 'deriveKey']);
      const verificationHash = new Uint8Array(await crypto.subtle.deriveBits(params, material, 256));
      const key = await crypto.subtle.deriveKey(params, material, {name: 'AES-GCM', length: 256}, false, ['encrypt']);
      const record = Object.fromEntries(['account1', 'auth_key_fingerprint'].map((key) => [key, JSON.parse(localStorage.getItem(prefix + key)!)]));
      const iv = new Uint8Array(12);
      const encrypted = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, key, encoder.encode(JSON.stringify(record))));

      const open = (name: string) => new Promise<IDBDatabase>((resolve) => indexedDB.open(name).onsuccess = (e: any) => resolve(e.target.result));
      const done = (transaction: IDBTransaction) => new Promise((resolve) => transaction.oncomplete = resolve);
      const own = await open(name!);
      const ownTransaction = own.transaction(['session', 'localStorage__encrypted'], 'readwrite');
      const session = ownTransaction.objectStore('session');
      session.get('settings').onsuccess = (e: any) => {
        session.put({...e.target.result, passcode: {...e.target.result.passcode, enabled: true}}, 'settings');
      };
      ownTransaction.objectStore('localStorage__encrypted').put(new Uint8Array([...iv, ...encrypted]), 'data');
      await done(ownTransaction);
      const commonTransaction = (await open('tweb-common')).transaction('session', 'readwrite');
      commonTransaction.objectStore('session').put({verificationHash, verificationSalt: salt, encryptionSalt: salt}, 'passcode');
      await done(commonTransaction);
    });
    // a new tab, for a new worker
    await page.close();
    page = await context.newPage();
    await page.goto(appOrigin, {waitUntil: 'domcontentloaded'});
    await expect(page.locator('.passcode-lock-screen')).toBeVisible({timeout: 30_000});
    await expect(page.locator('html')).toHaveClass(/night/);
    const whenLocked = await page.evaluate(() => (window as any).__drawnThemes as boolean[]);
    console.log('locked', JSON.stringify(whenLocked));
    expect(whenLocked[0]).toBe(true);
    expect(whenLocked).not.toContain(false);

    await page.locator('.passcode-lock-screen .input-field-input').fill('1234');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => (window as any).__stateAnswered, undefined, {timeout: 30_000});
    await expect(page.locator('.passcode-lock-screen')).toHaveCount(0);
    // the one the lock screen leaves with, and the one of the app's start, from the server's theme to itself
    await expect.poll(() => page.evaluate(() => (window as any).__transitions), {timeout: 30_000}).toBe(2);
    await expect(page.locator('html')).toHaveClass(/night/);
    expect(await page.evaluate(() => (window as any).__drawnThemes)).not.toContain(false);
  } finally {
    await context.close();
    await edgeProxy.close();
  }
});

test('private artifact boots a configured default server without blocking discovery', async({browser}, testInfo) => {
  test.skip(testInfo.project.name !== 'private-artifact-chromium', 'requires Chromium host resolution');
  const manifest = JSON.parse(readFileSync(resolve('dist/mtproto-target.json'), 'utf8')) as {mode: string};
  if(manifest.mode !== 'private') throw new Error('private artifact browser test requires a private build');

  const appBaseUrl = new URL(testInfo.project.use.baseURL as string);
  const appPort = Number(appBaseUrl.port);
  const appOrigin = `https://${APP_HOST}`;
  const websocketEndpoint = `wss://${DEFAULT_DISCOVERY_HOST}/apiws`;
  const rsaPublicKey = createPublicKey(readFileSync(resolve('ci/private-mtproto-server-public.pem')));
  const discovery = {
    version: 1,
    mtproto: {
      endpoint: `${DEFAULT_DISCOVERY_HOST}:443`,
      dc_id: 2,
      rsa_spki: rsaPublicKey.export({format: 'der', type: 'spki'}).toString('base64')
    },
    websocket: {endpoint: websocketEndpoint}
  };
  const discoveryRequests: Array<{host: string, path: string}> = [];
  const cspViolations: string[] = [];
  const edgeProxy = await startTeagramEdgeProxy({
    appPort,
    appProxyHost: 'localhost',
    appProxyHosts: [APP_HOST],
    cspForAppResponse: (url) => url.pathname === '/',
    directoryPrefix: 'teagram-private-artifact-configured-default-',
    hostnames: [APP_HOST, DEFAULT_DISCOVERY_HOST],
    onDiscovery: (host, url, response) => {
      if(host !== DEFAULT_DISCOVERY_HOST) return false;
      discoveryRequests.push({host, path: url.pathname});
      response.writeHead(200, {
        'access-control-allow-origin': '*',
        'content-type': 'application/json'
      });
      response.end(JSON.stringify(discovery));
      return true;
    },
    onUpgrade: (request, socket, head, webSocketServer) => {
      if(request.headers.host?.replace(/:\d+$/, '') !== DEFAULT_DISCOVERY_HOST || request.url !== '/apiws') {
        socket.destroy();
        return;
      }
      webSocketServer.handleUpgrade(request, socket, head, (client) => {
        client.on('error', () => {});
      });
    }
  });

  const context = await browser.newContext({ignoreHTTPSErrors: true});
  try {
    await context.route('**/teagram-config.json', (route) => route.fulfill({json: {server: APP_HOST, autoGuest: false}}));
    await context.addInitScript(() => {
      const violations: string[] = [];
      (window as any).__cspViolations = violations;
      document.addEventListener('securitypolicyviolation', (event) => {
        if(event.effectiveDirective === 'connect-src') violations.push(event.blockedURI);
      });
    });
    const page = await context.newPage();
    page.on('console', (message) => {
      if(message.type() === 'error' && /violates the following directive|Refused to .* because it violates/i.test(message.text())) {
        cspViolations.push(message.text());
      }
    });

    await page.goto(appOrigin, {waitUntil: 'domcontentloaded'});
    await expect(page.locator('#auth-pages')).toBeVisible({timeout: 30_000});
    expect(await page.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__)).toBe(APP_HOST);
    expect(await page.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_ID__)).toBe('default');
    expect(discoveryRequests).toEqual([{host: DEFAULT_DISCOVERY_HOST, path: '/.well-known/teagramd/client'}]);
    expect(await page.locator('meta[data-server-policy-enforcement]').getAttribute('content'))
    .toBe(`connect-src 'self' ${websocketEndpoint} https://api.telegram.org;`);
    expect(cspViolations).toEqual([]);
    expect(await page.evaluate(() => (window as any).__cspViolations)).toEqual([]);
  } finally {
    await context.close();
    await edgeProxy.close();
  }
});

test('private artifact starts the default server behind its passcode as before', async({browser}, testInfo) => {
  test.skip(testInfo.project.name !== 'private-artifact-chromium', 'requires the production artifact preview');
  const appOrigin = `https://${APP_HOST}`;
  const rsaPublicKey = createPublicKey(readFileSync(resolve('ci/private-mtproto-server-public.pem')));
  const edgeProxy = await startTeagramEdgeProxy({
    appPort: Number(new URL(testInfo.project.use.baseURL as string).port),
    appProxyHost: 'localhost',
    appProxyHosts: [APP_HOST],
    cspForAppResponse: (url) => url.pathname === '/',
    directoryPrefix: 'teagram-private-artifact-default-passcode-',
    hostnames: [APP_HOST, DEFAULT_DISCOVERY_HOST],
    onDiscovery: (host, url, response) => {
      if(host !== DEFAULT_DISCOVERY_HOST) return false;
      response.writeHead(200, {'access-control-allow-origin': '*', 'content-type': 'application/json'});
      response.end(JSON.stringify({
        version: 1,
        mtproto: {
          endpoint: `${DEFAULT_DISCOVERY_HOST}:443`,
          dc_id: 2,
          rsa_spki: rsaPublicKey.export({format: 'der', type: 'spki'}).toString('base64')
        },
        websocket: {endpoint: `wss://${DEFAULT_DISCOVERY_HOST}/apiws`}
      }));
      return true;
    },
    onUpgrade: (request, socket, head, webSocketServer) => {
      webSocketServer.handleUpgrade(request, socket, head, (client) => client.on('error', () => {}));
    }
  });
  const context = await browser.newContext({colorScheme: 'light', ignoreHTTPSErrors: true});

  try {
    await context.route('**/teagram-config.json', (route) => route.fulfill({json: {server: APP_HOST, autoGuest: false}}));
    await context.addInitScript(() => {
      (window as any).__transitions = 0;
      (window as any).__themeChanges = 0;
      const startViewTransition = document.startViewTransition.bind(document);
      document.startViewTransition = (callback: any) => {
        (window as any).__transitions++;
        return startViewTransition(callback);
      };
      Object.defineProperty(window, 'rootScope', {
        configurable: true,
        set(rootScope: any) {
          Object.defineProperty(window, 'rootScope', {configurable: true, writable: true, value: rootScope});
          rootScope.addEventListener('theme_changed', () => (window as any).__themeChanges++);
        }
      });
    });
    let page = await context.newPage();
    await page.goto(appOrigin, {waitUntil: 'domcontentloaded'});
    await expect(page.locator('#auth-pages')).toBeVisible({timeout: 30_000});

    // a signed-in account behind a passcode, with a dark theme
    await page.evaluate(async() => {
      const authKey = 'ab'.repeat(256);
      const record = {account1: {userId: '5', dcId: 2, dc2_auth_key: authKey}, auth_key_fingerprint: authKey.slice(0, 8)};
      const encoder = new TextEncoder();
      const salt = new Uint8Array([1]);
      const params = {name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256'};
      const material = await crypto.subtle.importKey('raw', encoder.encode('1234'), {name: 'PBKDF2'}, false, ['deriveBits', 'deriveKey']);
      const verificationHash = new Uint8Array(await crypto.subtle.deriveBits(params, material, 256));
      const key = await crypto.subtle.deriveKey(params, material, {name: 'AES-GCM', length: 256}, false, ['encrypt']);
      const iv = new Uint8Array(12);
      const encrypted = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, key, encoder.encode(JSON.stringify(record))));

      const db = await new Promise<IDBDatabase>((resolve) => indexedDB.open('tweb-common').onsuccess = (e: any) => resolve(e.target.result));
      const transaction = db.transaction(['session', 'localStorage__encrypted'], 'readwrite');
      const session = transaction.objectStore('session');
      session.get('settings').onsuccess = (e: any) => {
        session.put({...e.target.result, theme: 'night', passcode: {...e.target.result?.passcode, enabled: true}}, 'settings');
      };
      session.put({verificationHash, verificationSalt: salt, encryptionSalt: salt}, 'passcode');
      transaction.objectStore('localStorage__encrypted').put(new Uint8Array([...iv, ...encrypted]), 'data');
      await new Promise((resolve) => transaction.oncomplete = resolve);
    });
    // a new tab, for a new worker
    await page.close();
    page = await context.newPage();
    await page.goto(appOrigin, {waitUntil: 'domcontentloaded'});
    await expect(page.locator('.passcode-lock-screen')).toBeVisible({timeout: 30_000});
    await expect(page.locator('html')).toHaveClass(/night/);

    await page.locator('.passcode-lock-screen .input-field-input').fill('1234');
    await page.keyboard.press('Enter');
    await expect(page.locator('.passcode-lock-screen')).toHaveCount(0, {timeout: 30_000});
    // the apply of the app's start crosses over from the lock screen's, and says so
    await expect.poll(() => page.evaluate(() => (window as any).__themeChanges), {timeout: 30_000}).toBe(1);
    expect(await page.evaluate(() => (window as any).themeController.applied)).toBe(true);
    // the one the lock screen leaves with, and the theme's
    expect(await page.evaluate(() => (window as any).__transitions)).toBe(2);
  } finally {
    await context.close();
    await edgeProxy.close();
  }
});

test('private artifact preserves a v1 invite through default-server sign-in and create account', async({browser}, testInfo) => {
  test.skip(testInfo.project.name !== 'private-artifact-chromium', 'requires Chromium host resolution');
  test.setTimeout(90_000);
  const outputDirectory = process.env.TEAGRAM_PRIVATE_ARTIFACT_DIR || 'dist';
  const manifest = JSON.parse(readFileSync(resolve(outputDirectory, 'mtproto-target.json'), 'utf8')) as {mode: string};
  if(manifest.mode !== 'private') throw new Error('private artifact browser test requires a private build');

  const inviteSecret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
  const fragment = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
  const appBaseUrl = new URL(testInfo.project.use.baseURL as string);
  const appPort = Number(appBaseUrl.port);
  const appOrigin = `https://${APP_HOST}`;
  const websocketEndpoint = `wss://${DEFAULT_DISCOVERY_HOST}/apiws`;
  const rsaPublicKey = createPublicKey(readFileSync(resolve('ci/private-mtproto-server-public.pem')));
  const discovery = {
    version: 1,
    mtproto: {
      endpoint: `${DEFAULT_DISCOVERY_HOST}:443`,
      dc_id: 2,
      rsa_spki: rsaPublicKey.export({format: 'der', type: 'spki'}).toString('base64')
    },
    websocket: {endpoint: websocketEndpoint}
  };
  const edgeProxy = await startTeagramEdgeProxy({
    appPort,
    appProxyHost: 'localhost',
    appProxyHosts: [APP_HOST],
    cspForAppResponse: (url) => url.pathname === '/',
    directoryPrefix: 'teagram-private-artifact-v1-invite-',
    hostnames: [APP_HOST, DEFAULT_DISCOVERY_HOST],
    onDiscovery: (host, url, response) => {
      if(host !== DEFAULT_DISCOVERY_HOST) return false;
      response.writeHead(200, {
        'access-control-allow-origin': '*',
        'content-type': 'application/json'
      });
      response.end(JSON.stringify(discovery));
      return true;
    },
    onUpgrade: (request, socket, head, webSocketServer) => {
      const host = request.headers.host?.replace(/:\d+$/, '');
      if((host !== DEFAULT_DISCOVERY_HOST || request.url !== '/apiws') &&
        (host !== APP_HOST || request.url !== '/')) {
        socket.destroy();
        return;
      }
      webSocketServer.handleUpgrade(request, socket, head, (client) => {
        client.on('error', () => {});
      });
    }
  });

  const context = await browser.newContext({ignoreHTTPSErrors: true});
  const page = await context.newPage();
  try {
    await context.addInitScript((appOrigin) => {
      if(location.origin !== appOrigin || !('SharedWorker' in window)) return;

      const originalSharedWorker = window.SharedWorker;
      const sharedWorkerUrlKey = '__invite_test_shared_private_worker_url';
      window.addEventListener('pagehide', () => localStorage.removeItem(sharedWorkerUrlKey), {once: true});
      // * only the MTProto worker's blob is minted by this page; the crypto and lottie pool members mint theirs
      // * in the shared worker and stay their own workers, as in production
      const pageBlobURLs = new Set<string>();
      const createObjectURL = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (object: Blob | MediaSource) => {
        const url = createObjectURL(object);
        pageBlobURLs.add(url);
        return url;
      };
      window.SharedWorker = new Proxy(originalSharedWorker, {
        construct(target, args) {
          const workerUrl = new URL(args[0].toString(), location.href);
          if(workerUrl.protocol === 'blob:' && pageBlobURLs.has(workerUrl.href)) {
            const sharedWorkerUrl = localStorage.getItem(sharedWorkerUrlKey);
            if(sharedWorkerUrl) args[0] = sharedWorkerUrl;
            else localStorage.setItem(sharedWorkerUrlKey, workerUrl.href);
          }
          return Reflect.construct(target, args);
        }
      });
    }, appOrigin);
    await setupRegistrationMocks(page, testInfo, 'invite', false, false, false, false, undefined, {
      registrationMode: 'invite',
      appConfigDelayMs: 57,
      allowedRequestOrigins: [appOrigin, `https://${DEFAULT_DISCOVERY_HOST}`],
      allowedWebSocketEndpoints: [websocketEndpoint, `wss://${APP_HOST}/`]
    });
    await context.route('**/teagram-config.json', (route) => route.fulfill({
      status: 404,
      contentType: 'text/plain',
      body: 'not configured'
    }));

    const cardResponses: Array<{fromServiceWorker: boolean}> = [];
    page.on('response', (response) => {
      const url = new URL(response.url());
      if(url.origin === appOrigin && response.request().resourceType() === 'script') {
        if(/\/PrivateSignInCard-[^/]+\.js$/.test(url.pathname)) {
          cardResponses.push({fromServiceWorker: response.fromServiceWorker()});
        }
      }
    });

    await page.goto(appOrigin, {waitUntil: 'domcontentloaded'});
    // a first visit connects to Teagram's server by itself
    await page.waitForFunction((host) => localStorage.getItem('teagram.server-choice.v1') === host, APP_HOST, {timeout: 60_000});
    await expect.poll(() => page.evaluate(() => {
      const controller = navigator.serviceWorker?.controller;
      return !!controller && new URL(controller.scriptURL).searchParams.get('__tg_server') === 'default';
    }).catch(() => false), {timeout: 60_000}).toBe(true);
    await page.goto('about:blank');
    await context.addInitScript(() => {
      if(new URL(location.href).searchParams.has('__invite-test-real-controller')) return;
      const container = navigator.serviceWorker;
      const controllerGetter = Object.getOwnPropertyDescriptor(ServiceWorkerContainer.prototype, 'controller')?.get;
      const navigationCountKey = '__invite-test-document-count';
      const documentCount = Number(sessionStorage.getItem(navigationCountKey) || 0) + 1;
      sessionStorage.setItem(navigationCountKey, String(documentCount));
      (window as any).__inviteDocumentStart = {
        fragmentPresent: !!location.hash,
        serviceWorkerController: !!container.controller,
        activeWorkerControlsClient: !!controllerGetter?.call(container),
        documentCount
      };
      if(documentCount === 1) {
        sessionStorage.setItem('__invite-test-first-document', JSON.stringify((window as any).__inviteDocumentStart));
      }
      (window as any).__inviteNativeServiceWorkerController = () => controllerGetter?.call(container) || null;
    });
    cardResponses.length = 0;
    await page.goto(`${appOrigin}/${fragment}`, {waitUntil: 'domcontentloaded'});
    expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('__invite-test-first-document') || 'null'))).toMatchObject({
      fragmentPresent: true,
      serviceWorkerController: true,
      activeWorkerControlsClient: true,
      documentCount: 1
    });
    await expect.poll(() => page.evaluate(() => (window as any).apiManagerProxy?.isServiceWorkerOnline() ?? false), {timeout: 30_000}).toBe(true);

    const auth = page.locator('#auth-pages');
    const inviteField = auth.locator('input[aria-label="Invite link or code"]');
    const inviteStatus = auth.locator('#registration-invite-secret-status');
    const signInHeading = page.getByText('Sign in with your username', {exact: true});
    await expect(inviteField).toBeVisible({timeout: 60_000});

    const openInviteSignUp = async() => {
      const createAccount = auth.getByRole('button', {name: 'Create account', exact: true});
      await createAccount.click({timeout: 5_000});
      await expect(inviteField).toHaveValue(inviteSecret, {timeout: 10_000});
    };
    await expect(inviteField).toHaveValue(inviteSecret);
    await expect(inviteStatus).toHaveText('Filled in from your invite link.');
    expect(await page.evaluate(() => sessionStorage.getItem('__invite-test-document-count'))).toBe('1');
    expect(await page.evaluate(() => Boolean((window as any).__inviteNativeServiceWorkerController?.()))).toBe(true);

    await page.setViewportSize({width: 1280, height: 1200});
    const automaticSignupScreenshot = testInfo.outputPath('automatic-v1-invite-signup.png');
    await page.screenshot({path: automaticSignupScreenshot, animations: 'disabled', fullPage: true});
    await testInfo.attach('Automatic v1 invite sign-up (paired with U1 mockup)', {
      path: automaticSignupScreenshot,
      contentType: 'image/png'
    });

    await expect.poll(() => page.evaluate(() => {
      const calls = (window as any).__registrationCalls as Array<{method: string, params?: Record<string, unknown>}> | undefined;
      return calls?.some((call) => call.method === 'help.getAppConfig' && call.params?.registration_mode === 'invite') || false;
    })).toBe(true);

    await auth.getByRole('button', {name: 'Sign in', exact: true}).click();
    await expect(signInHeading).toBeVisible();
    await openInviteSignUp();
    await expect(inviteStatus).toHaveText('Filled in from your invite link.');

    const restoredSignupScreenshot = testInfo.outputPath('restored-v1-invite-signup.png');
    await page.screenshot({path: restoredSignupScreenshot, animations: 'disabled', fullPage: true});
    await testInfo.attach('Sign in → Create account restores the v1 invite sign-up state shown in U1', {
      path: restoredSignupScreenshot,
      contentType: 'image/png'
    });

    const sharedWorkerDocumentId = 'invite-shared-tab-stream-probe';
    const streamingStateBeforeSecondTab = await page.evaluate(async(doc) => {
      const saved = await (window as any).rootScope.managers.appDocsManager.saveDoc(doc);
      return {
        supportsStreaming: saved.supportsStreaming,
        url: (window as any).apiManagerProxy.getCacheContext(saved).url
      };
    }, streamingDocument(sharedWorkerDocumentId));
    expect(streamingStateBeforeSecondTab.supportsStreaming).toBe(true);
    expect(new URL(streamingStateBeforeSecondTab.url, appOrigin + '/').pathname).toMatch(/^\/stream\//);

    const secondControlledTab = await context.newPage();
    try {
      await secondControlledTab.goto(`${appOrigin}/?__invite-test-real-controller=1`, {waitUntil: 'domcontentloaded'});
      await waitForAppSignInCard(secondControlledTab);
      await expect(secondControlledTab.locator('#auth-pages')).toBeVisible({timeout: 30_000});
      await expect.poll(() => secondControlledTab.evaluate(() => (window as any).apiManagerProxy.isServiceWorkerOnline())).toBe(true);
      await expect.poll(() => secondControlledTab.evaluate(() => (window as any).apiManagerProxy.getOpenTabsCount())).toBeGreaterThan(1);

      const streamingStateAfterSecondTab = await page.evaluate(async(id) => {
        const saved = await (window as any).rootScope.managers.appDocsManager.getDoc(id);
        return {
          supportsStreaming: saved?.supportsStreaming,
          url: saved && (window as any).apiManagerProxy.getCacheContext(saved).url
        };
      }, sharedWorkerDocumentId);
      expect(streamingStateAfterSecondTab).toEqual(streamingStateBeforeSecondTab);
    } finally {
      await secondControlledTab.close();
    }

    expect(await page.evaluate(() => location.hash)).toBe('');
    expect(await page.evaluate(() => (window as any).__registrationCalls.some((call: {method: string}) => call.method === 'help.getAppConfig'))).toBe(true);
    const storedValues = await page.evaluate(async() => {
      const values: unknown[] = [localStorage, sessionStorage].flatMap((storage) =>
        Array.from({length: storage.length}, (_, index) => storage.getItem(storage.key(index) || ''))
      );
      const databases = await indexedDB.databases();
      for(const database of databases) {
        if(!database.name) continue;
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open(database.name!);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        try {
          const stores = Array.from(db.objectStoreNames);
          for(const store of stores) {
            const records = await new Promise<unknown[]>((resolve, reject) => {
              const request = db.transaction(store, 'readonly').objectStore(store).getAll();
              request.onsuccess = () => resolve(request.result);
              request.onerror = () => reject(request.error);
            });
            values.push(...records);
          }
        } finally {
          db.close();
        }
      }
      return values.map((value) => typeof value === 'string' ? value : JSON.stringify(value) || '').join('\n');
    });
    expect(storedValues).not.toContain(inviteSecret);
    expect(storedValues).not.toContain(fragment.slice(1));
    await expect.poll(() => cardResponses.some((response) => response.fromServiceWorker)).toBe(true);

    const recoveryInvitePage = await context.newPage();
    const recoveryInviteCdpSession = await context.newCDPSession(recoveryInvitePage);
    try {
      await recoveryInviteCdpSession.send('Network.enable');
      await recoveryInviteCdpSession.send('Network.setBypassServiceWorker', {bypass: true});
      await recoveryInvitePage.goto(`${appOrigin}/?__invite-test-real-controller=1`, {waitUntil: 'domcontentloaded'});
      await expect(recoveryInvitePage.locator('#auth-pages')).toBeVisible({timeout: 30_000});
      await recoveryInvitePage.waitForFunction(() => {
        const registration = (window as any).apiManagerProxy?.serviceWorkerRegistration as ServiceWorkerRegistration | undefined;
        return !!registration?.active && !navigator.serviceWorker.controller;
      }, undefined, {timeout: 10_000});

      const recoveryInviteReload = observeDocumentReload(recoveryInvitePage, 10_000);
      await recoveryInvitePage.evaluate((inviteFragment) => {
        history.pushState(history.state, '', `${location.pathname}${location.search}${inviteFragment}`);
      }, fragment);
      await expect(recoveryInvitePage.locator('#auth-pages').locator('input[aria-label="Invite link or code"]'))
        .toHaveValue(inviteSecret, {timeout: 10_000});
      expect(await recoveryInvitePage.evaluate(() => (window as any).__teagramPrivateUsernameInvitePending)).toBeFalsy();
      expect(await recoveryInviteReload).toBeUndefined();
    } finally {
      await recoveryInviteCdpSession.detach();
      await recoveryInvitePage.close();
    }
    const uncontrolledPage = await context.newPage();
    const cdpSession = await context.newCDPSession(uncontrolledPage);
    const uncontrolledStreamingRequests: string[] = [];
    uncontrolledPage.on('request', (request) => {
      const url = new URL(request.url());
      if(url.origin === appOrigin && /^\/(?:stream|hls|hls_stream)\//.test(url.pathname)) {
        uncontrolledStreamingRequests.push(url.pathname);
      }
    });
    try {
      await cdpSession.send('Network.enable');
      await cdpSession.send('Network.setBypassServiceWorker', {bypass: true});
      await uncontrolledPage.goto(`${appOrigin}/?__invite-test-real-controller=1${fragment}`, {waitUntil: 'domcontentloaded'});

      const workerState = await readWorkerState(uncontrolledPage);
      expect(workerState).toEqual({controlled: false, activeServerId: 'default'});
      await uncontrolledPage.waitForFunction(() => !!(window as any).rootScope?.managers?.appDocsManager, undefined, {timeout: 10_000});
      await expect.poll(() => uncontrolledPage.evaluate(() => Boolean((window as any).apiManagerProxy.serviceWorkerRegistration))).toBe(true);
      expect(await uncontrolledPage.evaluate(() => (window as any).apiManagerProxy.isServiceWorkerOnline())).toBe(false);

      const reloadReason = observeDocumentReload(uncontrolledPage, 10_000);
      expect(await reloadReason).toBeUndefined();
      await expect(uncontrolledPage.locator('#auth-pages').locator('input[aria-label="Invite link or code"]')).toHaveValue(inviteSecret);

      const fixtureVideo = await uncontrolledPage.evaluate(async() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 16;
        const context = canvas.getContext('2d')!;
        const stream = canvas.captureStream(10);
        const recorder = new MediaRecorder(stream, {mimeType: 'video/webm;codecs=vp8'});
        const chunks: Blob[] = [];
        const recording = new Promise<Blob>((resolve, reject) => {
          recorder.addEventListener('dataavailable', (event) => {
            if(event.data.size) chunks.push(event.data);
          });
          recorder.addEventListener('error', (event) => reject(event.error));
          recorder.addEventListener('stop', () => resolve(new Blob(chunks, {type: recorder.mimeType})), {once: true});
        });
        const drawFrame = () => {
          context.fillStyle = context.fillStyle === 'red' ? 'blue' : 'red';
          context.fillRect(0, 0, canvas.width, canvas.height);
          if(recorder.state === 'recording') requestAnimationFrame(drawFrame);
        };
        recorder.start();
        drawFrame();
        await new Promise((resolve) => window.setTimeout(resolve, 700));
        recorder.stop();
        stream.getTracks().forEach((track) => track.stop());
        const blob = await recording;
        return Array.from(new Uint8Array(await blob.arrayBuffer()));
      });
      const forcedDownloadVideo = await uncontrolledPage.evaluate(async({doc, mediaBytes}) => {
        doc.mime_type = 'video/webm';
        doc.size = mediaBytes.length;
        const saved = await (window as any).rootScope.managers.appDocsManager.saveDoc(doc);
        saved.supportsStreaming = true;
        const proxy = (window as any).apiManagerProxy;
        const fileCacheName = (await caches.keys()).find((name) => name.endsWith('cachedFiles')) || 'cachedFiles';
        const fileCache = await caches.open(fileCacheName);
        const cacheKey = `/document_${doc.id}`;
        await fileCache.put(cacheKey, new Response(new Uint8Array(mediaBytes), {
          headers: {'content-type': doc.mime_type}
        }));
        const seededBytes = await (await fileCache.match(cacheKey))?.arrayBuffer();
        if(!seededBytes || seededBytes.byteLength !== mediaBytes.length) {
          throw new Error(`ApiFileManager cache seed mismatch: ${seededBytes?.byteLength} != ${mediaBytes.length}`);
        }

        const cachedFile = await Promise.race([
          (window as any).rootScope.managers.apiFileManager.downloadMedia({media: saved, onlyCache: true}),
          new Promise<Blob>((_, reject) => window.setTimeout(() => reject(new Error('ApiFileManager onlyCache probe did not settle')), 10_000))
        ]);
        if(cachedFile.size !== mediaBytes.length) throw new Error(`ApiFileManager cache size mismatch: ${cachedFile.size}`);

        const originalInvoke = proxy.invoke.bind(proxy);
        const downloadRequests: Array<{forceDownload?: boolean, mediaId?: string}> = [];
        proxy.invoke = (type: string, payload: any, ...args: any[]) => {
          if(type === 'manager' && payload?.name === 'apiFileManager' && payload.method === 'downloadMediaURL') {
            const options = payload.args?.[0];
            downloadRequests.push({forceDownload: options?.forceDownload, mediaId: options?.media?.id});
          }
          return originalInvoke(type, payload, ...args);
        };
        (window as any).appDownloadManager.construct((window as any).rootScope.managers);
        const url = await Promise.race([
          (window as any).appDownloadManager.downloadMediaURL({media: saved}),
          new Promise<string>((_, reject) => window.setTimeout(() => reject(new Error(
            `download did not settle: ${JSON.stringify({downloadRequests, cacheKey, seededBytes: seededBytes.byteLength})}`
          )), 10_000))
        ]);
        const video = document.createElement('video');
        video.muted = true;
        video.preload = 'auto';
        const loaded = new Promise<void>((resolve, reject) => {
          video.addEventListener('loadeddata', () => resolve(), {once: true});
          video.addEventListener('error', () => reject(new Error(`fixture video failed to decode: ${video.error?.code}`)), {once: true});
          window.setTimeout(() => reject(new Error('fixture video did not load')), 10_000);
        });
        video.src = url;
        document.body.append(video);
        video.load();
        await loaded;
        await video.play();
        await new Promise<void>((resolve) => {
          if(video.currentTime > 0 || video.ended) return resolve();
          video.addEventListener('timeupdate', () => resolve(), {once: true});
          window.setTimeout(resolve, 3_000);
        });
        return {
          supportsStreaming: saved.supportsStreaming,
          streamingAvailable: proxy.isDocumentStreamingAvailable(saved),
          url,
          currentSrc: video.currentSrc,
          duration: video.duration,
          currentTime: video.currentTime,
          paused: video.paused,
          downloadRequests
        };
      }, {doc: streamingDocument(sharedWorkerDocumentId), mediaBytes: fixtureVideo});
      expect(forcedDownloadVideo.supportsStreaming).toBe(true);
      expect(forcedDownloadVideo.streamingAvailable).toBe(false);
      expect(forcedDownloadVideo.url).toMatch(/^blob:/);
      expect(forcedDownloadVideo.currentSrc).toBe(forcedDownloadVideo.url);
      expect(forcedDownloadVideo.duration).toBeGreaterThan(0);
      expect(forcedDownloadVideo.currentTime).toBeGreaterThan(0);
      expect(forcedDownloadVideo.paused).toBe(false);
      expect(forcedDownloadVideo.downloadRequests).toEqual([{
        forceDownload: true,
        mediaId: sharedWorkerDocumentId
      }]);
      expect(uncontrolledStreamingRequests).toEqual([]);
    } finally {
      await cdpSession.detach();
      await uncontrolledPage.close();
    }

    const hardReloadPage = await context.newPage();
    const hardReloadCdpSession = await context.newCDPSession(hardReloadPage);
    try {
      await hardReloadPage.goto(`${appOrigin}/?__invite-test-real-controller=1`, {waitUntil: 'domcontentloaded'});
      await expect(hardReloadPage.locator('#auth-pages')).toBeVisible({timeout: 30_000});
      await expect.poll(() => hardReloadPage.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
      await hardReloadCdpSession.send('Network.enable');
      await hardReloadCdpSession.send('Network.setBypassServiceWorker', {bypass: true});
      await hardReloadPage.reload({waitUntil: 'domcontentloaded'});

      const noControllerState = await readWorkerState(hardReloadPage);
      expect(noControllerState).toEqual({controlled: false, activeServerId: 'default'});

      const recoveryReload = observeDocumentReload(hardReloadPage, 10_000);

      await hardReloadPage.waitForFunction(() => !!(window as any).rootScope?.managers?.appDocsManager, undefined, {timeout: 10_000});
      const videoDetails = await hardReloadPage.evaluate(async(doc) => {
        const saved = await (window as any).rootScope.managers.appDocsManager.saveDoc(doc);
        return {
          supportsStreaming: (window as any).apiManagerProxy.isDocumentStreamingAvailable(saved),
          url: (window as any).apiManagerProxy.getCacheContext(saved).url ||
            `${(window as any).apiManagerProxy.isDocumentStreamingAvailable(saved) ? 'stream' : 'document'}/__invite-hard-reload-stream-probe`
        };
      }, streamingDocument('invite-hard-reload-stream-probe'));
      const expectedVideoPath = new URL(videoDetails.url, appOrigin + '/').pathname;
      const videoRequest = hardReloadPage.waitForRequest((request) => new URL(request.url()).pathname === expectedVideoPath, {timeout: 4_000});
      await hardReloadPage.evaluate((url) => {
        const video = document.createElement('video');
        video.muted = true;
        video.src = url;
        document.body.append(video);
        video.load();
      }, videoDetails.url);
      const requestedVideo = await videoRequest;
      expect(new URL(requestedVideo.url()).pathname).not.toMatch(/^\/stream\//);
      expect(videoDetails.supportsStreaming).toBe(false);
      expect(await recoveryReload).toBe('service-worker recovery');
    } finally {
      await hardReloadCdpSession.detach();
      await hardReloadPage.close();
    }
  } finally {
    await context.close();
    await edgeProxy.close();
  }
});

async function expectUnrelatedConnectionsBlocked(page: Page, httpsRequests: string[], webSocketRequests: string[], webSocketUrl: string) {
  const httpsRequestCount = httpsRequests.length;
  const webSocketRequestCount = webSocketRequests.length;
  const pageWebSocketRequests: string[] = [];
  page.on('websocket', (socket) => {
    if(socket.url() === webSocketUrl) pageWebSocketRequests.push(socket.url());
  });
  const blockedUris = await page.evaluate(async(url: string) => {
    const blocked: string[] = [];
    const listener = (event: SecurityPolicyViolationEvent) => {
      if(event.effectiveDirective === 'connect-src') blocked.push(event.blockedURI);
    };
    document.addEventListener('securitypolicyviolation', listener);
    const fetchAttempt = fetch('https://unrelated.example.test/probe', {mode: 'no-cors'}).catch((): void => {});
    const webSocketAttempt = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 500);
      const finish = () => {
        clearTimeout(timer);
        resolve();
      };
      try {
        const socket = new WebSocket(url);
        socket.addEventListener('open', () => {
          socket.close();
          finish();
        }, {once: true});
        socket.addEventListener('error', finish, {once: true});
        socket.addEventListener('close', finish, {once: true});
      } catch{
        finish();
      }
    });
    await Promise.all([fetchAttempt, webSocketAttempt]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    document.removeEventListener('securitypolicyviolation', listener);
    return blocked;
  }, webSocketUrl);

  expect(httpsRequests.slice(httpsRequestCount)).toEqual([]);
  expect(webSocketRequests.slice(webSocketRequestCount)).toEqual([]);
  expect(pageWebSocketRequests).toEqual([]);
  expect(blockedUris.some((uri) => uri.startsWith('https://unrelated.example.test'))).toBe(true);
}

test('private artifact blocks unrelated HTTPS and WSS in a private-target sign-in', async({page}, testInfo) => {
  test.skip(testInfo.project.name !== 'private-artifact-firefox', 'requires Firefox');
  const manifest = JSON.parse(readFileSync(resolve('dist/mtproto-target.json'), 'utf8')) as {mode: string, endpoint: string};
  if(manifest.mode !== 'private') throw new Error('private artifact browser test requires a private build');
  const privateEndpoint = new URL(manifest.endpoint);
  const serverHost = privateEndpoint.hostname;
  if(serverHost === APP_HOST) throw new Error('private artifact endpoint must differ from the picker host');

  return withPrivateArtifactWebSocketFixture(new URL('wss://localhost:18443/apiws'), (fixture) =>
    runPrivateArtifactFirefoxEgress(page, testInfo, privateEndpoint, fixture)
  );
});

async function runPrivateArtifactFirefoxEgress(
  page: Page,
  testInfo: TestInfo,
  privateEndpoint: URL,
  webSocketFixture: {unrelatedRequests: string[], unrelatedUrl: string}
) {
  const serverHost = privateEndpoint.hostname;
  const appBaseUrl = new URL(testInfo.project.use.baseURL as string);
  const appOrigin = appBaseUrl.origin;
  const edgeCsp = readDeploymentCsp();

  const rsaPublicKey = createPublicKey(readFileSync(resolve('scripts/fixtures/private-mtproto-public.pem')));
  const discovery = {
    version: 1,
    mtproto: {
      endpoint: `${serverHost}:2443`,
      dc_id: 2,
      rsa_spki: rsaPublicKey.export({format: 'der', type: 'spki'}).toString('base64')
    },
    websocket: {endpoint: privateEndpoint.href}
  };
  const discoveryRequests: string[] = [];
  const unrelatedHttpsRequests: string[] = [];
  const unrelatedWebSocketUrl = webSocketFixture.unrelatedUrl;
  const context = page.context();
  await context.addInitScript((endpointUrl: string) => {
    const NativeWebSocket = window.WebSocket;
    window.WebSocket = new Proxy(NativeWebSocket, {
      construct(target, args, newTarget) {
        if(args[0] !== endpointUrl) return Reflect.construct(target, args, newTarget);
        const socket = new EventTarget() as EventTarget & {readyState: number, close: () => void};
        socket.readyState = 0;
        socket.close = () => {
          socket.readyState = 3;
          socket.dispatchEvent(new Event('close'));
        };
        queueMicrotask(() => {
          socket.readyState = 1;
          socket.dispatchEvent(new Event('open'));
        });
        return socket;
      }
    });
  }, privateEndpoint.href);
  await context.route('**/*', async(route) => {
    const url = new URL(route.request().url());
    if(url.hostname === serverHost && url.pathname === '/.well-known/teagramd/client') {
      discoveryRequests.push(url.pathname);
      await route.fulfill({
        status: 200,
        headers: {
          'access-control-allow-origin': '*',
          'content-type': 'application/json'
        },
        body: JSON.stringify(discovery)
      });
      return;
    }
    if(url.protocol === 'https:' && [APP_HOST, serverHost].includes(url.hostname)) {
      const upstreamUrl = new URL(`${url.pathname}${url.search}`, appBaseUrl.origin);
      const response = await route.fetch({url: upstreamUrl.href, headers: {host: appBaseUrl.host}});
      await route.fulfill({
        response,
        headers: {...response.headers(), 'content-security-policy': edgeCsp}
      });
      return;
    }
    await route.continue();
  });
  await context.route('https://unrelated.example.test/**', async(route) => {
    unrelatedHttpsRequests.push(route.request().url());
    await route.fulfill({status: 200, body: 'unexpected HTTPS request'});
  });
  const cspViolations: string[] = [];
  page.on('console', (message) => {
    if(message.type() === 'error' && /violates the following directive|Refused to .* because it violates/i.test(message.text())) {
      cspViolations.push(message.text());
    }
  });
  await page.goto(appOrigin, {waitUntil: 'domcontentloaded'});

  await expect(page.locator('#auth-pages')).toBeVisible({timeout: 30_000});
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('meta[data-server-policy]'))
  .toHaveAttribute('content', `connect-src 'self' https://${serverHost} ${privateEndpoint.href} https://api.telegram.org;`);
  expect(await page.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__)).toBe(serverHost);
  expect(discoveryRequests).toEqual([]);
  expect(cspViolations).toEqual([]);
  await expectUnrelatedConnectionsBlocked(page, unrelatedHttpsRequests, webSocketFixture.unrelatedRequests, unrelatedWebSocketUrl);

  const pinnedPage = await context.newPage();
  const pinnedCspViolations: string[] = [];
  pinnedPage.on('console', (message) => {
    if(message.type() === 'error' && /violates the following directive|Refused to .* because it violates/i.test(message.text())) {
      pinnedCspViolations.push(message.text());
    }
  });
  await pinnedPage.goto(appOrigin, {waitUntil: 'domcontentloaded'});
  await expect(pinnedPage.locator('meta[data-server-policy]'))
  .toHaveAttribute('content', `connect-src 'self' https://${serverHost} ${privateEndpoint.href} https://api.telegram.org;`);
  expect(await pinnedPage.getByRole('dialog').count()).toBe(0);
  expect(pinnedCspViolations).toEqual([]);
  await expectUnrelatedConnectionsBlocked(pinnedPage, unrelatedHttpsRequests, webSocketFixture.unrelatedRequests, unrelatedWebSocketUrl);
  await pinnedPage.close();
}

test('isolates two server tabs when a custom server worker takes control', async({browser, page}, testInfo) => {
  test.setTimeout(90_000);
  const serverHttpUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_HTTP_URL;
  const serverWebSocketUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_WS_URL;
  const hasServerFixture = !!serverHttpUrl && !!serverWebSocketUrl;
  test.skip(!process.env.CI && !hasServerFixture, 'CI must provide the local Teagram server');
  if(!hasServerFixture) throw new Error('CI must provide the local Teagram server');

  let appOriginString = '';
  let localAppPort = '';
  let temporaryDirectory: string | undefined;
  const streamingDocId = '987654321';
  const connections: string[] = [];
  const webSocketRequests: string[] = [];
  const discoveryRequests: string[] = [];
  const discoveryErrors: string[] = [];
  const deploymentConfigRequests: string[] = [];
  const customPageNavigations: string[] = [];
  let customPage: Page | undefined;
  let sharePage: Page | undefined;
  let customServerId = '';
  let tlsServer: ReturnType<typeof createServer> | undefined;
  let tlsSocketTracker: ReturnType<typeof trackTlsServerSockets> | undefined;
  let tlsResponseClosed = false;
  let tlsResponseClose: Promise<void> | undefined;
  const tlsResponseErrors: Error[] = [];
  const fixtureResponses = new Set<ServerResponse>();
  let webSocketServer: WebSocketServer | undefined;
  let serveConfiguredDefaultServer = false;
  let tlsCleanupWait: string | undefined;
  const phaseDiagnostics: PhaseDiagnostic[] = [];
  const phaseTracker = createPhaseTracker((diagnostic) => {
    phaseDiagnostics.push(diagnostic);
    const description = JSON.stringify(diagnostic);
    console.info(`[custom-server-phase] ${description}`);
    testInfo.annotations.push({type: 'custom-server-phase', description});
  });
  const reportTlsLifecycle = (stage: string) => {
    console.info(`[custom-server-tls] ${JSON.stringify({
      stage,
      listening: tlsServer?.listening ?? false,
      clientResponseClosed: tlsResponseClosed,
      fixtureResponses: fixtureResponses.size,
      sockets: tlsSocketTracker?.snapshot() ?? {https: 0, websocket: 0},
      websocketClients: webSocketServer?.clients.size ?? 0
    })}`);
  };
  const phaseHeartbeat = setInterval(() => {
    phaseTracker.reportActive();
    if(tlsCleanupWait) reportTlsLifecycle(tlsCleanupWait);
  }, 5000);
  phaseHeartbeat.unref();
  const runPhase = <T>(name: string, operation: () => Promise<T> | T) => {
    return phaseTracker.run(name, () => test.step(name, operation));
  };
  const cleanupErrors: unknown[] = [];
  let testError: unknown;
  const runCleanup = async(name: string, operation: () => Promise<void> | void) => {
    try {
      await runPhase(name, operation);
    } catch(error) {
      cleanupErrors.push(error);
    }
  };

  try {
    await runPhase('setup', async() => {
      const appBaseUrl = new URL(testInfo.project.use.baseURL as string);
      const appOrigin = new URL(appBaseUrl);
      appOrigin.protocol = 'https:';
      appOrigin.hostname = APP_HOST;
      appOrigin.port = '';
      localAppPort = appBaseUrl.port;
      appOriginString = appOrigin.origin;
      temporaryDirectory = mkdtempSync(join(tmpdir(), 'teagram-custom-server-ws-'));
      const credentials = createTlsFixtureCredentials(temporaryDirectory, [SERVER_HOST, APP_HOST, DEFAULT_DISCOVERY_HOST]);

      // All three hosts resolve to this listener (see playwright.private-auth.config.ts) because
      // Playwright routing does not cover module imports inside the MTProto SharedWorker.
      webSocketServer = new WebSocketServer({noServer: true});
      tlsServer = createServer({
        key: readFileSync(credentials.privateKeyPath),
        cert: readFileSync(credentials.certificatePath)
      }, (request, response) => {
        const host = (request.headers.host || '').replace(/:\d+$/, '');
        const url = new URL(request.url || '/', `https://${host}`);
        if(host === APP_HOST && url.pathname === '/teagram-config.json' && serveConfiguredDefaultServer) {
          deploymentConfigRequests.push(`https://${host}${url.pathname}`);
          response.writeHead(200, {'cache-control': 'no-store', 'content-type': 'application/json'});
          response.end(JSON.stringify({server: APP_HOST, autoGuest: false}));
        } else if(host === APP_HOST && url.pathname === '/stream/__server-isolation-probe') {
          response.writeHead(200, {'content-type': 'text/plain'});
          response.end('network-default');
        } else if(url.pathname === '/.well-known/teagramd/client') {
          discoveryRequests.push(`https://${host}${url.pathname}`);
          if(host !== DEFAULT_DISCOVERY_HOST && host !== SERVER_HOST) {
            response.writeHead(404);
            response.end();
            return;
          }
          void fetch(`${serverHttpUrl}/.well-known/teagramd/client`).then(async(upstreamResponse) => {
            const body = await upstreamResponse.text();
            if(!upstreamResponse.ok) throw new Error(`local server discovery returned ${upstreamResponse.status}`);
            const discovery = JSON.parse(body) as {websocket?: {endpoint?: string}};
            if(discovery.websocket?.endpoint !== SERVER_WSS_ENDPOINT) {
              throw new Error(`local server discovery advertises ${discovery.websocket?.endpoint}, expected ${SERVER_WSS_ENDPOINT}`);
            }
            response.writeHead(upstreamResponse.status, Object.fromEntries(upstreamResponse.headers));
            response.end(body);
          }).catch((error: Error) => {
            discoveryErrors.push(error.message);
            response.writeHead(502);
            response.end();
          });
        } else if(host === APP_HOST) {
          const upstream = httpRequest({
            host: 'localhost',
            port: localAppPort,
            method: request.method,
            path: request.url,
            headers: {...request.headers, host: `localhost:${localAppPort}`}
          }, (upstreamResponse) => {
            const headers = {...upstreamResponse.headers};
            if(url.pathname === '/') {
              headers['content-security-policy'] = 'script-src \'self\' \'wasm-unsafe-eval\'; worker-src \'self\' blob:';
            }
            response.writeHead(upstreamResponse.statusCode || 502, headers);
            upstreamResponse.pipe(response);
          });
          upstream.on('error', () => response.destroy());
          request.pipe(upstream);
        } else if(host === SERVER_HOST && url.pathname === '/__fixture/open-connection') {
          fixtureResponses.add(response);
          response.once('close', () => fixtureResponses.delete(response));
          holdTlsResponseOpen(response);
        } else {
          response.writeHead(404);
          response.end();
        }
      });
      tlsSocketTracker = trackTlsServerSockets(tlsServer);
      tlsServer.on('upgrade', (request, socket, head) => {
        tlsSocketTracker!.markUpgrade(socket);
        const host = (request.headers.host || '').replace(/:\d+$/, '');
        webSocketRequests.push(`wss://${host}${request.url}`);
        if(request.url !== '/apiws') {
          socket.destroy();
          return;
        }
        connections.push(request.headers.origin || '');
        webSocketServer!.handleUpgrade(request, socket, head, (client) => {
          const upstream = new WebSocket(serverWebSocketUrl, {
            headers: {origin: request.headers.origin || ''}
          });
          const pending: Array<{data: Buffer | ArrayBuffer | Buffer[], binary: boolean}> = [];
          client.on('message', (data, binary) => {
            if(upstream.readyState === WebSocket.OPEN) upstream.send(data, {binary});
            else pending.push({data, binary});
          });
          upstream.on('open', () => {
            for(const message of pending) upstream.send(message.data, {binary: message.binary});
            pending.length = 0;
          });
          upstream.on('message', (data, binary) => {
            if(client.readyState === WebSocket.OPEN) client.send(data, {binary});
          });
          client.on('close', () => upstream.close());
          upstream.on('close', () => client.close());
          client.on('error', () => upstream.close());
          upstream.on('error', () => client.close(1011, 'local Teagram server unavailable'));
        });
      });

      await new Promise<void>((resolve, reject) => {
        tlsServer!.once('error', reject);
        tlsServer!.listen(18443, '127.0.0.1', resolve);
      });
      // Keep an HTTPS response open through sign-in so TLS teardown has a live connection to release.
      const tlsResponse = await new Promise<IncomingMessage>((resolve, reject) => {
        const request = httpsRequest({
          host: '127.0.0.1',
          port: 18443,
          path: '/__fixture/open-connection',
          servername: SERVER_HOST,
          rejectUnauthorized: false,
          headers: {host: SERVER_HOST}
        }, resolve);
        request.once('error', reject);
        request.end();
      });
      tlsResponse.on('error', (error) => tlsResponseErrors.push(error));
      tlsResponseClose = new Promise<void>((resolve) => {
        tlsResponse.once('close', () => {
          tlsResponseClosed = true;
          resolve();
        });
      });
      tlsResponse.resume();

      await page.context().route('**/*', (route) => {
        const {hostname} = new URL(route.request().url());
        return hostname === APP_HOST || hostname === SERVER_HOST || hostname === DEFAULT_DISCOVERY_HOST ? route.continue() : route.abort();
      });

      await page.goto(appOriginString, {waitUntil: 'domcontentloaded'});
      expect(new URL(page.url()).origin).toBe(appOriginString);
      expect(await page.evaluate(() => isSecureContext && !!crypto.subtle)).toBe(true);

      await waitForAppSignInCard(page);
      await expect(page.locator('#auth-pages')).toBeVisible({timeout: 30_000});
      await expect(page.getByRole('textbox', {name: 'Server address'})).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await waitForServiceWorkerServerId(page, 'default');
    });

    await runPhase('streaming: default tab', async() => {
      await expect.poll(() => page.evaluate(async(doc) => {
        const saved = await (window as any).rootScope.managers.appDocsManager.saveDoc(doc);
        return saved.supportsStreaming;
      }, streamingDocument(streamingDocId))).toBe(true);
    });

    await runPhase('default username/password sign-in and Saved Messages open', async() => {
      // Sign in from a copy of the selected-server state in its own context, so the tabs the later phases use stay signed out.
      const signInContext = await browser.newContext({ignoreHTTPSErrors: true, storageState: await page.context().storageState({})});
      try {
        await signInContext.route('**/*', (route) => {
          const {hostname} = new URL(route.request().url());
          return hostname === APP_HOST || hostname === SERVER_HOST || hostname === DEFAULT_DISCOVERY_HOST ? route.continue() : route.abort();
        });
        const signInPage = await signInContext.newPage();
        await signInPage.goto(appOriginString, {waitUntil: 'domcontentloaded'});
        const auth = signInPage.locator('#auth-pages');
        await waitForAppSignInCard(signInPage);
        await expect(auth.getByRole('textbox', {name: 'Username'})).toBeVisible({timeout: 30_000});
        const warmup = await signInPage.evaluate(async(username) => {
          const moduleUrl = new URL('/src/pages/privateUsernameAuth.ts', window.location.origin).href;
          const {authenticatePrivateUsername} = await import(moduleUrl);
          const apiManager = (window as any).rootScope.managers.apiManager;
          return authenticatePrivateUsername(username, (method: any, params: any, options?: any) => {
            return options ? apiManager.invokeApi(method, params, options) : apiManager.invokeApi(method, params);
          });
        }, SERVER_USER);
        expect(warmup).toMatchObject({kind: 'password'});
        expect(deleteUnboundCustomServerAuthKeys()).toBeGreaterThan(0);

        await auth.getByRole('textbox', {name: 'Username'}).fill(SERVER_USER);
        await auth.getByRole('button', {name: 'Next'}).click();
        const password = auth.locator('input[name="notsearch_password"]');
        await expect(password).toBeVisible({timeout: 30_000});
        await password.fill(SERVER_PASSWORD);
        await auth.getByRole('button', {name: 'Next'}).click();
        await expect(signInPage.locator('#page-chats')).toBeVisible({timeout: 60_000});
        const userId = await signInPage.evaluate(() => String((window as any).rootScope.myId));
        expect(Number(userId)).toBeGreaterThan(0);

        // Selection and bootstrap each resolve the profile, so more than one fetch is expected; all must hit the server host.
        expect(discoveryRequests.length).toBeGreaterThan(0);
        expect(discoveryRequests.every((url) => url === `https://${DEFAULT_DISCOVERY_HOST}/.well-known/teagramd/client`)).toBe(true);
        expect(webSocketRequests).toContain(SERVER_WSS_ENDPOINT);
        expect(webSocketRequests).not.toContain(`wss://${APP_HOST}/apiws`);
        expect(await signInPage.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_ID__)).toBe('default');
        const getSavedState = () => signInPage.evaluate((host) => ({
          choice: localStorage.getItem('teagram.server-choice.v1'),
          activeId: localStorage.getItem('teagram.active-server-id.v1'),
          target: JSON.parse(localStorage.getItem('teagram.server-target.v1') || 'null'),
          pin: JSON.parse(localStorage.getItem('teagram.server-pins.v1') || '{}')[host]
        }), APP_HOST);
        const savedState = await getSavedState();
        expect(savedState).toMatchObject({
          choice: APP_HOST,
          activeId: 'default',
          target: {host: APP_HOST},
          pin: {host: APP_HOST, endpoint: SERVER_WSS_ENDPOINT}
        });

        const getPersistedAccountState = (targetPage: Page) => targetPage.evaluate(async() => {
          const moduleUrl = new URL('/src/lib/accounts/accountController.ts', window.location.origin).href;
          const {AccountController} = await import(moduleUrl);
          const account = await AccountController.get(1);
          const authKeys = Object.entries(account).filter(([key, value]) => /^dc\d+_auth_key$/.test(key) && typeof value === 'string');
          const authKeyDigests = await Promise.all(authKeys.map(async([key, value]) => {
            const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value as string));
            const fingerprint = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
            return [key, fingerprint];
          }));
          return {userId: String(account.userId), authKeyDigests};
        });
        const accountState = await getPersistedAccountState(signInPage);
        expect(accountState.userId).toBe(userId);
        expect(accountState.authKeyDigests.length).toBeGreaterThan(0);

        await signInPage.waitForFunction(() => {
          const manager = (window as any).appImManager;
          return manager?.chats?.length > 0 && manager.chat?.container?.isConnected;
        }, undefined, {timeout: 60_000});
        await signInPage.evaluate(async() => {
          const appImManager = (window as any).appImManager;
          await appImManager.setPeer({peerId: appImManager.myId});
        });
        const savedMessagesChat = signInPage.locator('#column-center .chat.active');
        await expect(savedMessagesChat).toBeVisible({timeout: 60_000});
        await expect(savedMessagesChat.locator('.topbar .user-title')).toContainText('Saved Messages', {timeout: 60_000});

        const hostAndPath = (requests: string[]) => requests.map((request) => {
          const {hostname, pathname} = new URL(request);
          return {hostname, pathname};
        });
        const discoveryRoutes = hostAndPath(discoveryRequests);
        const webSocketRoutes = hostAndPath(webSocketRequests);
        expect(discoveryRoutes).toContainEqual({hostname: DEFAULT_DISCOVERY_HOST, pathname: '/.well-known/teagramd/client'});
        expect(discoveryRoutes).not.toContainEqual({hostname: APP_HOST, pathname: '/.well-known/teagramd/client'});
        expect(webSocketRoutes).toContainEqual({hostname: SERVER_HOST, pathname: '/apiws'});
        expect(webSocketRoutes).not.toContainEqual({hostname: APP_HOST, pathname: '/apiws'});

        // The base release stored the default profile unprefixed in account1, with legacy auth
        // mirrors and server selection metadata in their existing localStorage keys.
        const baseReleaseAccount = await signInPage.evaluate(async() => {
          const moduleUrl = new URL('/src/lib/accounts/accountController.ts', window.location.origin).href;
          const {AccountController} = await import(moduleUrl);
          const account = await AccountController.get(1);
          const baseReleaseFields = new Set([
            'auth_key_fingerprint',
            'push_key',
            'push_key_fingerprint',
            'userId',
            'newAccountUserId',
            'dcId',
            'date'
          ]);
          return Object.fromEntries(Object.entries(account).filter(([key]) =>
            baseReleaseFields.has(key) || /^dc\d+_(auth_key|server_salt)$/.test(key)
          ));
        });
        expect(String(baseReleaseAccount.userId)).toBe(userId);
        const legacyAuthStorage = Object.entries(baseReleaseAccount)
        .filter(([key]) => /^dc\d+_(auth_key|server_salt)$/.test(key))
        .map(([name, value]) => ({name, value: JSON.stringify(value)}));
        expect(legacyAuthStorage.filter(({name}) => /_auth_key$/.test(name))).not.toHaveLength(0);
        const baseReleaseStorageState = {
          cookies: [] as never[],
          origins: [{
            origin: appOriginString,
            localStorage: [
              {name: 'account1', value: JSON.stringify(baseReleaseAccount)},
              ...legacyAuthStorage,
              {name: 'auth_key_fingerprint', value: JSON.stringify(baseReleaseAccount.auth_key_fingerprint)},
              {name: 'user_auth', value: JSON.stringify({
                date: baseReleaseAccount.date,
                id: baseReleaseAccount.userId,
                dcID: baseReleaseAccount.dcId || 0
              })},
              {name: 'dc', value: JSON.stringify(baseReleaseAccount.dcId)},
              {name: 'number_of_accounts', value: JSON.stringify(1)},
              {name: 'teagram.server-choice.v1', value: APP_HOST},
              {name: 'teagram.active-server-id.v1', value: 'default'},
              {name: 'teagram.server-target.v1', value: JSON.stringify(savedState.target)},
              {name: 'teagram.server-pins.v1', value: JSON.stringify({[APP_HOST]: savedState.pin})}
            ]
          }]
        };
        const upgradeContext = await browser.newContext({
          ignoreHTTPSErrors: true,
          storageState: baseReleaseStorageState
        });
        try {
          await upgradeContext.route('**/*', (route) => {
            const {hostname} = new URL(route.request().url());
            return hostname === APP_HOST || hostname === SERVER_HOST || hostname === DEFAULT_DISCOVERY_HOST ? route.continue() : route.abort();
          });
          const upgradePage = await upgradeContext.newPage();
          await upgradePage.goto(appOriginString, {waitUntil: 'domcontentloaded'});
          await expect(upgradePage.locator('#page-chats')).toBeVisible({timeout: 60_000});
          await expect(upgradePage.locator('#auth-pages')).toHaveCount(0);
          await expect(upgradePage.getByRole('dialog')).toHaveCount(0);
          await expect(upgradePage.getByText('Server identity changed', {exact: true})).toHaveCount(0);
          expect(await upgradePage.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_ID__)).toBe('default');
          expect(await upgradePage.evaluate(() => String((window as any).rootScope.myId))).toBe(userId);
          expect(await getPersistedAccountState(upgradePage)).toEqual(accountState);
          expect(await upgradePage.evaluate((host) => ({
            choice: localStorage.getItem('teagram.server-choice.v1'),
            activeId: localStorage.getItem('teagram.active-server-id.v1'),
            target: JSON.parse(localStorage.getItem('teagram.server-target.v1') || 'null'),
            pin: JSON.parse(localStorage.getItem('teagram.server-pins.v1') || '{}')[host]
          }), APP_HOST)).toEqual(savedState);
          expect(hostAndPath(discoveryRequests)).not.toContainEqual({hostname: APP_HOST, pathname: '/.well-known/teagramd/client'});
          expect(hostAndPath(webSocketRequests)).not.toContainEqual({hostname: APP_HOST, pathname: '/apiws'});
        } finally {
          await upgradeContext.close();
        }

        // Keep configured-default startup covered separately from the saved-profile upgrade path.
        serveConfiguredDefaultServer = true;
        const configuredDiscoveryStart = discoveryRequests.length;
        const configuredDefaultContext = await browser.newContext({ignoreHTTPSErrors: true});
        try {
          await configuredDefaultContext.route('**/*', (route) => {
            const {hostname} = new URL(route.request().url());
            return hostname === APP_HOST || hostname === SERVER_HOST || hostname === DEFAULT_DISCOVERY_HOST ? route.continue() : route.abort();
          });
          const configuredDefaultPage = await configuredDefaultContext.newPage();
          await configuredDefaultPage.goto(appOriginString, {waitUntil: 'domcontentloaded'});
          await expect(configuredDefaultPage.locator('#auth-pages')).toBeVisible({timeout: 60_000});
          await expect.poll(() => discoveryRequests.slice(configuredDiscoveryStart)).toContain(
            `https://${DEFAULT_DISCOVERY_HOST}/.well-known/teagramd/client`
          );
          expect(deploymentConfigRequests).toContain(`https://${APP_HOST}/teagram-config.json`);
          expect(await configuredDefaultPage.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_ID__)).toBe('default');
          expect(hostAndPath(discoveryRequests.slice(configuredDiscoveryStart))).toContainEqual({
            hostname: DEFAULT_DISCOVERY_HOST,
            pathname: '/.well-known/teagramd/client'
          });
        } finally {
          serveConfiguredDefaultServer = false;
          await configuredDefaultContext.close();
        }

        const rejectedFragmentContext = await browser.newContext({
          ignoreHTTPSErrors: true,
          storageState: baseReleaseStorageState
        });
        try {
          await rejectedFragmentContext.route('**/*', (route) => {
            const {hostname} = new URL(route.request().url());
            return hostname === APP_HOST || hostname === SERVER_HOST || hostname === DEFAULT_DISCOVERY_HOST ? route.continue() : route.abort();
          });
          const rejectedFragmentPage = await rejectedFragmentContext.newPage();
          await rejectedFragmentPage.goto(`${appOriginString}/#~ZQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f`, {waitUntil: 'domcontentloaded'});
          await expect(rejectedFragmentPage.locator('#page-chats')).toBeVisible({timeout: 60_000});
          await expect(rejectedFragmentPage.getByRole('dialog')).toHaveCount(0);
          await expect.poll(() => rejectedFragmentPage.evaluate(() => location.hash)).toBe('');
          expect(await rejectedFragmentPage.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_ID__)).toBe('default');
        } finally {
          await rejectedFragmentContext.close();
        }
      } finally {
        serveConfiguredDefaultServer = false;
        await signInContext.close();
      }
    });

    await runPhase('worker takeover', async() => {
      // Keep the running tab's active context but let the next tab start a fresh server choice.
      await page.evaluate(() => localStorage.removeItem('teagram.server-choice.v1'));
      customPage = await page.context().newPage();
      const customPageMainFrame = customPage.mainFrame();
      customPage.on('framenavigated', (frame) => {
        if(frame === customPageMainFrame) customPageNavigations.push(frame.url());
      });
      await customPage.goto(appOriginString, {waitUntil: 'domcontentloaded'});
      expect(await customPage.evaluate(() => isSecureContext && !!crypto.subtle)).toBe(true);

      await expect(customPage.locator('#auth-pages')).toBeVisible({timeout: 30_000});
      await customPage.getByRole('button', {name: 'Use another server'}).click();
      const hostInput = customPage.getByRole('textbox', {name: 'Server address'});
      await expect(hostInput).toHaveValue('');
      await hostInput.fill(SERVER_HOST);
      await customPage.getByRole('button', {name: 'Create account', exact: true}).click();

      const confirm = customPage.getByRole('dialog', {name: 'Confirm this server'});
      await expect(confirm.getByText(SERVER_HOST, {exact: true})).toBeVisible();
      expect(discoveryErrors).toEqual([]);
      await expect(confirm.getByText('Server fingerprint')).toBeVisible();
      await confirm.getByRole('button', {name: 'Confirm', exact: true}).click();

      await expect(customPage.getByRole('dialog')).toHaveCount(0);
      // the choice reloads the page, so wait in a way that outlives the navigation
      await customPage.waitForFunction((host) => (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ === host, SERVER_HOST, {timeout: 20_000});
      customServerId = await customPage.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_ID__ as string);
      await waitForServiceWorkerServerId(page, customServerId, 'default');
      await waitForServiceWorkerServerId(customPage, customServerId);
    });

    await runPhase('identity handshake', async() => {
      const handshake = await page.evaluate((serverId) => new Promise((resolve, reject) => {
        const controller = navigator.serviceWorker.controller;
        if(!controller) return reject(new Error('custom server worker did not take control'));

        const channel = new MessageChannel();
        const timer = setTimeout(() => reject(new Error('service worker identity check timed out')), 5000);
        channel.port1.onmessage = (event) => {
          clearTimeout(timer);
          resolve(event.data);
        };
        controller.postMessage({type: 'teagram:server-handshake', serverId}, [channel.port2]);
      }), 'default');
      expect(handshake).toEqual({serverId: customServerId, accepted: false});
    });

    await runPhase('streaming isolation', async() => {
      await expect.poll(() => page.evaluate(async(doc) => {
        const saved = await (window as any).rootScope.managers.appDocsManager.saveDoc(doc);
        return saved.supportsStreaming;
      }, streamingDocument(streamingDocId))).toBe(false);

      const streamProbe = await page.evaluate(async() => {
        const response = await fetch('/stream/__server-isolation-probe');
        return {status: response.status, body: await response.text()};
      });
      expect(streamProbe).toEqual({status: 200, body: 'network-default'});
    });

    await runPhase('iframe download', async() => {
      const iframeDownload = await customPage!.evaluate(async({doc}) => {
        const appDownloadManager = (window as any).appDownloadManager;
        const previousManagers = appDownloadManager.managers;
        const serviceMessagePort = (window as any).apiManagerProxy.serviceMessagePort;
        let iframeResult: Promise<{serverId: string | null, text: string}>;

        // downloadToDisc calls this only after the service worker reported the iframe
        // request. Do not listen for downloadRequestReceived here: a port invoke reaches
        // only the first listener, which would starve downloadToDisc and force the fallback.
        appDownloadManager.managers = {
          apiFileManager: {
            downloadMedia: async(options: {downloadId?: string}) => {
              if(!options.downloadId) throw new Error('download fell back without the service worker');
              const iframe = Array.from(document.querySelectorAll('iframe')).find((candidate) => {
                return new URL(candidate.src).pathname === `/d/${options.downloadId}`;
              });
              if(!iframe) throw new Error('download iframe is missing');
              iframeResult = new Promise((resolve, reject) => {
                const timeout = window.setTimeout(() => reject(new Error('service worker did not finish the iframe download')), 10_000);
                iframe.addEventListener('load', () => {
                  clearTimeout(timeout);
                  resolve({
                    serverId: new URL(iframe.src).searchParams.get('__tg_server'),
                    text: iframe.contentDocument?.body.textContent?.trim() || ''
                  });
                }, {once: true});
              });

              // Cover a slow cross-worker handoff that outlasts the service worker's old 1.5s wait.
              await new Promise<void>((resolve) => window.setTimeout(resolve, 1750));
              const download = await serviceMessagePort.invoke('download', {
                id: options.downloadId,
                headers: {'content-type': 'text/plain'}
              }, true);
              await serviceMessagePort.invoke('downloadChunk', {
                id: options.downloadId,
                chunk: new TextEncoder().encode('iframe-download-ok')
              });
              await serviceMessagePort.invoke('downloadFinalize', options.downloadId);
              await download.result;
              return new Blob(['download-complete'], {type: 'text/plain'});
            }
          }
        };

        try {
          await appDownloadManager.downloadToDisc({media: doc, fileName: 'custom-server-iframe-download.txt'});
          return await iframeResult;
        } finally {
          appDownloadManager.managers = previousManagers;
        }
      }, {doc: streamingDocument('987654322')});
      expect(iframeDownload).toEqual({serverId: customServerId, text: 'iframe-download-ok'});
    });

    await runPhase('sharing', async() => {
      sharePage = await page.context().newPage();
      await sharePage.setContent('<form method="post" enctype="multipart/form-data"><input name="title"><input name="text"><input name="url"></form>');
      await sharePage.evaluate((action) => {
        const form = document.querySelector('form')!;
        (form.elements.namedItem('title') as HTMLInputElement).value = 'Share target title';
        (form.elements.namedItem('text') as HTMLInputElement).value = 'Share target text';
        (form.elements.namedItem('url') as HTMLInputElement).value = 'https://example.test/shared';
        form.action = action;
        form.submit();
      }, `${appOriginString}/share/`);
      // The remembered, pinned server opens directly, without a second prompt.
      await expect(sharePage.locator('#auth-pages')).toBeVisible({timeout: 30_000});
      await expect(sharePage.getByRole('dialog')).toHaveCount(0);
      expect(await sharePage.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__)).toBe(SERVER_HOST);
      await expect.poll(() => sharePage!.evaluate(() => {
        const share = (window as any).apiManagerProxy.share;
        return share && {title: share.title, text: share.text, url: share.url};
      }), {timeout: 10_000}).toEqual({
        title: 'Share target title',
        text: 'Share target text',
        url: 'https://example.test/shared'
      });
      expect(await page.evaluate(() => (window as any).apiManagerProxy.share)).toBeUndefined();
    });

    await runPhase('username/password sign-in', async() => {
      const auth = customPage!.locator('#auth-pages');
      await expect(auth.getByRole('textbox', {name: 'Username'})).toBeVisible({timeout: 30_000});
      expect(customPageNavigations.some((url) => new URL(url).searchParams.has('swfix'))).toBe(false);
      const pinnedServerField = auth.getByRole('textbox', {name: 'Server address'});
      await expect(pinnedServerField).toHaveValue(SERVER_HOST);
      await expect(pinnedServerField).toHaveJSProperty('readOnly', true);
      await expect(auth.getByRole('button', {name: 'Use another server'})).toBeVisible();

      await auth.getByRole('button', {name: 'Use another server'}).click();
      await expect(auth.getByRole('button', {name: 'Cancel', exact: true})).toBeVisible();
      await auth.getByRole('button', {name: 'Cancel', exact: true}).click();
      await expect(auth.getByRole('button', {name: 'Use another server'})).toBeVisible();
      await expect(auth.getByRole('textbox', {name: 'Username'})).toBeEnabled();

      const warmup = await customPage!.evaluate(async(username) => {
        const moduleUrl = new URL('/src/pages/privateUsernameAuth.ts', window.location.origin).href;
        const {authenticatePrivateUsername} = await import(moduleUrl);
        const apiManager = (window as any).rootScope.managers.apiManager;
        return authenticatePrivateUsername(username, (method: any, params: any, options?: any) => {
          return options ? apiManager.invokeApi(method, params, options) : apiManager.invokeApi(method, params);
        });
      }, SERVER_USER);
      expect(warmup).toMatchObject({kind: 'password'});
      expect(deleteUnboundCustomServerAuthKeys()).toBeGreaterThan(0);

      await auth.getByRole('textbox', {name: 'Username'}).fill(SERVER_USER);
      await auth.getByRole('button', {name: 'Next'}).click();

      const password = auth.locator('input[name="notsearch_password"]');
      await expect(password).toBeVisible({timeout: 30_000});
      await password.fill(SERVER_PASSWORD);
      await auth.getByRole('button', {name: 'Next'}).click();
      await expect(customPage!.locator('#page-chats')).toBeVisible({timeout: 60_000});
      expect(connections.length).toBeGreaterThan(0);
      expect(connections.every((origin) => origin === 'https://web.teagram.io')).toBe(true);
      expect(tlsResponseClosed).toBe(false);
    });
  } catch(error) {
    testError = error;
    throw error;
  } finally {
    await runCleanup('cleanup: close share tab', async() => {
      if(sharePage) await sharePage.close();
    });
    await runCleanup('cleanup: close custom tab', async() => {
      if(customPage) await customPage.close();
    });
    await runCleanup('cleanup: close default tab', async() => {
      await page.close();
    });
    await runCleanup('cleanup: terminate WebSocket clients', () => {
      if(!webSocketServer) return;
      for(const client of webSocketServer.clients) client.terminate();
    });
    await runCleanup('cleanup: close WebSocket server', async() => {
      if(!webSocketServer) return;
      await new Promise<void>((resolve, reject) => {
        webSocketServer!.close((error) => error ? reject(error) : resolve());
      });
    });
    await runCleanup('cleanup: close TLS server', async() => {
      const server = tlsServer;
      if(!server?.listening) return;
      tlsCleanupWait = 'listener-close requested';
      reportTlsLifecycle(tlsCleanupWait);
      await closeTlsServer(server, tlsSocketTracker, (stage) => {
        tlsCleanupWait = `server.close ${stage}`;
        reportTlsLifecycle(tlsCleanupWait);
      });
      reportTlsLifecycle('listener and tracked socket shutdown resolved');
      tlsCleanupWait = 'held-response-close pending';
      reportTlsLifecycle(tlsCleanupWait);
      if(tlsResponseClose) await tlsResponseClose;
      tlsCleanupWait = 'connection-count verification pending';
      reportTlsLifecycle('held-response-close resolved');
      reportTlsLifecycle(tlsCleanupWait);
      if(server.listening) throw new Error('TLS fixture server remained open after cleanup');
      const remainingConnections = await getTlsConnectionCount(server);
      const remainingSockets = tlsSocketTracker?.snapshot() ?? {https: 0, websocket: 0};
      tlsCleanupWait = undefined;
      reportTlsLifecycle(`connection-count verified: ${remainingConnections}; sockets: ${JSON.stringify(remainingSockets)}`);
      if(remainingConnections) throw new Error(`TLS fixture retained ${remainingConnections} connections after cleanup`);
      if(remainingSockets.https || remainingSockets.websocket) throw new Error('TLS fixture retained sockets after cleanup');
    });
    await runCleanup('cleanup: remove temporary directory', () => {
      if(!temporaryDirectory) return;
      rmSync(temporaryDirectory, {recursive: true, force: true});
      if(existsSync(temporaryDirectory)) throw new Error('temporary TLS key directory remains after cleanup');
    });
    clearInterval(phaseHeartbeat);
    if(cleanupErrors.length) {
      throw Object.assign(new Error('custom-server test cleanup failed'), {
        cause: testError,
        errors: cleanupErrors
      });
    }
  }

  const completedPhases = phaseDiagnostics
    .filter((diagnostic) => diagnostic.status === 'completed')
    .map((diagnostic) => diagnostic.phase);
  expect(completedPhases).toEqual([
    'setup',
    'streaming: default tab',
    'default username/password sign-in and Saved Messages open',
    'worker takeover',
    'identity handshake',
    'streaming isolation',
    'iframe download',
    'sharing',
    'username/password sign-in',
    'cleanup: close share tab',
    'cleanup: close custom tab',
    'cleanup: close default tab',
    'cleanup: terminate WebSocket clients',
    'cleanup: close WebSocket server',
    'cleanup: close TLS server',
    'cleanup: remove temporary directory'
  ]);
  expect(phaseDiagnostics.every(({elapsedMs}) => Number.isFinite(elapsedMs) && elapsedMs >= 0)).toBe(true);
  expect(tlsResponseClosed).toBe(true);
  expect(hasOnlyConnectionResetErrors(tlsResponseErrors)).toBe(true);
  expect(phaseDiagnostics.every((diagnostic) => Object.keys(diagnostic).sort().join(',') === 'elapsedMs,lastCompletedPhase,phase,status')).toBe(true);
  expect(testInfo.annotations
    .filter((annotation) => annotation.type === 'custom-server-phase')
    .map((annotation) => annotation.description))
    .toEqual(phaseDiagnostics.map((diagnostic) => JSON.stringify(diagnostic)));
});

for(const failure of [
  {name: 'HTTP failure', status: 503, body: '{}', message: 'Teagram deployment configuration failed (503)'},
  {name: 'invalid JSON', status: 200, body: '{', message: 'Teagram deployment configuration is invalid JSON'}
]) {
  test(`fails closed on deployment config ${failure.name}`, async({page}, testInfo) => {
    await page.route('**/teagram-config.json', (route) => route.fulfill({
      status: failure.status,
      contentType: 'application/json',
      body: failure.body
    }));

    await page.goto('/', {waitUntil: 'domcontentloaded'});

    await expect(page.getByRole('heading', {name: 'Could not start Teagram Web'})).toBeVisible({timeout: 10_000});
    await expect(page.getByRole('alert')).toHaveText(failure.message);
    await expect(page.locator('#auth-pages')).toHaveCount(0);
    const screenshot = testInfo.outputPath('startup-error.png');
    await page.screenshot({path: screenshot});
    await testInfo.attach('startup-error', {path: screenshot, contentType: 'image/png'});
  });
}

test('creates a guest on the real custom server without Turnstile and restores it after reload', async({page}, testInfo) => {
  test.setTimeout(120_000);
  const serverHttpUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_HTTP_URL;
  const serverWebSocketUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_WS_URL;
  const hasServerFixture = !!serverHttpUrl && !!serverWebSocketUrl;
  test.skip(!process.env.CI && !hasServerFixture, 'CI must provide the local Teagram server');
  if(!hasServerFixture) throw new Error('CI must provide the local Teagram server');

  await expectGuestSignupFixture(serverHttpUrl);
  const {appPort, appOrigin} = getGuestSignupApp(testInfo);
  const guestFlow = await setupGuestSignupFlow({
    appPort,
    appOrigin,
    serverHttpUrl,
    serverWebSocketUrl,
    discoveryHost: SERVER_HOST,
    directoryPrefix: 'teagram-real-custom-guest-signup-'
  });

  try {
    await guestFlow.prepareContext(page.context());
    await guestFlow.routeContext(page.context());
    await guestFlow.signUpGuest(page, testInfo, SERVER_HOST);
    const guestUserId = await page.evaluate(() => String((window as any).rootScope.myId));
    expect(Number(guestUserId)).toBeGreaterThan(0);
    const readStoredGuestUserId = () => page.evaluate(() => {
      const account = Object.entries(localStorage).find(([key]) => key === 'account1' || key.endsWith(':account1'))?.[1];
      if(!account) return '0';
      try {
        return String(JSON.parse(account).userId || '0');
      } catch{
        return '0';
      }
    });
    await expect.poll(readStoredGuestUserId).toBe(guestUserId);

    await page.reload({waitUntil: 'domcontentloaded'});
    await expect(page.locator('#page-chats')).toBeVisible({timeout: 60_000});
    await expect(page.locator('#auth-pages')).toHaveCount(0);
    await expect.poll(readStoredGuestUserId).toBe(guestUserId);
    const authorizationState = await page.evaluate(async() => {
      const result = await (window as any).rootScope.managers.appAccountManager.getAuthorizations();
      return {type: result._, count: result.authorizations.length};
    });
    expect(authorizationState.type).toBe('account.authorizations');
    expect(authorizationState.count).toBeGreaterThan(0);
    expect(guestFlow.turnstileRequests).toEqual([]);
  } finally {
    try {
      await page.close();
      await page.context().unrouteAll({behavior: 'wait'});
    } finally {
      await guestFlow.edgeProxy.close();
    }
  }
});

test('opens a hosted invite only after consent and signs up on its named server', async({page}, testInfo) => {
  test.setTimeout(240_000);
  const serverHttpUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_HTTP_URL;
  const serverWebSocketUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_WS_URL;
  const hasServerFixture = !!serverHttpUrl && !!serverWebSocketUrl;
  test.skip(!process.env.CI && !hasServerFixture, 'CI must provide the local Teagram server');
  if(!hasServerFixture) throw new Error('CI must provide the local Teagram server');

  const handle = `hosted_invite_${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const inviteSecret = issueRegistrationInvite(handle);
  const fragment = encodeHostedInviteFragment(SERVER_HOST, inviteSecret);
  await expectCustomServerFixture(serverHttpUrl);
  const {appPort, appOrigin} = getGuestSignupApp(testInfo);
  const guestFlow = await setupGuestSignupFlow({
    appPort,
    appOrigin,
    serverHttpUrl,
    serverWebSocketUrl,
    discoveryHost: SERVER_HOST,
    directoryPrefix: 'teagram-hosted-invite-signup-'
  });
  const browserRequests: string[] = [];

  try {
    await guestFlow.prepareContext(page.context());
    await guestFlow.routeContext(page.context());
    await installHostedInviteAuthCallRecorder(page.context());
    page.context().on('request', (request) => {
      browserRequests.push(`${request.url()}\n${request.postData() || ''}`);
    });

    await page.goto(`${appOrigin.origin}/?noServiceWorker=1${fragment}`, {waitUntil: 'domcontentloaded'});
    const sourceConfirmation = page.getByRole('dialog', {name: 'Open link on another server'});
    await expect(sourceConfirmation.getByText(SERVER_HOST, {exact: true})).toBeVisible({timeout: 60_000});
    expect(await page.evaluate(() => location.hash)).toBe('');
    expect(guestFlow.backendTraffic).toEqual([]);
    await page.screenshot({path: testInfo.outputPath('hosted-invite-source-consent.png')});

    const targetPagePromise = page.context().waitForEvent('page', {timeout: 30_000});
    await sourceConfirmation.getByRole('button', {name: 'Confirm and open', exact: true}).click();
    const target = await targetPagePromise;
    const targetConfirmation = target.getByRole('dialog', {name: 'Confirm this server'});
    await expect(targetConfirmation.getByText(SERVER_HOST, {exact: true})).toBeVisible({timeout: 90_000});
    expect(guestFlow.backendTraffic.some(({kind, host}) => kind === 'discovery' && host === SERVER_HOST)).toBe(true);
    expect(guestFlow.backendTraffic.some(({kind}) => kind === 'websocket')).toBe(false);
    expect(await target.evaluate(() => (window as any).__hostedInviteAuthCalls || [])).toEqual([]);
    await target.screenshot({path: testInfo.outputPath('hosted-invite-server-identity-confirmation.png')});
    await targetConfirmation.getByRole('button', {name: 'Confirm', exact: true}).click();

    const auth = target.locator('#auth-pages');
    await expect(auth.getByRole('textbox', {name: 'Invite link or code'})).toBeVisible({timeout: 90_000});
    await expect.poll(() => target.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ || '')).toBe(SERVER_HOST);
    const inviteInput = auth.getByRole('textbox', {name: 'Invite link or code'});
    expect(await inviteInput.inputValue() === inviteSecret).toBe(true);
    const targetStorage = await target.evaluate(() => ({
      local: JSON.stringify(Object.entries(localStorage)),
      session: JSON.stringify(Object.entries(sessionStorage))
    }));
    expect(targetStorage.local.includes(inviteSecret)).toBe(false);
    expect(targetStorage.session.includes(inviteSecret)).toBe(false);
    await target.screenshot({
      path: testInfo.outputPath('hosted-invite-registration.png'),
      mask: [inviteInput]
    });

    await auth.getByRole('textbox', {name: 'Username'}).fill(handle);
    await auth.getByRole('textbox', {name: 'Display name'}).fill('Hosted Invite');
    await auth.getByRole('textbox', {name: 'Password', exact: true}).fill(SERVER_PASSWORD);
    await auth.getByRole('textbox', {name: 'Confirm password'}).fill(SERVER_PASSWORD);
    await auth.getByRole('button', {name: 'Create account'}).click();
    // The server returns its sign-up terms before auth.signUp, so sign-up waits for this acceptance.
    const terms = target.getByRole('dialog', {name: 'Terms of service'});
    await expect(terms).toBeVisible({timeout: 30_000});
    await terms.getByRole('button', {name: 'Accept'}).click();
    await expect(target.locator('#page-chats')).toBeVisible({timeout: 60_000});
    await target.screenshot({path: testInfo.outputPath('hosted-invite-real-server-signup.png')});

    const targetCalls = await target.evaluate(() => (window as any).__hostedInviteAuthCalls as Array<{
      method: string,
      params?: Record<string, unknown>
    }>);
    const targetAuthCalls = targetCalls.filter(({method}) => method.startsWith('auth.'));
    expect(targetAuthCalls.map(({method}) => method)).toEqual(['auth.sendCode', 'auth.signIn', 'auth.signUp']);
    expect(targetAuthCalls.find(({method}) => method === 'auth.signIn')?.params?.phone_code === inviteSecret).toBe(true);
    expect(targetAuthCalls.filter(({method}) => method !== 'auth.signIn')
    .every((call) => !JSON.stringify(call.params || {}).includes(inviteSecret))).toBe(true);
    const sourceCalls = await page.evaluate(() => (window as any).__hostedInviteAuthCalls || []);
    expect(sourceCalls.some((call: {params?: Record<string, unknown>}) =>
      JSON.stringify(call.params || {}).includes(inviteSecret)
    )).toBe(false);
    expect(browserRequests.some((request) => request.includes(inviteSecret))).toBe(false);
    expect(guestFlow.backendTraffic.length).toBeGreaterThan(0);
    expect(guestFlow.backendTraffic.every(({host}) => host === SERVER_HOST)).toBe(true);
  } finally {
    try {
      await page.close();
      await page.context().unrouteAll({behavior: 'wait'});
    } finally {
      await guestFlow.edgeProxy.close();
    }
  }
});

async function switchAccountFromMenu(page: Page, expectedMyId: number) {
  await page.locator('#column-left .sidebar-tools-button').click();
  await page.locator('.btn-menu-account-item').first().click();
  await expect.poll(() => page.evaluate(() => (window as any).rootScope.myId), {timeout: 60_000}).toBe(expectedMyId);
}

test('adds a hosted invite account in the reserved slot on its manually selected server', async({page}, testInfo) => {
  test.setTimeout(240_000);
  const serverHttpUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_HTTP_URL;
  const serverWebSocketUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_WS_URL;
  const hasServerFixture = !!serverHttpUrl && !!serverWebSocketUrl;
  test.skip(!process.env.CI && !hasServerFixture, 'CI must provide the local Teagram server');
  if(!hasServerFixture) throw new Error('CI must provide the local Teagram server');

  const handle = `hosted_account_${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const inviteSecret = issueRegistrationInvite(handle);
  const fragment = encodeHostedInviteFragment(SERVER_HOST, inviteSecret);
  await expectCustomServerFixture(serverHttpUrl);
  const {appPort, appOrigin} = getGuestSignupApp(testInfo);
  const guestFlow = await setupGuestSignupFlow({
    appPort,
    appOrigin,
    serverHttpUrl,
    serverWebSocketUrl,
    discoveryHost: SERVER_HOST,
    directoryPrefix: 'teagram-hosted-invite-account-'
  });
  const browserRequests: string[] = [];

  try {
    await guestFlow.prepareContext(page.context());
    await guestFlow.routeContext(page.context());
    await installHostedInviteAuthCallRecorder(page.context());
    page.context().on('request', (request) => {
      browserRequests.push(`${request.url()}\n${request.postData() || ''}`);
    });

    await guestFlow.signInUser(page, SERVER_HOST, testInfo);
    await expect.poll(() => page.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ || '')).toBe(SERVER_HOST);
    await expect.poll(() => page.evaluate(() => String((window as any).__TEAGRAM_ACTIVE_SERVER_ID__ || ''))).toMatch(/^custom-/);
    await expect.poll(() => page.evaluate(() => Boolean((window as any).rootScope?.myId))).toBe(true);
    await page.waitForFunction(() => (window as any).appImManager?.startupLink?.phase === 'ready');
    const firstAccountMyId = await page.evaluate(() => (window as any).rootScope.myId);
    const trafficBeforeInvite = guestFlow.backendTraffic.length;
    await page.evaluate((hostedFragment) => { location.hash = hostedFragment; }, fragment);
    // This confirmation is a plain popup without a dialog role.
    const addAccountDialog = page.locator('.popup-confirmation').filter({hasText: 'New account'});
    await expect(addAccountDialog.getByRole('button', {name: 'Add account', exact: true})).toBeVisible({timeout: 30_000});
    expect(guestFlow.backendTraffic).toHaveLength(trafficBeforeInvite);
    const sourceCalls = await page.evaluate(() => (window as any).__hostedInviteAuthCalls || []);
    expect(sourceCalls.some((call: {params?: Record<string, unknown>}) =>
      JSON.stringify(call.params || {}).includes(inviteSecret)
    )).toBe(false);
    await page.screenshot({path: testInfo.outputPath('hosted-invite-add-account-consent.png')});

    const targetPagePromise = page.context().waitForEvent('page', {timeout: 30_000});
    await addAccountDialog.getByRole('button', {name: 'Add account', exact: true}).click();
    const target = await targetPagePromise;
    await expect.poll(() => guestFlow.backendTraffic.length).toBeGreaterThan(trafficBeforeInvite);
    await expect.poll(() => target.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ || '')).toBe(SERVER_HOST);
    await expect.poll(() => new URL(target.url()).searchParams.get('account')).toBe('2');
    await expect(target.getByRole('dialog', {name: 'Open link on another server'})).toHaveCount(0);
    await expect(target.getByRole('dialog', {name: 'Confirm this server'})).toHaveCount(0);

    const auth = target.locator('#auth-pages');
    await expect(auth.getByRole('textbox', {name: 'Invite link or code'})).toBeVisible({timeout: 90_000});
    const inviteInput = auth.getByRole('textbox', {name: 'Invite link or code'});
    expect(await inviteInput.inputValue() === inviteSecret).toBe(true);
    expect(await target.evaluate(() => location.hash)).toBe('');
    const targetStorage = await target.evaluate(() => ({
      local: JSON.stringify(Object.entries(localStorage)),
      session: JSON.stringify(Object.entries(sessionStorage))
    }));
    expect(targetStorage.local.includes(inviteSecret)).toBe(false);
    expect(targetStorage.session.includes(inviteSecret)).toBe(false);
    await target.screenshot({
      path: testInfo.outputPath('hosted-invite-reserved-account-registration.png'),
      mask: [inviteInput]
    });

    await auth.getByRole('textbox', {name: 'Username'}).fill(handle);
    await auth.getByRole('textbox', {name: 'Display name'}).fill('Hosted Account');
    await auth.getByRole('textbox', {name: 'Password', exact: true}).fill(SERVER_PASSWORD);
    await auth.getByRole('textbox', {name: 'Confirm password'}).fill(SERVER_PASSWORD);
    await auth.getByRole('button', {name: 'Create account'}).click();
    // The server returns its sign-up terms before auth.signUp, so sign-up waits for this acceptance.
    const terms = target.getByRole('dialog', {name: 'Terms of service'});
    await expect(terms).toBeVisible({timeout: 30_000});
    await terms.getByRole('button', {name: 'Accept'}).click();
    await expect(target.locator('#page-chats')).toBeVisible({timeout: 60_000});

    const accountAuthCalls = await target.evaluate(() => (window as any).__hostedInviteAuthCalls as Array<{
      method: string,
      params?: Record<string, unknown>
    }>);
    const inviteAuthCalls = accountAuthCalls.filter(({params}) => JSON.stringify(params || {}).includes(inviteSecret));
    expect(inviteAuthCalls.map(({method}) => method)).toEqual(['auth.signIn']);
    expect(inviteAuthCalls[0].params?.phone_code === inviteSecret).toBe(true);
    const sourceCallsAfterSignup = await page.evaluate(() => (window as any).__hostedInviteAuthCalls || []);
    expect(sourceCallsAfterSignup.some((call: {params?: Record<string, unknown>}) =>
      JSON.stringify(call.params || {}).includes(inviteSecret)
    )).toBe(false);
    const secretCallsAcrossTabs = await Promise.all(page.context().pages().map(async(authPage) => ({
      host: await authPage.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ || ''),
      calls: await authPage.evaluate(() => (window as any).__hostedInviteAuthCalls || [])
    })));
    expect(secretCallsAcrossTabs.flatMap(({host, calls}) => calls
    .filter((call: {params?: Record<string, unknown>}) => JSON.stringify(call.params || {}).includes(inviteSecret))
    .map((call: {method: string}) => ({host, method: call.method})))).toEqual([
      {host: SERVER_HOST, method: 'auth.signIn'}
    ]);
    expect(guestFlow.backendTraffic.slice(trafficBeforeInvite).every(({host}) => host === SERVER_HOST)).toBe(true);
    expect(browserRequests.some((request) => request.includes(inviteSecret))).toBe(false);
    // * both accounts sit on the same server: the tab switches between them from the menu, in place, both ways
    const addedAccountMyId = await target.evaluate(() => (window as any).rootScope.myId);
    expect(addedAccountMyId).not.toBe(firstAccountMyId);
    await target.evaluate(() => (window as any).__sameDocument = true);
    await switchAccountFromMenu(target, firstAccountMyId);
    expect(await target.evaluate(() => (window as any).__sameDocument), 'the tab reloaded').toBe(true);
    await switchAccountFromMenu(target, addedAccountMyId);
    expect(await target.evaluate(() => (window as any).__sameDocument), 'the tab reloaded').toBe(true);
    await target.screenshot({path: testInfo.outputPath('hosted-invite-reserved-account-signed-in.png')});
  } finally {
    try {
      await page.close();
      await page.context().unrouteAll({behavior: 'wait'});
    } finally {
      await guestFlow.edgeProxy.close();
    }
  }
});

// Teagram's own server is the local one here: the dev server lists its key, the edge proxy answers for
// its discovery, and the key exchanges and sign-ins are real.
async function withOwnServer(
  testInfo: TestInfo,
  context: BrowserContext,
  tapSocket: (client: WebSocket) => boolean,
  run: (app: {origin: string, discoveries: () => number}) => Promise<void>,
  // what the browser has saved before its first load
  savedServer?: string
) {
  const serverHttpUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_HTTP_URL;
  const serverWebSocketUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_WS_URL;
  const hasServerFixture = !!serverHttpUrl && !!serverWebSocketUrl && !!process.env.TWEB_OWN_SERVER_KEY_FILE;
  test.skip(!process.env.CI && !hasServerFixture, 'CI must provide the local Teagram server');
  if(!hasServerFixture) throw new Error('CI must provide the local Teagram server');

  const {appPort, appOrigin} = getGuestSignupApp(testInfo);
  const flow = await setupGuestSignupFlow({
    appPort,
    appOrigin,
    serverHttpUrl,
    serverWebSocketUrl,
    discoveryHost: DEFAULT_DISCOVERY_HOST,
    directoryPrefix: 'teagram-own-server-',
    tapSocket,
    ownSocket: savedServer === DEFAULT_DISCOVERY_HOST
  });
  try {
    await flow.prepareContext(context);
    await flow.routeContext(context);
    if(savedServer) {
      await context.addInitScript((server) => {
        if(!localStorage.getItem('teagram.server-choice.v1')) localStorage.setItem('teagram.server-choice.v1', server);
      }, savedServer);
    }
    await run({origin: appOrigin.origin, discoveries: () => flow.discoveryDiagnostic().started});
  } finally {
    await context.close();
    await flow.edgeProxy.close();
  }
}

test('Teagram\'s server completes one key exchange before "Next" and repeats no startup after it', async({page}, testInfo) => {
  test.setTimeout(240_000);
  const seen = {sockets: 0, exchanges: 0, keys: new Set<bigint>()};
  const tap = (client: WebSocket) => {
    ++seen.sockets;
    const reader = createObfuscatedReader((frame) => {
      if(isKeyExchangeStart(frame)) ++seen.exchanges;
      else if(getAuthKeyId(frame)) seen.keys.add(getAuthKeyId(frame));
    });
    client.on('message', (data) => reader.read(data as Buffer));
    return false;
  };

  await withOwnServer(testInfo, page.context(), tap, async({origin, discoveries}) => {
    let documents = 0;
    page.on('request', (request) => {
      if(request.isNavigationRequest()) ++documents;
    });
    const accountWorkers = await countAccountWorkers(page);
    const startup = async() => ({
      documents,
      discoveries: discoveries(),
      sockets: seen.sockets,
      exchanges: seen.exchanges,
      workers: await accountWorkers()
    });

    await page.goto(`${origin}/?noServiceWorker=1`, {waitUntil: 'domcontentloaded'});
    await waitForAppSignInCard(page, APP_HOST);
    // a key the client encrypts with is an exchange that finished
    await expect.poll(() => seen.keys.size, {timeout: 60_000}).toBe(1);
    await page.waitForTimeout(3000);
    const before = await startup();
    expect(before).toMatchObject({documents: 1, discoveries: 1, exchanges: 1});
    expect(before.workers).toBeGreaterThan(0);

    const auth = page.locator('#auth-pages');
    await auth.getByRole('textbox', {name: 'Username'}).fill(SERVER_USER);
    await auth.getByRole('button', {name: 'Next', exact: true}).click();
    // the password step follows the first answer to `auth.sendCode`
    await expect(auth.locator('input[name="notsearch_password"]')).toBeVisible({timeout: 60_000});
    expect(await startup()).toEqual(before);
    expect(seen.keys.size).toBe(1);
  });
});

test('signing out of the last account leaves "Use another server" on one line, and it opens the field', async({page}, testInfo) => {
  test.setTimeout(240_000);
  await page.setViewportSize({width: 320, height: 720});

  await withOwnServer(testInfo, page.context(), () => false, async({origin}) => {
    await page.goto(`${origin}/?noServiceWorker=1`, {waitUntil: 'domcontentloaded'});
    await waitForAppSignInCard(page, APP_HOST);
    const auth = page.locator('#auth-pages');
    await auth.getByRole('textbox', {name: 'Username'}).fill(SERVER_USER);
    await auth.getByRole('button', {name: 'Next', exact: true}).click();
    const password = auth.locator('input[name="notsearch_password"]');
    await expect(password).toBeVisible({timeout: 60_000});
    await password.fill(SERVER_PASSWORD);
    await auth.getByRole('button', {name: 'Next', exact: true}).click();
    await expect(page.locator('#page-chats')).toBeVisible({timeout: 60_000});

    await page.locator('#column-left .sidebar-tools-button').click();
    await page.locator('.btn-menu-item').filter({hasText: 'Settings'}).click();
    // the tab has its rows and the main menu is gone: a press before that opens nothing
    const settings = page.locator('.settings-container');
    await expect(settings.getByRole('button', {name: 'Notifications and Sounds'})).toBeVisible();
    await expect(page.locator('.btn-menu.active')).toHaveCount(0);
    // the chat list behind the tab has a "More" of its own
    await settings.getByRole('button', {name: 'More', exact: true}).click();
    const logOut = page.getByRole('menuitem', {name: 'Log Out'});
    await logOut.click();
    await page.getByRole('dialog').getByRole('button', {name: 'Log out'}).click();

    const useAnother = auth.getByRole('button', {name: 'Use another server'});
    await expect(useAnother).toBeVisible({timeout: 90_000});
    await expect(page.locator('#page-chats')).toBeHidden();
    expect((await useAnother.boundingBox()).height).toBeLessThanOrEqual(40);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

    await useAnother.click();
    await expect(auth.getByRole('textbox', {name: 'Server address'})).toBeVisible({timeout: 30_000});
  });
});

test('a key exchange refused at the limit succeeds on a later "Next", without a reload', async({page}, testInfo) => {
  test.setTimeout(240_000);
  let refusing = true;
  let refused = 0;
  const tap = (client: WebSocket) => {
    if(!refusing) return false;
    const reader = createObfuscatedReader((frame) => {
      if(!isKeyExchangeStart(frame)) return;
      ++refused;
      // as the server does: the error, then the connection goes
      client.send(reader.rateLimitRefusal(), () => client.close());
    });
    client.on('message', (data) => reader.read(data as Buffer));
    return true;
  };

  await withOwnServer(testInfo, page.context(), tap, async({origin}) => {
    let documents = 0;
    page.on('request', (request) => {
      if(request.isNavigationRequest()) ++documents;
    });
    await page.goto(`${origin}/?noServiceWorker=1`, {waitUntil: 'domcontentloaded'});
    await waitForAppSignInCard(page, APP_HOST);
    await expect.poll(() => refused, {timeout: 60_000}).toBeGreaterThan(0);
    await page.waitForTimeout(5000);
    // tried at most three times in all, then it waits for a press
    expect(refused).toBeLessThanOrEqual(3);

    const auth = page.locator('#auth-pages');
    const next = auth.getByRole('button', {name: 'Next', exact: true});
    await auth.getByRole('textbox', {name: 'Username'}).fill(SERVER_USER);
    await next.click();
    await expect(auth.getByRole('alert')).toContainText(/too many/i, {timeout: 60_000});

    refusing = false;
    await next.click();
    await expect(auth.locator('input[name="notsearch_password"]')).toBeVisible({timeout: 60_000});
    expect(documents).toBe(1);
  });
});

for(const [opened, saved] of [
  ['a fresh page', undefined],
  ['an open sign-in tab', undefined],
  ['a fresh page', DEFAULT_DISCOVERY_HOST]
] as const) {
  const name = saved ? `${opened} with ${saved} saved` : opened;
  test(`an invite in ${name} signs up over the worker of Teagram's own server`, async({page}, testInfo) => {
    test.setTimeout(240_000);
    const handle = `own_invite_${randomUUID().replace(/-/g, '').slice(0, 8)}`;
    const secret = issueRegistrationInvite(handle);
    const fragment = `#~${Buffer.from([0x45, ...Buffer.from(secret, 'hex')]).toString('base64url')}`;
    const socketHosts: string[] = [];
    // the app's sockets, not the dev server's
    page.on('websocket', (socket) => {
      const url = new URL(socket.url());
      if(url.pathname === '/apiws') socketHosts.push(url.hostname);
    });

    await withOwnServer(testInfo, page.context(), () => false, async({origin}) => {
      await installHostedInviteAuthCallRecorder(page.context());
      const inviteLeaks = await watchInviteLeaks(page, [secret, fragment.slice(2)]);
      await captureWorkerTarget(page);
      await page.goto(`${origin}/?noServiceWorker=1${opened === 'a fresh page' ? fragment : ''}`, {waitUntil: 'domcontentloaded'});
      await waitForAppSignInCard(page, saved || APP_HOST);
      if(opened === 'an open sign-in tab') await page.evaluate((hash) => { location.hash = hash; }, fragment);

      const auth = page.locator('#auth-pages');
      await expect(auth.getByRole('textbox', {name: 'Invite link or code'})).not.toHaveValue('', {timeout: 90_000});
      await auth.getByRole('textbox', {name: 'Username'}).fill(handle);
      await auth.getByRole('textbox', {name: 'Display name'}).fill('Own Invite');
      await auth.getByRole('textbox', {name: 'Password', exact: true}).fill(SERVER_PASSWORD);
      await auth.getByRole('textbox', {name: 'Confirm password'}).fill(SERVER_PASSWORD);
      await auth.getByRole('button', {name: 'Create account'}).click();
      await page.getByRole('dialog', {name: 'Terms of service'}).getByRole('button', {name: 'Accept'}).click();
      await expect(page.locator('#page-chats')).toBeVisible({timeout: 90_000});

      // the worker that sent `auth.signIn`: the own server's endpoint and key, not the build's target
      const calls = await page.evaluate(() => (window as any).__hostedInviteAuthCalls as Array<{method: string, params?: Record<string, unknown>}>);
      expect(calls.find(({method}) => method === 'auth.signIn')?.params?.phone_code === secret).toBe(true);
      // the address the visitor opened is the one request that may name it, and a fragment is never sent
      expect(await inviteLeaks()).toEqual([]);
      const target = await readWorkerTarget(page);
      const socketHost = saved || SERVER_HOST;
      expect(target.endpoint).toBe(`wss://${socketHost}/apiws`);
      const ownKey = createPublicKey(readFileSync(process.env.TWEB_OWN_SERVER_KEY_FILE!)).export({type: 'spki', format: 'der'});
      expect(target.publicKey.replace(/-----[^-]+-----|\s/g, '')).toBe(ownKey.toString('base64'));
      expect(new Set(socketHosts)).toEqual(new Set([socketHost]));
    }, saved);
  });
}

test('a message link without a host opens with server.teagram.io saved: in the open tab, a fresh one, and after signing in', async({page}, testInfo) => {
  test.setTimeout(240_000);
  const username = `link_check_${randomUUID().replace(/-/g, '').slice(0, 8)}`;

  await withOwnServer(testInfo, page.context(), () => false, async({origin}) => {
    const signIn = async(tab: Page) => {
      await waitForAppSignInCard(tab, DEFAULT_DISCOVERY_HOST);
      const auth = tab.locator('#auth-pages');
      await auth.getByRole('textbox', {name: 'Username'}).fill(SERVER_USER);
      await auth.getByRole('button', {name: 'Next', exact: true}).click();
      await auth.locator('input[name="notsearch_password"]').fill(SERVER_PASSWORD);
      await auth.getByRole('button', {name: 'Next', exact: true}).click();
      await expect(tab.locator('#page-chats')).toBeVisible({timeout: 60_000});
    };
    const ready = (tab: Page) => tab.waitForFunction(() => (window as any).appImManager?.startupLink?.phase === 'ready');
    const expectTarget = async(tab: Page) => {
      const chat = tab.locator('#column-center .chat.active');
      await expect(chat.locator('.chat-info .peer-title')).toHaveText('Link check', {timeout: 60_000});
      // far above the chat's end, so only a jump to message 2 shows it
      await expect(chat.locator('.bubble[data-mid]').filter({hasText: 'the linked message'})).toBeInViewport({timeout: 30_000});
      await expect(tab.getByText('This link couldn\'t be opened in this browser.')).toHaveCount(0);
      await expect.poll(() => new URL(tab.url()).hash).not.toContain('#~');
    };

    await page.goto(`${origin}/?noServiceWorker=1`, {waitUntil: 'domcontentloaded'});
    await signIn(page);
    await ready(page);

    const fragment = await page.evaluate(async(username) => {
      const {rootScope} = window as any;
      const chatId = await rootScope.managers.appChatsManager.createChannel({title: 'Link check', about: '', broadcast: true});
      await rootScope.managers.appChatsManager.updateUsername(chatId, username);
      await rootScope.managers.appMessagesManager.sendText({peerId: -chatId, text: 'the linked message'});
      for(let index = 0; index < 3; ++index) {
        await rootScope.managers.appMessagesManager.sendText({peerId: -chatId, text: `later ${index}${'\nfiller'.repeat(60)}`});
      }
      const moduleUrl = new URL('/src/lib/fragmentLink.ts', window.location.origin).href;
      const {encodeFragmentLink, createFragmentLink} = await import(moduleUrl);
      return encodeFragmentLink(createFragmentLink({type: 2, username, messageId: BigInt(2)}));
    }, username);

    await page.evaluate((hash) => { location.hash = hash; }, fragment);
    await expectTarget(page);

    const fresh = await page.context().newPage();
    await fresh.goto(`${origin}/?noServiceWorker=1${fragment}`, {waitUntil: 'domcontentloaded'});
    await expectTarget(fresh);
    await expect(fresh.getByRole('textbox', {name: 'Server address'})).toHaveCount(0);
    await fresh.close();

    await page.evaluate(() => (window as any).rootScope.managers.apiManager.logOut());
    await expect(page.locator('#auth-pages')).toBeVisible({timeout: 60_000});
    await page.goto('about:blank');
    await page.goto(`${origin}/?noServiceWorker=1${fragment}`, {waitUntil: 'domcontentloaded'});
    await signIn(page);
    await expectTarget(page);
  }, DEFAULT_DISCOVERY_HOST);
});

test('a link for Teagram\'s server opened after signing in on another server is refused with a toast', async({page}, testInfo) => {
  test.setTimeout(240_000);
  const serverHttpUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_HTTP_URL;
  const serverWebSocketUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_WS_URL;
  const hasServerFixture = !!serverHttpUrl && !!serverWebSocketUrl;
  test.skip(!process.env.CI && !hasServerFixture, 'CI must provide the local Teagram server');
  if(!hasServerFixture) throw new Error('CI must provide the local Teagram server');

  const {appPort, appOrigin} = getGuestSignupApp(testInfo);
  const flow = await setupGuestSignupFlow({
    appPort,
    appOrigin,
    serverHttpUrl,
    serverWebSocketUrl,
    discoveryHost: SERVER_HOST,
    directoryPrefix: 'teagram-refused-toast-'
  });
  try {
    await flow.prepareContext(page.context());
    await flow.routeContext(page.context());
    // signs in from the card, so this document never loads already signed in
    await flow.signInUser(page, SERVER_HOST, testInfo);
    // the sign-in card has left for the chats
    await expect(page.locator('#auth-pages')).toHaveCount(0, {timeout: 60_000});
    // a chat link, type 4, without a host
    const chat = Buffer.from([0x44, ...Buffer.alloc(16, 0xcc)]).toString('base64url');
    await page.evaluate((hash) => { location.hash = hash; }, `#~${chat}`);
    await expect(page.getByText('This link is for Teagram\'s server')).toContainText(SERVER_HOST);
    expect(page.url()).not.toContain(chat);
    await expect(page.getByText('This link is for Teagram\'s server')).toHaveCount(0, {timeout: 30_000});

    const code = Buffer.from([0x45, ...Buffer.from('b'.repeat(64), 'hex')]).toString('base64url');
    await page.evaluate((hash) => { location.hash = hash; }, `#~${code}`);

    await expect(page.getByText('This link is for Teagram\'s server')).toContainText(SERVER_HOST);
    expect(page.url()).not.toContain(code);
  } finally {
    await page.context().close();
    await flow.edgeProxy.close();
  }
});

test('a chat link for Teagram\'s server opened on another server\'s sign-in card is refused on the card', async({page}, testInfo) => {
  test.setTimeout(240_000);
  const serverHttpUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_HTTP_URL;
  const serverWebSocketUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_WS_URL;
  const hasServerFixture = !!serverHttpUrl && !!serverWebSocketUrl;
  test.skip(!process.env.CI && !hasServerFixture, 'CI must provide the local Teagram server');
  if(!hasServerFixture) throw new Error('CI must provide the local Teagram server');

  const {appPort, appOrigin} = getGuestSignupApp(testInfo);
  const flow = await setupGuestSignupFlow({
    appPort,
    appOrigin,
    serverHttpUrl,
    serverWebSocketUrl,
    discoveryHost: SERVER_HOST,
    directoryPrefix: 'teagram-refused-line-'
  });
  try {
    await flow.prepareContext(page.context());
    await flow.routeContext(page.context());
    await page.goto(`${appOrigin.origin}/?noServiceWorker=1`, {waitUntil: 'domcontentloaded'});
    const auth = page.locator('#auth-pages');
    await auth.getByRole('button', {name: 'Use another server'}).click({timeout: 30_000});
    const hostInput = auth.getByRole('textbox', {name: 'Server address'});
    await hostInput.fill(SERVER_HOST);
    await hostInput.press('Enter');
    const confirmation = page.getByRole('dialog', {name: 'Confirm this server'});
    await confirmation.getByRole('button', {name: 'Confirm', exact: true}).click({timeout: 90_000});
    await waitForAppSignInCard(page, SERVER_HOST);

    const chat = Buffer.from([0x44, ...Buffer.alloc(16, 0xcc)]).toString('base64url');
    await page.evaluate((hash) => { location.hash = hash; }, `#~${chat}`);

    await expect(auth.getByRole('status').filter({hasText: 'This link is for Teagram\'s server'})).toContainText(SERVER_HOST);
    expect(page.url()).not.toContain(chat);
  } finally {
    await page.context().close();
    await flow.edgeProxy.close();
  }
});

test('signs in to a second account over the app in the same tab and switches between them', async({page}, testInfo) => {
  test.setTimeout(240_000);
  const serverHttpUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_HTTP_URL;
  const serverWebSocketUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_WS_URL;
  const hasServerFixture = !!serverHttpUrl && !!serverWebSocketUrl;
  test.skip(!process.env.CI && !hasServerFixture, 'CI must provide the local Teagram server');
  if(!hasServerFixture) throw new Error('CI must provide the local Teagram server');

  await expectCustomServerFixture(serverHttpUrl);
  const {appPort, appOrigin} = getGuestSignupApp(testInfo);
  const guestFlow = await setupGuestSignupFlow({
    appPort,
    appOrigin,
    serverHttpUrl,
    serverWebSocketUrl,
    discoveryHost: SERVER_HOST,
    directoryPrefix: 'teagram-add-account-sign-in-'
  });

  try {
    await guestFlow.prepareContext(page.context());
    await guestFlow.routeContext(page.context());
    await guestFlow.signInUser(page, SERVER_HOST, testInfo);
    await page.waitForFunction(() => (window as any).appImManager?.startupLink?.phase === 'ready');
    const firstAccountMyId = await page.evaluate(() => (window as any).rootScope.myId);
    await page.evaluate(() => { (window as any).__sameDocument = true; });

    // * the sidebar menu adds the account over the app, in this tab: the sign-in screens come up over it
    await page.locator('#column-left .sidebar-tools-button').click();
    await page.locator('.btn-menu-item').filter({hasText: 'Add Account'}).click();
    const auth = page.locator('#auth-pages');
    const username = auth.getByRole('textbox', {name: 'Username'});
    await expect(username).toBeVisible({timeout: 30_000});
    await expect(username).toBeEnabled({timeout: 60_000});
    await username.fill(SERVER_USER_TWO);
    await auth.getByRole('button', {name: 'Next', exact: true}).click();
    const password = auth.locator('input[name="notsearch_password"]');
    await expect(password).toBeVisible({timeout: 30_000});
    await password.fill(SERVER_PASSWORD);
    await auth.getByRole('button', {name: 'Next', exact: true}).click();

    // * signed in: the tab switches to the new account in place, and the sign-in screens give way to it
    await expect.poll(() => page.evaluate(() => (window as any).rootScope.myId), {timeout: 90_000}).not.toBe(firstAccountMyId);
    const addedAccountMyId = await page.evaluate(() => (window as any).rootScope.myId);
    await expect(page.locator('#page-chats')).toBeVisible({timeout: 60_000});
    await expect(page.locator('#auth-pages')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).__sameDocument), 'the tab reloaded').toBe(true);

    await switchAccountFromMenu(page, firstAccountMyId);
    expect(await page.evaluate(() => (window as any).__sameDocument), 'the tab reloaded').toBe(true);
    await switchAccountFromMenu(page, addedAccountMyId);
    expect(await page.evaluate(() => (window as any).__sameDocument), 'the tab reloaded').toBe(true);
  } finally {
    try {
      await page.close();
      await page.context().unrouteAll({behavior: 'wait'});
    } finally {
      await guestFlow.edgeProxy.close();
    }
  }
});

test('records, cancels and sends a voice message under the deployed policy', async({}, testInfo) => {
  test.setTimeout(240_000);
  const serverHttpUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_HTTP_URL;
  const serverWebSocketUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_WS_URL;
  const hasServerFixture = !!serverHttpUrl && !!serverWebSocketUrl;
  test.skip(!process.env.CI && !hasServerFixture, 'CI must provide the local Teagram server');
  if(!hasServerFixture) throw new Error('CI must provide the local Teagram server');

  await expectCustomServerFixture(serverHttpUrl);
  const {appPort, appOrigin} = getGuestSignupApp(testInfo);
  const guestFlow = await setupGuestSignupFlow({
    appPort,
    appOrigin,
    serverHttpUrl,
    serverWebSocketUrl,
    discoveryHost: SERVER_HOST,
    directoryPrefix: 'teagram-voice-message-'
  });
  // * the whole Chromium: the headless shell the other tests run in has no microphone, not even a fake one
  const browser = await chromium.launch({
    channel: 'chromium',
    args: [...testInfo.project.use.launchOptions.args, '--use-fake-device-for-media-stream']
  });

  try {
    const context = await browser.newContext({ignoreHTTPSErrors: true, viewport: testInfo.project.use.viewport});
    const page = await context.newPage();
    await guestFlow.prepareContext(page.context());
    await guestFlow.routeContext(page.context());
    await guestFlow.signInUser(page, SERVER_HOST, testInfo);
    await page.waitForFunction(() => (window as any).appImManager?.startupLink?.phase === 'ready');
    await page.context().grantPermissions(['local-network-access', 'microphone'], {origin: appOrigin.origin});

    // * the page really is under the deployed policy: a worklet from a blob: address is refused
    expect(await page.evaluate(async() => {
      const context = new AudioContext();
      const url = URL.createObjectURL(new Blob([''], {type: 'application/javascript'}));
      try {
        return await context.audioWorklet.addModule(url).then(() => 'loaded', () => 'blocked');
      } finally {
        URL.revokeObjectURL(url);
        await context.close();
      }
    })).toBe('blocked');

    await page.evaluate(() => {
      const w = window as any;
      w.__tracks = [];
      const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async(constraints) => {
        const stream = await getUserMedia(constraints);
        w.__tracks.push(...stream.getTracks());
        return stream;
      };

      w.__sentFiles = [];
      const proxy = w.apiManagerProxy;
      const invoke = proxy.invoke.bind(proxy);
      proxy.invoke = (type: string, payload: any, ...args: any[]) => {
        if(type === 'manager' && payload.name === 'appMessagesManager' && payload.method === 'sendFile') {
          w.__sentFiles.push(payload.args[0]);
        }

        return invoke(type, payload, ...args);
      };

      w.appImManager.setInnerPeer({peerId: w.rootScope.myId});
    });

    const chat = page.locator('.chat.active');
    const recordOrSend = chat.locator('.btn-send-container > .btn-send');
    const timer = chat.locator('.voice-recording-timer');
    const readMicrophone = () => page.evaluate(() => (window as any).__tracks.map((track: MediaStreamTrack) => track.readyState));
    const readSentCount = () => page.evaluate(() => (window as any).__sentFiles.length);

    await recordOrSend.click();
    // * the first recording fetches the worklet's file
    await expect(timer).toBeVisible({timeout: 30_000});
    expect(await readMicrophone()).toEqual(['live']);
    await chat.locator('.voice-recording-cancel').click();
    await expect(timer).toBeHidden();
    await expect.poll(readMicrophone).toEqual(['ended']);
    expect(await readSentCount()).toBe(0);

    const voiceMessages = chat.locator('.bubble.is-out .audio');
    const voiceMessagesBefore = await voiceMessages.count();
    await recordOrSend.click();
    await page.waitForFunction(() => document.querySelector('.chat.active .voice-recording-timer')?.textContent.startsWith('0:03'));
    await recordOrSend.click();
    await expect.poll(readSentCount).toBe(1);
    const sent = await page.evaluate(async() => {
      const {file, isVoiceMessage, duration, waveform} = (window as any).__sentFiles[0];
      return {
        isVoiceMessage,
        duration,
        type: file.type,
        size: file.size,
        container: String.fromCharCode(...new Uint8Array(await file.slice(0, 4).arrayBuffer())),
        loudestPeak: Math.max(...waveform)
      };
    });
    expect(sent).toMatchObject({isVoiceMessage: true, type: 'audio/ogg', container: 'OggS'});
    expect(sent.duration).toBeGreaterThanOrEqual(3);
    expect(sent.duration).toBeLessThan(6);
    // * three seconds of the fake microphone's tone, not an empty container
    expect(sent.size).toBeGreaterThan(4000);
    expect(sent.loudestPeak).toBeGreaterThan(0);
    await expect.poll(readMicrophone).toEqual(['ended', 'ended']);
    await expect(voiceMessages).toHaveCount(voiceMessagesBefore + 1);
    await expect(chat.locator('.bubble.is-out').last()).not.toHaveClass(/is-sending|is-error/, {timeout: 30_000});

    // * a worklet that does not load is said to the user, and lets the microphone go
    await page.evaluate(() => {
      const addModule = AudioWorklet.prototype.addModule;
      AudioWorklet.prototype.addModule = function() {
        AudioWorklet.prototype.addModule = addModule;
        return Promise.reject(new DOMException('Failed to load worklet module script', 'AbortError'));
      };
    });
    await recordOrSend.click();
    await expect(page.locator('.toast')).toHaveText('An error occurred. Please try again later.');
    await expect.poll(readMicrophone).toEqual(['ended', 'ended', 'ended']);
    await expect(timer).toBeHidden();
    expect(await readSentCount()).toBe(1);
  } finally {
    try {
      await browser.close();
    } finally {
      await guestFlow.edgeProxy.close();
    }
  }
});

test('creates a guest on the default server and opens a v1 profile link', async({browser, page}, testInfo) => {
  // Three real account flows, profile opens and a reload share one test; the default 60 s is too tight.
  test.setTimeout(240_000);
  const serverHttpUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_HTTP_URL;
  const serverWebSocketUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_WS_URL;
  const hasServerFixture = !!serverHttpUrl && !!serverWebSocketUrl;
  test.skip(!process.env.CI && !hasServerFixture, 'CI must provide the local Teagram server');
  if(!hasServerFixture) throw new Error('CI must provide the local Teagram server');

  await expectGuestSignupFixture(serverHttpUrl);
  const {appPort, appOrigin} = getGuestSignupApp(testInfo);
  const guestFlow = await setupGuestSignupFlow({
    appPort,
    appOrigin,
    serverHttpUrl,
    serverWebSocketUrl,
    discoveryHost: DEFAULT_DISCOVERY_HOST,
    directoryPrefix: 'teagram-custom-guest-signup-'
  });
  let targetContext: BrowserContext | undefined;
  let signedOutContext: BrowserContext | undefined;

  try {
    await guestFlow.prepareContext(page.context());
    await guestFlow.routeContext(page.context());
    await guestFlow.signUpGuest(page, testInfo, APP_HOST, 'default-server-primary-signup');
    const guestUserId = await page.evaluate(() => String((window as any).rootScope.myId));
    expect(Number(guestUserId)).toBeGreaterThan(0);
    expect(await page.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_ID__)).toBe('default');
    const readStoredGuestUserId = () => page.evaluate(() => {
      const account = localStorage.getItem('account1');
      if(!account) return '0';
      try {
        return String(JSON.parse(account).userId || '0');
      } catch{
        return '0';
      }
    });
    await expect.poll(readStoredGuestUserId).toBe(guestUserId);

    // The target guest signs up in its own browser context: the flow is the one the main page just completed,
    // with no storage, worker or account slot shared with it.
    targetContext = await browser.newContext({ignoreHTTPSErrors: true, viewport: page.viewportSize()});
    await guestFlow.prepareContext(targetContext);
    await guestFlow.routeContext(targetContext);
    const targetPage = await targetContext.newPage();
    await guestFlow.signUpGuest(targetPage, testInfo, APP_HOST, 'default-server-target-signup');
    // The guest username reaches the client a moment after the chat list shows, so wait for it.
    const readTargetUsername = () => targetPage.evaluate(async() => {
      const rootScope = (window as any).rootScope;
      const user = await rootScope.managers.appUsersManager.getUser(rootScope.myId.toUserId());
      return String(user?.username || '');
    });
    await expect.poll(readTargetUsername, {timeout: 30_000}).toMatch(/^guest_[a-z2-7]{16}$/);
    const targetUser = {
      id: await targetPage.evaluate(() => Number((window as any).rootScope.myId)),
      username: await readTargetUsername()
    };
    expect(targetUser.id).toBeGreaterThan(0);
    if(!targetUser.username) throw new Error('The target guest has no username');
    expect(targetUser.username).toMatch(/^guest_[a-z2-7]{16}$/);

    const profileFragment = await page.evaluate(async(username) => {
      const moduleUrl = new URL('/src/lib/fragmentLink.ts', window.location.origin).href;
      const {encodeFragmentLink} = await import(moduleUrl);
      return encodeFragmentLink({type: 1, username});
    }, targetUser.username);
    const profileUrl = await page.evaluate((fragment) => {
      const url = new URL(location.href);
      url.hash = fragment;
      return url.href;
    }, profileFragment);

    // Keep server selection only: account sign-in also mirrors legacy auth keys outside account1-4.
    const signedOutStorageState = await page.context().storageState();
    const signedOutServerStorageKeys = new Set([
      'teagram.server-choice.v1',
      'teagram.server-target.v1',
      'teagram.server-pins.v1',
      'teagram.active-server-id.v1'
    ]);
    signedOutStorageState.cookies = [];
    signedOutStorageState.origins = signedOutStorageState.origins
    .filter(({origin}) => origin === appOrigin.origin)
    .map(({origin, localStorage}) => ({
      origin,
      localStorage: localStorage.filter(({name}) => signedOutServerStorageKeys.has(name))
    }));
    expect(signedOutStorageState.cookies).toEqual([]);
    expect(signedOutStorageState.origins.every(({localStorage}) =>
      localStorage.every(({name}) => signedOutServerStorageKeys.has(name))
    )).toBe(true);

    // The profile fragment must survive the signed-out auth flow and open after the user signs in.
    signedOutContext = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: page.viewportSize(),
      storageState: signedOutStorageState
    });
    await guestFlow.prepareContext(signedOutContext);
    await guestFlow.routeContext(signedOutContext);
    const signedOutPage = await signedOutContext.newPage();
    await signedOutPage.goto(profileUrl, {waitUntil: 'domcontentloaded'});
    const auth = signedOutPage.locator('#auth-pages');
    await expect(auth).toBeVisible({timeout: 30_000});
    // The page may still be navigating while the auth screen settles, so a failed read counts as not yet.
    await expect.poll(() => signedOutPage.evaluate(() => location.hash).catch(() => '')).toMatch(/^#~/).catch(async() => {
      // Name the page state in the failure: the CI trace keeps no snapshots or page content.
      const state = await signedOutPage.evaluate(() => ({
        pathname: location.pathname,
        searchKeys: [...new URLSearchParams(location.search).keys()],
        entryHashes: (window as any).navigation?.entries().map((entry: any) => new URL(entry.url).hash.slice(0, 2)),
        chatManagerLoaded: !!(window as any).appImManager,
        authPages: !!document.querySelector('#auth-pages')
      })).catch(() => 'page state unavailable');
      throw new Error(`the profile fragment did not survive the signed-out start: ${JSON.stringify(state)}`);
    });
    // wait for the saved server to connect and mount the real sign-in form
    await waitForAppSignInCard(signedOutPage);
    const signInUsername = auth.getByRole('textbox', {name: 'Username'});
    await expect(signInUsername).toBeVisible({timeout: 30_000});
    await expect(signInUsername).toBeEnabled({timeout: 60_000});

    const warmup = await signedOutPage.evaluate(async(username) => {
      const moduleUrl = new URL('/src/pages/privateUsernameAuth.ts', window.location.origin).href;
      const {authenticatePrivateUsername} = await import(moduleUrl);
      const apiManager = (window as any).rootScope.managers.apiManager;
      return authenticatePrivateUsername(username, (method: any, params: any, options?: any) => {
        return options ? apiManager.invokeApi(method, params, options) : apiManager.invokeApi(method, params);
      });
    }, SERVER_USER);
    expect(warmup).toMatchObject({kind: 'password'});
    expect(deleteUnboundCustomServerAuthKeys()).toBeGreaterThan(0);

    await signInUsername.fill(SERVER_USER);
    await auth.getByRole('button', {name: 'Next', exact: true}).click();
    const password = auth.locator('input[name="notsearch_password"]');
    await expect(password).toBeVisible({timeout: 30_000});
    await password.fill(SERVER_PASSWORD);
    await auth.getByRole('button', {name: 'Next', exact: true}).click();
    await expect(signedOutPage.locator('#page-chats')).toBeVisible({timeout: 60_000});
    await signedOutPage.waitForFunction((expectedPeerId) => {
      const manager = (window as any).appImManager;
      return manager?.chat?.container?.isConnected && manager.chat.peerId === expectedPeerId;
    }, targetUser.id, {timeout: 60_000});
    // The target chat can mount before its async open handler finishes consuming the fragment.
    await expect.poll(() => signedOutPage.evaluate(() => location.hash), {timeout: 60_000}).not.toMatch(/^#~/);

    // Leave the app first: a fragment-only goto from the app URL is a same-document navigation, not a startup.
    await page.goto('about:blank');
    await page.goto(profileUrl, {waitUntil: 'domcontentloaded'});
    await expect(page.locator('#page-chats')).toBeVisible({timeout: 60_000});
    await expect(page.locator('#auth-pages')).toHaveCount(0);
    const targetPeerId = targetUser.id;
    await page.waitForFunction((expectedPeerId) => {
      const manager = (window as any).appImManager;
      return manager?.chats?.length > 0 && manager.chat?.container?.isConnected && manager.chat.peerId === expectedPeerId;
    }, targetPeerId, {timeout: 60_000});
    const profileChat = page.locator('#column-center .chat.active');
    await expect(profileChat).toBeVisible({timeout: 60_000});
    await expect(profileChat.locator('.topbar .user-title')).toContainText('Guest', {timeout: 60_000});
    expect(await page.evaluate(() => location.hash)).not.toMatch(/^#~/);
    expect(profileFragment).toMatch(/^#~/);

    const selfProfile = await page.evaluate(async() => {
      const rootScope = (window as any).rootScope;
      const user = await rootScope.managers.appUsersManager.getUser(rootScope.myId.toUserId());
      const moduleUrl = new URL('/src/lib/fragmentLink.ts', window.location.origin).href;
      const {encodeFragmentLink} = await import(moduleUrl);
      return {
        peerId: Number(rootScope.myId),
        fragment: encodeFragmentLink({type: 1, username: String(user?.username || '')})
      };
    });
    expect(selfProfile.fragment).toMatch(/^#~/);
    await page.evaluate((fragment) => {
      const url = new URL(location.href);
      url.hash = fragment;
      location.replace(url.href);
    }, selfProfile.fragment);
    await page.waitForFunction((expectedPeerId) => {
      const manager = (window as any).appImManager;
      return manager?.chat?.container?.isConnected && manager.chat.peerId === expectedPeerId;
    }, selfProfile.peerId, {timeout: 60_000});
    await expect.poll(() => page.evaluate(() => location.hash), {timeout: 60_000}).not.toMatch(/^#~/);

    const failedFragment = await page.evaluate(async(username) => {
      const manager = (window as any).appImManager;
      const op = manager.op.bind(manager);
      let attempts = 0;
      manager.op = (options: any) => {
        attempts++;
        if(attempts === 1) return Promise.reject(new Error('profile open failed'));
        return op(options);
      };
      const moduleUrl = new URL('/src/lib/fragmentLink.ts', window.location.origin).href;
      const {encodeFragmentLink} = await import(moduleUrl);
      const fragment = encodeFragmentLink({type: 1, username});
      location.hash = fragment;
      return fragment;
    }, targetUser.username);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe(failedFragment);
    await expect.poll(() => page.locator('body').textContent()).toContain('An error occurred. Please try again later.');
    await page.reload({waitUntil: 'domcontentloaded'});
    await expect(page.locator('#page-chats')).toBeVisible({timeout: 60_000});
    await page.waitForFunction((expectedPeerId) => {
      const manager = (window as any).appImManager;
      return manager?.chat?.container?.isConnected && manager.chat.peerId === expectedPeerId;
    }, targetPeerId, {timeout: 60_000}).catch(async() => {
      // Name the page state in the failure: the CI trace keeps no snapshots or page content.
      const state = await page.evaluate((expectedPeerId) => {
        const manager = (window as any).appImManager;
        return {
          hashKind: location.hash.slice(0, 2),
          chats: manager?.chats?.length,
          activePeerIsTarget: manager?.chat?.peerId === expectedPeerId,
          activePeerSet: manager?.chat?.peerId !== undefined,
          chatConnected: !!manager?.chat?.container?.isConnected,
          errorToast: !!document.body.textContent?.includes('An error occurred'),
          noUsernameToast: !!document.body.textContent?.includes('There is no Teagram account with this username.')
        };
      }, targetPeerId).catch(() => 'page state unavailable');
      throw new Error(`the target chat did not open after reload: ${JSON.stringify(state)}`);
    });
    // The target peer can already be active from before reload; wait for this hash handler to finish.
    await expect.poll(() => page.evaluate(() => location.hash), {timeout: 60_000}).not.toMatch(/^#~/);
    const authorizationState = await page.evaluate(async() => {
      try {
        const result = await (window as any).rootScope.managers.appAccountManager.getAuthorizations();
        return {type: result._, count: result.authorizations.length};
      } catch(error) {
        return {
          errorType: String((error as any)?.type || ''),
          errorMessage: String((error as any)?.message || error)
        };
      }
    });
    expect(authorizationState).toMatchObject({type: 'account.authorizations'});
    expect((authorizationState as {count?: number}).count).toBeGreaterThan(0);

    const sourceIdentity = await page.evaluate(() => ({
      userId: String((window as any).rootScope.myId),
      serverId: String((window as any).__TEAGRAM_ACTIVE_SERVER_ID__),
      serverChoice: localStorage.getItem('teagram.server-choice.v1')
    }));
    const crossServerRequests: string[] = [];
    page.context().on('request', (request) => {
      const url = new URL(request.url());
      if(url.hostname === CROSS_SERVER_HOST || url.hostname === CANCEL_SERVER_HOST) {
        crossServerRequests.push(url.href);
      }
    });
    const hostedProfileFragment = await page.evaluate(async({host, username}) => {
      const moduleUrl = new URL('/src/lib/fragmentLink.ts', window.location.origin).href;
      const {encodeFragmentLink} = await import(moduleUrl);
      return encodeFragmentLink({type: 1, host, username});
    }, {host: CROSS_SERVER_HOST, username: targetUser.username});
    const staleFragment = await page.evaluate(async({host, username}) => {
      const moduleUrl = new URL('/src/lib/fragmentLink.ts', window.location.origin).href;
      const {encodeFragmentLink} = await import(moduleUrl);
      return encodeFragmentLink({type: 1, host, username});
    }, {host: CANCEL_SERVER_HOST, username: targetUser.username});
    await page.evaluate(() => {
      const sourceUrl = new URL(location.href);
      sourceUrl.searchParams.set('account', '2');
      history.replaceState(history.state, '', sourceUrl.href);
    });
    await page.evaluate((fragment) => { location.hash = fragment; }, staleFragment);
    const firstConfirmation = page.getByRole('dialog', {name: 'Open link on another server'});
    await expect(firstConfirmation.getByText(CANCEL_SERVER_HOST, {exact: true})).toBeVisible({timeout: 30_000});
    await page.evaluate((fragment) => {
      const dialog = document.querySelector('[role="dialog"][aria-modal="true"]');
      const confirm = [...(dialog?.querySelectorAll('button') || [])]
      .find((button) => button.textContent === 'Confirm and open');
      if(!confirm) throw new Error('host confirmation button was not mounted');
      location.hash = fragment;
      confirm.click();
    }, hostedProfileFragment);
    const currentConfirmation = page.getByRole('dialog', {name: 'Open link on another server'});
    await expect(currentConfirmation.getByText(CROSS_SERVER_HOST, {exact: true})).toBeVisible({timeout: 30_000});
    expect(crossServerRequests).toEqual([]);
    const sourceLoginUsername = 'source_only_login_123';
    const sourceLoginUsernameKey = await page.evaluate(async() => {
      const moduleUrl = new URL('/src/config/serverSelection.ts', window.location.origin).href;
      const {SERVER_LOGIN_USERNAME_KEY} = await import(moduleUrl);
      return SERVER_LOGIN_USERNAME_KEY;
    });
    await page.evaluate(({key, value}) => sessionStorage.setItem(key, value), {
      key: sourceLoginUsernameKey,
      value: sourceLoginUsername
    });

    const targetServerPagePromise = page.context().waitForEvent('page');
    await currentConfirmation.getByRole('button', {name: 'Confirm and open', exact: true}).click();
    const targetServerPage = await targetServerPagePromise;
    const targetFirstUse = targetServerPage.getByRole('dialog', {name: 'Confirm this server'});
    await expect(targetFirstUse.getByText(CROSS_SERVER_HOST, {exact: true})).toBeVisible({timeout: 60_000});
    expect(new URL(targetServerPage.url()).searchParams.has('account')).toBe(false);
    expect(crossServerRequests.some((request) => request.includes('/.well-known/teagramd/client'))).toBe(true);
    await targetFirstUse.getByRole('button', {name: 'Confirm', exact: true}).click();
    const targetSignInUsername = targetServerPage.getByRole('textbox', {name: 'Username'});
    await expect(targetSignInUsername).toBeVisible({timeout: 60_000});
    await expect(targetSignInUsername).toHaveValue('');
    await expect(targetServerPage.getByRole('textbox', {name: 'Server address'})).toHaveAttribute('readonly', '');
    await expect(targetServerPage.getByRole('button', {name: 'Use another server'})).toHaveCount(0);
    expect(await page.evaluate((key) => sessionStorage.getItem(key), sourceLoginUsernameKey)).toBe(sourceLoginUsername);
    await expect(targetServerPage.locator('#page-chats')).toBeHidden();
    await targetServerPage.waitForFunction(
      () => /^custom-[0-9a-f]{64}$/.test(String((window as any).__TEAGRAM_ACTIVE_SERVER_ID__)),
      null,
      {timeout: 60_000}
    );
    await expect.poll(() => page.evaluate(() => String((window as any).rootScope.myId))).toBe(sourceIdentity.userId);
    expect(await page.evaluate(() => String((window as any).__TEAGRAM_ACTIVE_SERVER_ID__))).toBe(sourceIdentity.serverId);
    expect(await targetServerPage.evaluate(() => location.hash)).toMatch(/^#~/);
    const targetProfileStorage = await targetServerPage.evaluate(() => {
      const serverId = String((window as any).__TEAGRAM_ACTIVE_SERVER_ID__);
      return {
        serverId,
        profileAccount: localStorage.getItem(`teagram-${serverId}:account1`),
        sourceAccount: localStorage.getItem('account1'),
        serverChoice: localStorage.getItem('teagram.server-choice.v1')
      };
    });
    expect(targetProfileStorage.sourceAccount).not.toBeNull();
    // The sign-in page may store its own unauthenticated key; it must have no user and never copy the source key.
    const profileAccount = targetProfileStorage.profileAccount === null ? {} : JSON.parse(targetProfileStorage.profileAccount);
    const sourceAccount = JSON.parse(targetProfileStorage.sourceAccount!);
    expect(profileAccount.userId || '0').toBe('0');
    expect(sourceAccount.dc2_auth_key).toBeTruthy();
    expect(profileAccount.dc2_auth_key).not.toBe(sourceAccount.dc2_auth_key);
    expect(targetProfileStorage.serverChoice).toBe(sourceIdentity.serverChoice);

    const targetLocalFragment = await targetServerPage.evaluate(async(username) => {
      const moduleUrl = new URL('/src/lib/fragmentLink.ts', window.location.origin).href;
      const {encodeFragmentLink} = await import(moduleUrl);
      return encodeFragmentLink({type: 1, username});
    }, targetUser.username);
    const targetProfileUrl = new URL(targetServerPage.url());
    targetProfileUrl.searchParams.set('__tg_cross_server_profile', '1');
    targetProfileUrl.hash = targetLocalFragment;
    const openLinkedProfilePage = async(context: {host: string, pendingFragment?: string, ready?: boolean}) => {
      const linkedPage = await page.context().newPage();
      await linkedPage.addInitScript(({key, value}) => {
        if(!sessionStorage.getItem(key)) sessionStorage.setItem(key, JSON.stringify(value));
      }, {key: 'teagram.cross-server-profile-context.v1', value: context});
      await linkedPage.goto(targetProfileUrl.href, {waitUntil: 'domcontentloaded'});
      return linkedPage;
    };

    const restoredProfilePage = await openLinkedProfilePage({
      host: CROSS_SERVER_HOST,
      pendingFragment: targetLocalFragment,
      ready: true
    });
    await expect(restoredProfilePage.getByRole('textbox', {name: 'Username'})).toBeVisible({timeout: 60_000});
    await expect(restoredProfilePage.getByRole('dialog', {name: 'Confirm this server'})).toHaveCount(0);
    await restoredProfilePage.waitForFunction(
      (serverId) => String((window as any).__TEAGRAM_ACTIVE_SERVER_ID__) === serverId,
      targetProfileStorage.serverId,
      {timeout: 60_000}
    );
    await restoredProfilePage.close();

    const pinnedProfilePage = await openLinkedProfilePage({
      host: CROSS_SERVER_HOST,
      pendingFragment: targetLocalFragment
    });
    await expect(pinnedProfilePage.getByRole('textbox', {name: 'Username'})).toBeVisible({timeout: 60_000});
    await expect(pinnedProfilePage.getByRole('dialog', {name: 'Confirm this server'})).toHaveCount(0);
    await pinnedProfilePage.waitForFunction(
      (serverId) => String((window as any).__TEAGRAM_ACTIVE_SERVER_ID__) === serverId,
      targetProfileStorage.serverId,
      {timeout: 60_000}
    );
    await pinnedProfilePage.close();

    await targetServerPage.evaluate((host) => {
      const pins = JSON.parse(localStorage.getItem('teagram.server-pins.v1') || '{}');
      if(!pins[host]) throw new Error('linked server pin was not saved');
      pins[host].key_fingerprint = '0'.repeat(64);
      localStorage.setItem('teagram.server-pins.v1', JSON.stringify(pins));
    }, CROSS_SERVER_HOST);
    const changedKeyPage = await openLinkedProfilePage({
      host: CROSS_SERVER_HOST,
      pendingFragment: targetLocalFragment
    });
    const changedKeyPrompt = changedKeyPage.getByRole('dialog', {name: 'Server identity changed'});
    await expect(changedKeyPrompt).toBeVisible({timeout: 60_000});
    await expect(changedKeyPrompt.getByText('Pinned fingerprint', {exact: true})).toBeVisible();
    await expect(changedKeyPrompt.getByText('Presented fingerprint', {exact: true})).toBeVisible();
    await changedKeyPrompt.getByRole('button', {name: 'Cancel', exact: true}).click();
    await expect(changedKeyPrompt).toHaveCount(0);
    await changedKeyPage.close();

    const targetWarmup = await targetServerPage.evaluate(async(username) => {
      const moduleUrl = new URL('/src/pages/privateUsernameAuth.ts', window.location.origin).href;
      const {authenticatePrivateUsername} = await import(moduleUrl);
      const apiManager = (window as any).rootScope.managers.apiManager;
      return authenticatePrivateUsername(username, (method: any, params: any, options?: any) => {
        return options ? apiManager.invokeApi(method, params, options) : apiManager.invokeApi(method, params);
      });
    }, SERVER_USER);
    expect(targetWarmup).toMatchObject({kind: 'password'});
    expect(deleteUnboundCustomServerAuthKeys()).toBeGreaterThan(0);
    await targetSignInUsername.fill(SERVER_USER);
    const targetAuth = targetServerPage.locator('#auth-pages');
    await targetAuth.getByRole('button', {name: 'Next', exact: true}).click();
    const targetPassword = targetAuth.locator('input[name="notsearch_password"]');
    await expect(targetPassword).toBeVisible({timeout: 30_000});
    await targetPassword.fill(SERVER_PASSWORD);
    await targetAuth.getByRole('button', {name: 'Next', exact: true}).click();
    await expect(targetServerPage.locator('#page-chats')).toBeVisible({timeout: 60_000});
    await targetServerPage.waitForFunction((expectedPeerId) => {
      const manager = (window as any).appImManager;
      return manager?.chat?.container?.isConnected && manager.chat.peerId === expectedPeerId;
    }, targetUser.id, {timeout: 60_000});
    await expect.poll(() => targetServerPage.evaluate(() => location.hash), {timeout: 60_000}).not.toMatch(/^#~/);

    await targetServerPage.close();
    expect(guestFlow.turnstileRequests).toEqual([]);
  } finally {
    try {
      await signedOutContext?.close();
    } finally {
      try {
        await targetContext?.close();
      } finally {
        try {
          await page.close();
          await page.context().unrouteAll({behavior: 'wait'});
        } finally {
          await guestFlow.edgeProxy.close();
        }
      }
    }
  }
});

test('gives a new channel an invite link, revokes it and makes the channel public', async({page}, testInfo) => {
  test.setTimeout(240_000);
  const serverHttpUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_HTTP_URL;
  const serverWebSocketUrl = process.env.TEAGRAM_CUSTOM_SERVER_TEST_WS_URL;
  const hasServerFixture = !!serverHttpUrl && !!serverWebSocketUrl;
  test.skip(!process.env.CI && !hasServerFixture, 'CI must provide the local Teagram server');
  if(!hasServerFixture) throw new Error('CI must provide the local Teagram server');

  await expectCustomServerFixture(serverHttpUrl);
  const {appPort, appOrigin} = getGuestSignupApp(testInfo);
  const guestFlow = await setupGuestSignupFlow({
    appPort,
    appOrigin,
    serverHttpUrl,
    serverWebSocketUrl,
    discoveryHost: SERVER_HOST,
    directoryPrefix: 'teagram-channel-invite-link-'
  });

  try {
    await guestFlow.prepareContext(page.context());
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {origin: appOrigin.origin});
    await guestFlow.routeContext(page.context());
    await guestFlow.signInUser(page, SERVER_HOST, testInfo);
    await page.waitForFunction(() => (window as any).appImManager?.startupLink?.phase === 'ready');
    // * the two columns side by side, the config's viewport is a phone's
    await page.setViewportSize({width: 1280, height: 800});

    await page.evaluate(async() => {
      const {appImManager, rootScope} = window as any;
      const chatId = await rootScope.managers.appChatsManager.createChannel({title: 'Links test', about: '', broadcast: true});
      await appImManager.setInnerPeer({peerId: -chatId});
    });

    const column = page.locator('#column-right');
    await page.locator('#column-center .chat.active .chat-info').click();
    await column.getByRole('button', {name: 'Edit', exact: true}).click();

    const channelType = column.locator('.group-type-container');
    const openChannelType = () => column.locator('.edit-peer-container .row').filter({hasText: 'Channel Type'}).click();
    const linkTitle = channelType.locator('.row-title').filter({hasText: '#~'});
    const back = (tab: ReturnType<typeof column.locator>) => tab.locator('.sidebar-close-button').click();

    await openChannelType();
    await expect(linkTitle).toBeVisible({timeout: 30_000});
    await expect(channelType.getByRole('radio', {name: /Private Channel/})).toBeChecked();
    const firstLink = await linkTitle.innerText();
    await back(channelType);

    // * the same link on Invite Links, and no second one
    const inviteLinks = column.locator('.chat-folders-container');
    await column.locator('.edit-peer-container .row').filter({hasText: 'Invite Links'}).click();
    const shownLink = inviteLinks.locator('.invite-link-text');
    // * the box cuts the middle of a long link out, its end stays
    await expect(shownLink).toContainText(firstLink.slice(-8), {timeout: 30_000});
    await expect(inviteLinks.getByRole('button', {name: 'Share Link'})).toBeEnabled();
    await inviteLinks.getByRole('button', {name: 'More'}).click();
    const menu = page.locator('.btn-menu.active');
    await expect(menu.locator('.btn-menu-item')).toHaveText([/Copy Link/, /Share Link/, /Revoke Link/]);
    await menu.locator('.btn-menu-item').filter({hasText: 'Revoke Link'}).click();
    await page.locator('.popup-confirmation').getByRole('button', {name: 'Revoke'}).click();
    await expect(shownLink).not.toContainText(firstLink.slice(-8), {timeout: 30_000});
    // * the start of the replacement, as long as the box keeps of it
    await expect(shownLink).toContainText('links.');

    // * what Copy and Share hand over now, held against the link Channel Type shows below
    await inviteLinks.getByRole('button', {name: 'More'}).click();
    await menu.locator('.btn-menu-item').filter({hasText: 'Copy Link'}).click();
    const copiedLink = await page.evaluate(() => navigator.clipboard.readText());
    // * while the toast is up, the next click only closes it
    await expect(page.locator('.toast')).toHaveCount(0);
    await inviteLinks.getByRole('button', {name: 'Share Link'}).click();
    await page.locator('.popup-forward.active .chatlist a.row').filter({hasText: 'Links test'}).first().click();
    const sharedMessage = page.locator('#column-center .chat.active .bubble:not(.service) .message').last();
    await expect(sharedMessage).toContainText('links.example.test/', {timeout: 30_000});
    await back(inviteLinks);

    const checkInvite = (link: string) => page.evaluate(async(fragment) => {
      const {rootScope} = window as any;
      // * a type 4 link is its header byte and the hash, which is what the server takes
      const bytes = atob(fragment.replace(/-/g, '+').replace(/_/g, '/')).slice(1);
      const code = btoa(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      try {
        return (await rootScope.managers.appChatInvitesManager.checkChatInvite(code))._ as string;
      } catch(error) {
        return (error as {type: string}).type;
      }
    }, link.split('#~')[1]);
    // * what the server answers to a link that no longer lets anyone in
    expect(await checkInvite(firstLink)).toBe('PEER_ID_INVALID');

    await openChannelType();
    await expect(linkTitle).toBeVisible({timeout: 30_000});
    const secondLink = await linkTitle.innerText();
    expect(secondLink).not.toBe(firstLink);
    expect(copiedLink).toBe(secondLink);
    await expect(sharedMessage).toContainText(secondLink);
    expect(await checkInvite(secondLink)).toBe('chatInviteAlready');
    await channelType.getByRole('button', {name: 'Revoke Link'}).click();
    await page.locator('.popup-confirmation').getByRole('button', {name: 'Revoke'}).click();
    await expect(linkTitle).not.toHaveText(secondLink, {timeout: 30_000});
    await expect(linkTitle).toBeVisible();
    await expect(channelType.getByText('This is an existing link')).toHaveCount(0);
    expect(await checkInvite(secondLink)).toBe('PEER_ID_INVALID');
    const thirdLink = await linkTitle.innerText();

    // * the profile offers the live link, not one that was revoked
    await back(channelType);
    await expect(channelType).toHaveCount(0);
    await back(column.locator('.edit-peer-container'));
    // * the profile's own rows: the shared message is listed below them, under the chat's links
    const profileLinks = column.locator('.profile-content .sidebar-left-section .row-title');
    await expect(profileLinks.getByText(thirdLink, {exact: true})).toBeVisible();
    await expect(profileLinks.getByText(secondLink, {exact: true})).toHaveCount(0);
    await column.getByRole('button', {name: 'Edit', exact: true}).click();
    await column.locator('.edit-peer-container .row').filter({hasText: 'Invite Links'}).click();
    await expect(shownLink).toContainText(thirdLink.slice(-8));
    await back(inviteLinks);
    await openChannelType();
    await expect(linkTitle).toHaveText(thirdLink);

    await channelType.locator('label').filter({hasText: 'Public Channel'}).click();
    const username = `links_${Date.now().toString(36)}`;
    await channelType.getByRole('textbox', {name: 'Username'}).fill(username);
    await expect(channelType.getByText('Username is available')).toBeVisible({timeout: 30_000});
    await channelType.getByRole('button', {name: 'Save', exact: true}).click();
    await expect(channelType).toHaveCount(0, {timeout: 30_000});
    await expect(column.locator('.edit-peer-container .row').filter({hasText: 'Channel Type'})).toContainText('Public');
  } finally {
    try {
      await page.close();
      await page.context().unrouteAll({behavior: 'wait'});
    } finally {
      await guestFlow.edgeProxy.close();
    }
  }
});
