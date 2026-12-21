import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const activeServer = vi.hoisted(() => ({id: 'server-a'}));
const windowClients = vi.hoisted(() => ({value: [] as any[]}));
const handshake = vi.hoisted(() => ({onMessage: undefined as ((event: {data: unknown}) => void) | undefined}));

vi.mock('@config/serverContext', async(importOriginal) => {
  const actual = await importOriginal<typeof import('@config/serverContext')>();
  return {...actual, getActiveServerId: () => activeServer.id};
});

vi.mock('@environment/ctx', () => ({default: globalThis.self}));
vi.mock('@helpers/context', async(importOriginal) => {
  const actual = await importOriginal<typeof import('@helpers/context')>();
  return {...actual, getWindowClients: async(): Promise<any[]> => windowClients.value};
});
vi.mock('@helpers/listenMessagePort', () => ({default: vi.fn()}));
vi.mock('@lib/serviceWorker/clearOldCache', () => ({watchCacheStoragesLifetime: vi.fn()}));
vi.mock('@lib/serviceWorker/watchMtprotoOnDev', () => ({watchMtprotoOnDev: vi.fn()}));
vi.mock('@lib/serviceWorker/push', () => ({
  closeAllNotifications: vi.fn(),
  fillPushObject: vi.fn(),
  onPing: vi.fn(),
  onShownNotification: vi.fn(),
  resetPushAccounts: vi.fn()
}));
vi.mock('@lib/crypto/cryptoMessagePort', () => ({default: {attachPort: vi.fn(), detachPort: vi.fn()}}));
vi.mock('@lib/files/idb', () => ({IDB: {closeDatabasesForServer: vi.fn()}}));
vi.mock('@lib/serviceWorker/download', () => ({
  default: () => ({onDownloadFetch: vi.fn(), onClosedWindows: vi.fn()})
}));
vi.mock('@lib/serviceWorker/share', () => ({
  default: vi.fn(),
  checkWindowClientForDeferredShare: vi.fn()
}));

type MessageListener = {
  callback: (event: any) => void,
  options?: boolean | AddEventListenerOptions
};

type WorkerContext = {
  listeners: Map<string, MessageListener[]>,
  addEventListener: (type: string, callback: (event: any) => void, options?: boolean | AddEventListenerOptions) => void,
  clients: {matchAll: () => Promise<any[]>},
  caches: {delete: () => Promise<boolean>},
  skipWaiting: () => Promise<void>,
  [key: string]: any
};

let workerContext: WorkerContext;
let serviceWorker: typeof import('@lib/serviceWorker/index.service');

function sendWorkerMessage(data: unknown, source: {id: string, frameType: string}) {
  const listener = workerContext.listeners.get('message')?.find(({options}) =>
    typeof options === 'object' && options.capture
  );
  if(!listener) throw new Error('service worker message gate was not registered');

  listener.callback({
    data,
    source,
    ports: [{postMessage: vi.fn(), close: vi.fn()}],
    stopImmediatePropagation: vi.fn()
  });
}

async function getHelloHandler() {
  const listeners = (serviceWorker.serviceMessagePort as any).listeners.hello as Set<{callback: Function}>;
  const [listener] = listeners;
  if(!listener) throw new Error('service worker hello handler was not registered');
  return listener.callback as (payload: unknown, source: unknown) => void;
}

