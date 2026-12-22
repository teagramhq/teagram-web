import {afterEach, expect, test, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  error: vi.fn(),
  getWindowClients: vi.fn(async(): Promise<unknown[]> => [{}]),
  read: vi.fn<(key: string) => Promise<unknown>>(),
  readAccounts: vi.fn(),
  resolveSlotMap: undefined as ((value: [string, number][]) => void) | undefined
}));

vi.mock('@lib/serviceWorker/index.service', () => ({
  log: Object.assign(vi.fn(), {error: mocks.error, warn: vi.fn()}),
  serviceMessagePort: {invoke: mocks.invoke}
}));
vi.mock('@helpers/context', async(importOriginal) => ({
  ...await importOriginal<typeof import('@helpers/context')>(),
  getWindowClients: mocks.getWindowClients
}));
vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {isUsingPasscode: async() => false}}));
vi.mock('@lib/passcode/keyStore', () => ({default: {get: async(): Promise<undefined> => undefined}}));
vi.mock('@lib/files/idb', () => ({
  default: class {
    get(key: string) {
      if(mocks.read.getMockImplementation()) return mocks.read(key);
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

async function startWorkerWithFailedRead(key: string, storage: Record<string, unknown>, firefox = false) {
  const error = new Error('storage unavailable');
  // Both the startup preload and the first push encounter the outage.
  const read = vi.fn().mockRejectedValueOnce(error).mockRejectedValueOnce(error).mockResolvedValue(storage[key]);
  mocks.read.mockImplementation((name) => name === key ? read() : Promise.resolve(storage[name]));
  mocks.getWindowClients.mockResolvedValue([]);
  const listeners = new Map<string, EventListener>();
  const showNotification = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('self', {
    addEventListener: (type: string, callback: EventListener) => listeners.set(type, callback),
    registration: {showNotification}
  });
  if(firefox) {
    const firefoxNavigator = new Proxy(navigator, {
      get: (target, property) => property === 'userAgent' ? 'Mozilla/5.0 Firefox/120.0' : Reflect.get(target, property, target)
    });
    vi.stubGlobal('navigator', firefoxNavigator);
  }
  vi.stubGlobal('setInterval', vi.fn());
  await import('@lib/serviceWorker/push');
  await vi.waitFor(() => expect(mocks.error).toHaveBeenCalledWith('push storage read failed', key, error));

  const push = async(data: object) => {
    const waitUntil = vi.fn();
    listeners.get('push')!({data: {json: () => data}, waitUntil} as unknown as PushEvent);
    expect(waitUntil).toHaveBeenCalledOnce();
    await waitUntil.mock.calls[0][0];
  };
  return {push, read, showNotification};
}

test.each(['push_keys_ids_with_accounts', 'push_keys_ids_base64', 'push_accounts'])(
  'shows a generic notification when %s fails and retries on the next encrypted push', async(key) => {
    const {push, read, showNotification} = await startWorkerWithFailedRead(key, {
      push_keys_ids_with_accounts: key === 'push_keys_ids_with_accounts' ? [['third-key', 3]] : [],
      push_keys_ids_base64: ['third-key'],
      push_accounts: {3: 300}
    });
    const payload = {p: 'third-key.encrypted'};
    await push(payload);
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(showNotification).toHaveBeenCalledExactlyOnceWith('Telegram', expect.objectContaining({
      body: 'You have a new message', tag: 'unknown_peer'
    }));
    const {data} = showNotification.mock.calls[0][1];
    expect(data.accountNumber).toBeUndefined();
    expect(data.user_id).toBeUndefined();
    expect(data.keyIdBase64).toBeUndefined();
    expect(data.p).toBeUndefined();

    mocks.invoke.mockRejectedValueOnce(new Error('locked'));
    await push(payload);
    expect(read).toHaveBeenCalledTimes(3);
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith('decryptPush', {...payload, keyIdBase64: 'third-key'},
      undefined, undefined, undefined, 1000);
    expect(showNotification.mock.calls[1][1].data).toMatchObject({accountNumber: 3, keyIdBase64: 'third-key'});
  }
);

test('a plaintext push uses default language only until the next successful read', async() => {
  const {push, read, showNotification} = await startWorkerWithFailedRead('push_lang', {
    push_lang: {push_message_nopreview: 'New message in the saved language'},
    push_settings: {nopreview: true}
  });
  const message = {loc_key: 'MESSAGE_TEXT', description: 'private text', user_id: 300};
  await push({...message, custom: {msg_id: '1'}});
  expect(showNotification).toHaveBeenCalledExactlyOnceWith('Telegram', expect.objectContaining({body: 'You have a new message'}));
  await push({...message, custom: {msg_id: '2'}});
  expect(read).toHaveBeenCalledTimes(3);
  expect(showNotification).toHaveBeenNthCalledWith(2, 'Telegram', expect.objectContaining({body: 'New message in the saved language'}));
});

test('shows a plaintext push with safe defaults when the push_settings read fails', async() => {
  const {push, read, showNotification} = await startWorkerWithFailedRead('push_settings', {
    push_settings: {nopreview: true}
  });
  const message = {loc_key: 'MESSAGE_TEXT', description: 'private text', user_id: 300};

  await push({...message, custom: {msg_id: '1'}});
  expect(showNotification).toHaveBeenCalledExactlyOnceWith('Telegram', expect.objectContaining({
    body: 'You have a new message', tag: 'unknown_peer'
  }));

  await push({...message, custom: {msg_id: '2'}});
  expect(read).toHaveBeenCalledTimes(3);
  expect(showNotification).toHaveBeenCalledTimes(2);
  expect(showNotification).toHaveBeenNthCalledWith(2, 'Telegram', expect.objectContaining({
    body: 'You have a new message', tag: 'unknown_peer'
  }));
});

test('suppresses plaintext pushes while mute state is unreadable and honors the saved mute after recovery', async() => {
  const {push, read, showNotification} = await startWorkerWithFailedRead('push_mute_until', {
    push_mute_until: Date.now() + 86400e3,
    push_settings: {nopreview: false}
  }, true);
  const message = {loc_key: 'MESSAGE_TEXT', description: 'private text', user_id: 300};

  await push({...message, custom: {msg_id: '1'}});
  expect(read).toHaveBeenCalledTimes(2);
  expect(showNotification).not.toHaveBeenCalled();

  await push({...message, custom: {msg_id: '2'}});
  expect(read).toHaveBeenCalledTimes(3);
  expect(showNotification).not.toHaveBeenCalled();
});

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
  mocks.getWindowClients.mockReset();
  mocks.read.mockReset();
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.clearAllMocks();
});
