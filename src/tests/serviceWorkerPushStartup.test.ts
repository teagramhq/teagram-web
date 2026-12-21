import {afterEach, expect, test, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  error: vi.fn(),
  readAccounts: vi.fn(),
  resolveSlotMap: undefined as ((value: [string, number][]) => void) | undefined
}));

vi.mock('@lib/serviceWorker/index.service', () => ({
  log: Object.assign(vi.fn(), {error: mocks.error, warn: vi.fn()}),
  serviceMessagePort: {invoke: mocks.invoke}
}));
vi.mock('@helpers/context', async(importOriginal) => ({
  ...await importOriginal<typeof import('@helpers/context')>(),
  getWindowClients: async() => [{}]
}));
vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {isUsingPasscode: async() => false}}));
vi.mock('@lib/passcode/keyStore', () => ({default: {get: async(): Promise<undefined> => undefined}}));
vi.mock('@lib/files/idb', () => ({
  default: class {
    get(key: string) {
      if(key === 'push_accounts') return mocks.readAccounts();
      if(key === 'push_keys_ids_base64') {
        return Promise.resolve(['slot-three-key']);
      }

      if(key === 'push_keys_ids_with_accounts') {
        return new Promise<[string, number][]>((resolve) => mocks.resolveSlotMap = resolve);
      }

      return Promise.resolve(undefined);
    }

    save() {}
  }
}));

test.each([false, true])('retries failed startup reads when routing a click (second read fails: %s)', async(failAgain) => {
  const error = new Error('account storage unavailable');
  mocks.readAccounts.mockRejectedValueOnce(error);
  if(failAgain) mocks.readAccounts.mockRejectedValueOnce(error);
  else mocks.readAccounts.mockResolvedValueOnce({3: 300});
  const listeners = new Map<string, EventListener>();
  const openWindow = vi.fn();
  vi.stubGlobal('self', {
    addEventListener: (type: string, callback: EventListener) => listeners.set(type, callback),
    clients: {matchAll: async(): Promise<WindowClient[]> => [], openWindow}
  });
  vi.stubGlobal('setInterval', vi.fn());
  const {onPing} = await import('@lib/serviceWorker/push');
  mocks.resolveSlotMap!([]);
  await vi.waitFor(() => expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining('read'), 'push_accounts', error));
  let handled!: Promise<unknown>;
  listeners.get('notificationclick')!({
    notification: {close: vi.fn(), data: {user_id: 300, custom: {msg_id: 'retry'}}},
    action: '',
    waitUntil: (promise: Promise<unknown>) => handled = promise
  } as unknown as NotificationEvent);
  await handled;
  expect(mocks.readAccounts).toHaveBeenCalledTimes(2);
  if(!failAgain) {
    expect(openWindow).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({search: '?account=3'}));
    return;
  }

  expect(openWindow).not.toHaveBeenCalled();
  const {connectedServerIds} = await import('@lib/serviceWorker/connectedServers');
  const {getActiveServerId} = await import('@config/serverContext');
  const {setClientAccount} = await import('@lib/serviceWorker/clientAccounts');
  const tab = {id: 'recipient'};
  connectedServerIds.set(tab.id, getActiveServerId());
  setClientAccount(tab.id, 3, 300);
  await onPing({localNotifications: true, accounts: {3: 300}} as any, tab as any);
  expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith('pushClick',
    expect.objectContaining({accountNumber: 3, user_id: 300}), false, tab, undefined, 10_000);
});

test('keeps an encrypted push alive while the account slot map loads after worker startup', async() => {
  mocks.readAccounts.mockResolvedValue(undefined);
  const listeners = new Map<string, EventListener>();
  vi.stubGlobal('self', {
    addEventListener: (type: string, callback: EventListener) => listeners.set(type, callback),
    registration: {showNotification: vi.fn()},
    setInterval: vi.fn()
  });
  vi.stubGlobal('setInterval', vi.fn());

  await import('@lib/serviceWorker/push');
  const pushListener = listeners.get('push');
  expect(pushListener).toBeDefined();

  let waitUntilPromise: Promise<unknown>;
  const waitUntil = vi.fn((promise: Promise<unknown>) => waitUntilPromise = promise);
  const event = {
    data: {json: () => ({p: 'slot-three-key.encrypted'})},
    waitUntil
  } as unknown as PushEvent;

  expect(() => pushListener!(event)).not.toThrow();
  expect(waitUntil).toHaveBeenCalledOnce();

  mocks.invoke.mockResolvedValue({});
  mocks.resolveSlotMap!([['slot-three-key', 3]]);
  await waitUntilPromise!;

  expect(mocks.invoke).toHaveBeenCalledWith('decryptPush', {
    p: 'slot-three-key.encrypted',
    keyIdBase64: 'slot-three-key'
  }, undefined, undefined, undefined, 1000);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.clearAllMocks();
});