describe('service worker server gate', () => {
  beforeEach(async() => {
    vi.resetModules();
    activeServer.id = 'server-a';
    windowClients.value = [];
    handshake.onMessage = undefined;
    workerContext = {
      listeners: new Map(),
      addEventListener(type, callback, options) {
        const listeners = this.listeners.get(type) ?? [];
        listeners.push({callback, options});
        this.listeners.set(type, listeners);
      },
      clients: {matchAll: async() => windowClients.value},
      caches: {delete: async() => true},
      skipWaiting: async() => undefined,
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis)
    };

    vi.stubGlobal('self', workerContext);
    vi.stubGlobal('MessageChannel', class {
      port1 = {
        addEventListener: (_type: string, callback: (event: {data: unknown}) => void) => {
          handshake.onMessage = callback;
        },
        start: vi.fn(),
        close: vi.fn()
      };
      port2 = {};
    });

    serviceWorker = await import('@lib/serviceWorker/index.service');
    vi.spyOn(serviceWorker.serviceMessagePort, 'invokeVoid').mockImplementation(() => undefined as any);
    vi.spyOn(serviceWorker.serviceMessagePort, 'attachPort').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('warns when a client never answers the startup handshake', async() => {
    vi.useFakeTimers();
    const warn = vi.spyOn(serviceWorker.log, 'warn');
    const client = {id: 'window-timeout', postMessage: vi.fn()} as any;
    const result = serviceWorker.getClientServerId(client);

    await vi.advanceTimersByTimeAsync(5000);
    await expect(result).resolves.toEqual({serverId: undefined, failureReason: 'timed out after 5 seconds'});
    expect(warn).toHaveBeenCalledWith('client server handshake failed', client.id, 'timed out after 5 seconds', undefined);
  });

  it('warns when postMessage throws during the startup handshake', async() => {
    const error = new Error('window became unavailable');
    const warn = vi.spyOn(serviceWorker.log, 'warn');
    const client = {id: 'window-unavailable', postMessage: vi.fn(() => { throw error; })} as any;

    await expect(serviceWorker.getClientServerId(client)).resolves.toEqual({
      serverId: undefined,
      failureReason: 'postMessage failed'
    });
    expect(warn).toHaveBeenCalledWith('client server handshake failed', client.id, 'postMessage failed', error);
  });

  it('warns when the startup handshake reports a different server', async() => {
    const warn = vi.spyOn(serviceWorker.log, 'warn');
    const client = {id: 'window-foreign', postMessage: vi.fn()} as any;
    const result = serviceWorker.getClientServerId(client);

    handshake.onMessage?.({data: {accepted: true, serverId: 'server-b'}});

    await expect(result).resolves.toEqual({
      serverId: 'server-b',
      failureReason: 'server mismatch: expected server-a, received server-b'
    });
    expect(warn).toHaveBeenCalledWith(
      'client server handshake failed', client.id, 'server mismatch: expected server-a, received server-b', undefined
    );
  });

  it('does not connect a window whose hello identifies another server', async() => {
    const client = {id: 'window-a', frameType: 'top-level'};
    sendWorkerMessage({type: 'teagram:server-handshake', serverId: 'server-a'}, client);
    sendWorkerMessage({type: 'teagram:server-handshake-ack', serverId: 'server-a'}, client);

    const connectedWindows = (workerContext as any).connectedWindows as Map<string, unknown>;
    expect(connectedWindows.has(client.id)).toBe(true);
    connectedWindows.clear();

    (serviceWorker.serviceMessagePort.invokeVoid as any).mockClear();
    const hello = await getHelloHandler();
    hello({serverId: 'server-b'}, client);

    expect(connectedWindows.has(client.id)).toBe(false);
    expect(serviceWorker.serviceMessagePort.invokeVoid).not.toHaveBeenCalledWith('hello', expect.anything(), client);
  });

  it('does not take the account a window of another server reports', async() => {
    const {connectedServerIds} = await import('@lib/serviceWorker/connectedServers');
    const {default: getClientAccount} = await import('@lib/serviceWorker/clientAccounts');
    const foreign = {id: 'window-b', frameType: 'top-level', url: 'https://web.teagram.io/?account=1'};
    const own = {id: 'window-a', frameType: 'top-level', url: 'https://web.teagram.io/?account=1'};
    connectedServerIds.set(foreign.id, 'server-b');
    connectedServerIds.set(own.id, 'server-a');

    const listeners = (serviceWorker.serviceMessagePort as any).listeners.tabAccount as Set<{callback: Function}>;
    const [listener] = listeners;
    if(!listener) throw new Error('service worker tabAccount handler was not registered');
    listener.callback({accountNumber: 2, userId: 200}, foreign);
    listener.callback({accountNumber: 2, userId: 200}, own);

    expect(await getClientAccount(own as any)).toBe(2);
    const warn = vi.spyOn(serviceWorker.log, 'warn');
    listener.callback(3, own);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('tabAccount'), own.id);
    expect(await getClientAccount(own as any)).toBe(2);
    // * no report taken: the account falls back to the url's, after the answer timeout
    expect(await getClientAccount(foreign as any)).toBe(1);
  });

  it('takes a ping over the port sent to a window for that window', async() => {
    const {getPingClient} = await import('@lib/serviceWorker/pingClients');
    const client = {id: 'window-a', frameType: 'top-level'};
    sendWorkerMessage({type: 'teagram:server-handshake', serverId: 'server-a'}, client);
    sendWorkerMessage({type: 'teagram:server-handshake-ack', serverId: 'server-a'}, client);

    const attachPort = serviceWorker.serviceMessagePort.attachPort as any;
    expect(attachPort).toHaveBeenCalledTimes(1);
    const [port] = attachPort.mock.calls[0];
    expect(getPingClient(port)).toBe(client);
  });

  it('broadcasts only to windows recorded as connected', async() => {
    const connected = {id: 'connected-window'};
    const unconnected = {id: 'unconnected-window'};
    windowClients.value = [unconnected];
    const connectedWindows = (workerContext as any).connectedWindows as Map<string, unknown>;
    connectedWindows.set(connected.id, connected);
    (serviceWorker.serviceMessagePort.invokeVoid as any).mockClear();

    await (serviceWorker.invokeVoidAll as any)('pushClick', {id: 'notification'});
    await Promise.resolve();

    expect(serviceWorker.serviceMessagePort.invokeVoid).toHaveBeenCalledTimes(1);
    expect(serviceWorker.serviceMessagePort.invokeVoid).toHaveBeenCalledWith(
      'pushClick',
      {id: 'notification'},
      connected
    );
    expect(serviceWorker.serviceMessagePort.invokeVoid).not.toHaveBeenCalledWith(
      'pushClick',
      {id: 'notification'},
      unconnected
    );
  });
});
