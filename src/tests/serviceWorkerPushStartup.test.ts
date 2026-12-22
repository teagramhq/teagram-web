import {afterEach, expect, test, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  error: vi.fn(),
  getWindowClients: vi.fn(async(): Promise<unknown[]> => [{}]),
  read: vi.fn<(key: string) => Promise<unknown>>(),
  save: vi.fn(async(_key: string, _value: unknown) => {}),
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

    save(key: string, value: unknown) {
      return mocks.save(key, value);
    }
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
  const openWindow = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('self', {
    addEventListener: (type: string, callback: EventListener) => listeners.set(type, callback),
    registration: {showNotification},
    clients: {matchAll: async(): Promise<WindowClient[]> => [], openWindow}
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
  const click = async(data: object, action = '') => {
    let handled!: Promise<unknown>;
    listeners.get('notificationclick')!({
      notification: {close: vi.fn(), data},
      action,
      waitUntil: (promise: Promise<unknown>) => handled = promise
    } as unknown as NotificationEvent);
    await handled;
  };
  return {push, click, read, showNotification, openWindow};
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

test('persists a cleared slot map when its startup preload fails', async() => {
  await startWorkerWithFailedRead('push_keys_ids_with_accounts', {
    push_keys_ids_with_accounts: [['old-key', 2]],
    push_keys_ids_base64: [],
    push_accounts: {}
  });
  const {onPing} = await import('@lib/serviceWorker/push');

  await onPing({
    localNotifications: true,
    accounts: {},
    keysIdsBase64: [],
    keysIdsWithAccounts: []
  } as any);

  expect(mocks.save).toHaveBeenCalledWith('push_keys_ids_with_accounts', []);
});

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

test('opens the default app when push_settings cannot be read for a notification click', async() => {
  const {click, openWindow} = await startWorkerWithFailedRead('push_settings', {
    push_settings: {baseUrl: 'https://web.teagram.io/?account=3'}
  });

  await click({custom: {msg_id: 'settings-unavailable'}});

  expect(openWindow).toHaveBeenCalledOnce();
  expect(new URL(openWindow.mock.calls[0][0]).searchParams.has('account')).toBe(false);
});

test('opens the configured base URL for a generic notification clicked during a routing outage', async() => {
  const {push, click, read, showNotification, openWindow} = await startWorkerWithFailedRead('push_keys_ids_with_accounts', {
    push_keys_ids_with_accounts: [],
    push_keys_ids_base64: ['third-key'],
    push_accounts: {3: 300},
    push_settings: {baseUrl: 'https://custom.teagram.test/base/?account=9'}
  });

  await push({p: 'third-key.encrypted'});
  expect(showNotification).toHaveBeenCalledOnce();
  const genericNotification = showNotification.mock.calls[0][1].data;
  read.mockRejectedValueOnce(new Error('storage unavailable'));

  await click(genericNotification);

  expect(openWindow).toHaveBeenCalledOnce();
  const openedUrl = new URL(openWindow.mock.calls[0][0]);
  expect(openedUrl.origin + openedUrl.pathname).toBe('https://custom.teagram.test/base/');
  expect(openedUrl.searchParams.has('account')).toBe(false);
  expect(mocks.invoke.mock.calls.some(([method]) => method === 'pushClick')).toBe(false);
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
  mocks.read.mockImplementation((key) => {
    if(key === 'push_accounts') return mocks.readAccounts();
    if(key === 'push_settings') return Promise.resolve({baseUrl: 'https://custom.teagram.test/base/?account=9'});
    if(key === 'push_keys_ids_with_accounts') {
      return new Promise<[string, number][]>((resolve) => mocks.resolveSlotMap = resolve);
    }
    return Promise.resolve(undefined);
  });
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

  expect(openWindow).toHaveBeenCalledOnce();
  const fallbackUrl = new URL(openWindow.mock.calls[0][0]);
  expect(fallbackUrl.origin).toBe('https://custom.teagram.test');
  expect(fallbackUrl.searchParams.has('account')).toBe(false);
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

test('does not redeliver an acknowledged recipient conflict on a ping while its popup is open', async() => {
  mocks.read.mockImplementation(async(key) => {
    if(key === 'push_accounts') return {3: 300};
    if(key === 'push_keys_ids_base64') return ['slot-three-key'];
    if(key === 'push_keys_ids_with_accounts') return [['slot-three-key', 2]];
    return undefined;
  });
  const listeners = new Map<string, EventListener>();
  const openWindow = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('self', {
    addEventListener: (type: string, callback: EventListener) => listeners.set(type, callback),
    clients: {matchAll: async(): Promise<WindowClient[]> => [], openWindow}
  });
  vi.stubGlobal('setInterval', vi.fn());

  const {onPing} = await import('@lib/serviceWorker/push');
  let popupOpen = true;
  mocks.invoke.mockImplementation((method) => {
    if(method === 'pushClick') {
      expect(popupOpen).toBe(true);
      return true;
    }
    return undefined;
  });

  let handled!: Promise<unknown>;
  listeners.get('notificationclick')!({
    notification: {close: vi.fn(), data: {user_id: 300, keyIdBase64: 'slot-three-key', custom: {msg_id: 'conflict'}}},
    action: '',
    waitUntil: (promise: Promise<unknown>) => handled = promise
  } as unknown as NotificationEvent);
  await handled;

  expect(openWindow).toHaveBeenCalledOnce();
  expect(new URL(openWindow.mock.calls[0][0]).searchParams.has('account')).toBe(false);
  const {connectedServerIds} = await import('@lib/serviceWorker/connectedServers');
  const {getActiveServerId} = await import('@config/serverContext');
  const tab = {id: 'recipient'};
  connectedServerIds.set(tab.id, getActiveServerId());
  await onPing({localNotifications: true, accounts: {3: 300}} as any, tab as any);
  expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith('pushClick',
    expect.objectContaining({switchFailed: true}), false, tab, undefined, 10_000);

  await onPing({localNotifications: true, accounts: {3: 300}} as any, tab as any);
  expect(mocks.invoke).toHaveBeenCalledOnce();
  expect(popupOpen).toBe(true);
  popupOpen = false;
});

test('retries a failed one-day mute write from the next ping', async() => {
  mocks.read.mockImplementation(async() => undefined);
  let rejectSave!: (error: Error) => void;
  mocks.save.mockImplementationOnce(() => new Promise((_resolve, reject) => rejectSave = reject));
  const listeners = new Map<string, EventListener>();
  vi.stubGlobal('self', {
    addEventListener: (type: string, callback: EventListener) => listeners.set(type, callback)
  });
  const firefoxNavigator = new Proxy(navigator, {
    get: (target, property) => property === 'userAgent' ? 'Mozilla/5.0 Firefox/120.0' : Reflect.get(target, property, target)
  });
  vi.stubGlobal('navigator', firefoxNavigator);
  vi.stubGlobal('setInterval', vi.fn());

  const {onPing} = await import('@lib/serviceWorker/push');
  let handled: Promise<unknown> | undefined;
  listeners.get('notificationclick')!({
    notification: {close: vi.fn(), data: {}},
    action: 'mute1d',
    waitUntil: (promise: Promise<unknown>) => handled = promise
  } as unknown as NotificationEvent);

  expect(handled).toBeDefined();
  let eventFinished = false;
  void handled!.then(() => eventFinished = true);
  await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledWith('push_mute_until', expect.any(Number)));
  await Promise.resolve();
  expect(eventFinished).toBe(false);
  rejectSave(new Error('storage unavailable'));
  await handled;

  const muteWrites = () => mocks.save.mock.calls.filter(([key]) => key === 'push_mute_until');
  const muteUntil = muteWrites()[0][1];

  await onPing({localNotifications: true} as any);

  expect(muteWrites()).toHaveLength(2);
  expect(muteWrites()[1][1]).toBe(muteUntil);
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
