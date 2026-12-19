import {afterEach, expect, test, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  resolveSlotMap: undefined as ((value: [string, number][]) => void) | undefined
}));

vi.mock('@lib/serviceWorker/index.service', () => ({
  log: Object.assign(vi.fn(), {error: vi.fn(), warn: vi.fn()}),
  serviceMessagePort: {invoke: mocks.invoke}
}));
vi.mock('@helpers/context', async(importOriginal) => ({
  ...await importOriginal<typeof import('@helpers/context')>(),
  getWindowClients: async() => [{}]
}));
vi.mock('@lib/files/idb', () => ({
  default: class {
    get(key: string) {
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

test('keeps an encrypted push alive while the account slot map loads after worker startup', async() => {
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
