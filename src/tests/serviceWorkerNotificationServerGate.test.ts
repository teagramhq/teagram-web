import {afterEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({invokeVoid: vi.fn()}));

vi.mock('@lib/serviceWorker/index.service', () => ({
  log: Object.assign(vi.fn(), {error: vi.fn(), warn: vi.fn()}),
  serviceMessagePort: {invokeVoid: mocks.invokeVoid}
}));
vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {isUsingPasscode: async() => false}}));
vi.mock('@lib/passcode/keyStore', () => ({default: {get: async(): Promise<undefined> => undefined}}));
vi.mock('@lib/files/idb', () => ({
  default: class {
    get() {
      return Promise.reject();
    }

    save() {}
  }
}));

import {onPing} from '@lib/serviceWorker/push';

describe('service worker notification server gate', () => {
  afterEach(() => {
    delete (self as any).clients;
    vi.clearAllMocks();
  });

  it('does not route a notification click to a window from another server', async() => {
    const client = {
      id: 'window-b',
      frameType: 'top-level',
      url: 'https://web.teagram.io/?account=2&server=server-b',
      focus: vi.fn()
    };
    (self as any).clients = {
      matchAll: async() => [client],
      openWindow: vi.fn()
    };
    await onPing({localNotifications: true, accounts: {1: 100, 2: 200}} as any);

    let handled: Promise<unknown>;
    self.dispatchEvent(Object.assign(new Event('notificationclick'), {
      notification: {
        close: vi.fn(),
        data: {user_id: 200, custom: {msg_id: '1'}}
      },
      action: '',
      waitUntil: (promise: Promise<unknown>) => handled = promise
    }));
    await handled!;

    expect(client.focus).not.toHaveBeenCalled();
    expect(mocks.invokeVoid).not.toHaveBeenCalledWith('pushClick', expect.anything(), client);
  });
});
