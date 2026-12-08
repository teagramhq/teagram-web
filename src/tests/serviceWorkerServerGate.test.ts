import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const activeServer = vi.hoisted(() => ({id: 'server-a'}));
const windowClients = vi.hoisted(() => ({value: [] as any[]}));
const accountMocks = vi.hoisted(() => ({
  deleteClientAccount: vi.fn(),
  getClientAccount: vi.fn(),
  setClientAccount: vi.fn(),
  setClientConnected: vi.fn()
}));

vi.mock('@config/serverContext', async(importOriginal) => {
  const actual = await importOriginal<typeof import('@config/serverContext')>();
  return {...actual, getActiveServerId: () => activeServer.id};
});

vi.mock('@environment/ctx', () => ({default: globalThis.self}));
vi.mock('@helpers/context', async(importOriginal) => {
  const actual = await importOriginal<typeof import('@helpers/context')>();
  return {...actual, getWindowClients: async(): Promise<any[]> => windowClients.value};
});
vi.mock('@lib/serviceWorker/clientAccounts', () => ({
  default: accountMocks.getClientAccount,
  deleteClientAccount: accountMocks.deleteClientAccount,
  setClientAccount: accountMocks.setClientAccount,
  setClientConnected: accountMocks.setClientConnected
}));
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

async function getServiceHandler(name: string) {
  const listeners = (serviceWorker.serviceMessagePort as any).listeners[name] as Set<{callback: Function}>;
  return listeners?.values().next().value?.callback as ((payload: unknown, source: unknown) => void) | undefined;
}

describe('service worker server gate', () => {
  beforeEach(async() => {
    vi.resetModules();
    vi.clearAllMocks();
    activeServer.id = 'server-a';
    windowClients.value = [];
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
      port1 = {};
      port2 = {};
    });

    serviceWorker = await import('@lib/serviceWorker/index.service');
    vi.spyOn(serviceWorker.serviceMessagePort, 'invokeVoid').mockImplementation(() => undefined as any);
    vi.spyOn(serviceWorker.serviceMessagePort, 'attachPort').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('does not connect a window whose hello identifies another server', async() => {
    const client = {id: 'window-a', frameType: 'top-level'};
    sendWorkerMessage({type: 'teagram:server-handshake', serverId: 'server-a'}, client);
    sendWorkerMessage({type: 'teagram:server-handshake-ack', serverId: 'server-a'}, client);

    const connectedWindows = (workerContext as any).connectedWindows as Map<string, unknown>;
    expect(connectedWindows.has(client.id)).toBe(true);
    connectedWindows.clear();

    (serviceWorker.serviceMessagePort.invokeVoid as any).mockClear();
    const hello = await getServiceHandler('hello');
    if(!hello) throw new Error('service worker hello handler was not registered');
    hello({serverId: 'server-b'}, client);

    expect(connectedWindows.has(client.id)).toBe(false);
    expect(serviceWorker.serviceMessagePort.invokeVoid).not.toHaveBeenCalledWith('hello', expect.anything(), client);
  });

  it('does not accept account routing from another server', async() => {
    const client = {id: 'window-b', frameType: 'top-level'};
    sendWorkerMessage({type: 'teagram:server-handshake', serverId: 'server-b'}, client);
    sendWorkerMessage({type: 'teagram:server-handshake-ack', serverId: 'server-b'}, client);

    const connectedWindows = (workerContext as any).connectedWindows as Map<string, unknown>;
    const tabAccount = await getServiceHandler('tabAccount');
    expect(tabAccount).toBeTypeOf('function');
    tabAccount?.(2, client);

    expect(connectedWindows.has(client.id)).toBe(false);
    expect(accountMocks.setClientAccount).not.toHaveBeenCalled();
    expect(serviceWorker.serviceMessagePort.invokeVoid).not.toHaveBeenCalledWith('hello', expect.anything(), client);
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
