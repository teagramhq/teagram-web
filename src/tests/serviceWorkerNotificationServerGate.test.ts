import {afterEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({invoke: vi.fn(async(..._args: any[]) => true)}));

vi.mock('@lib/serviceWorker/index.service', () => ({
  log: Object.assign(vi.fn(), {error: vi.fn(), warn: vi.fn()}),
  serviceMessagePort: {invoke: mocks.invoke}
}));
vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {isUsingPasscode: async() => false}}));
vi.mock('@lib/passcode/keyStore', () => ({default: {get: async(): Promise<undefined> => undefined}}));
vi.mock('@lib/files/idb', () => ({
  default: class {
    get() {
      return Promise.resolve(undefined);
    }

    save() {}
  }
}));

import {onPing} from '@lib/serviceWorker/push';
import {connectedServerIds} from '@lib/serviceWorker/connectedServers';
import {deleteClientAccount, setClientAccount} from '@lib/serviceWorker/clientAccounts';
import {getActiveServerId} from '@config/serverContext';

describe('service worker notification server gate', () => {
  afterEach(() => {
    delete (self as any).clients;
    connectedServerIds.clear();
    deleteClientAccount('window-a');
    deleteClientAccount('window-b');
    vi.clearAllMocks();
  });

  it('does not route a notification click to a window from another server', async() => {
    const client = {
      id: 'window-b',
      frameType: 'top-level',
      url: 'https://web.teagram.io/?account=2&server=server-b',
      focus: vi.fn()
    };
    connectedServerIds.set(client.id, 'server-b');
    setClientAccount(client.id, 2, 200);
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
    expect(mocks.invoke).not.toHaveBeenCalledWith(
      'pushClick',
      expect.anything(),
      false,
      client,
      undefined,
      10000
    );
  });

  it('does not route a notification click to a window that handshaked with another server, even on its account', async() => {
    const foreign = {
      id: 'window-b',
      frameType: 'top-level',
      url: 'https://web.teagram.io/?account=2',
      focus: vi.fn()
    };
    const own = {
      id: 'window-a',
      frameType: 'top-level',
      url: 'https://web.teagram.io/?account=2',
      focus: vi.fn()
    };
    connectedServerIds.set(foreign.id, 'server-b');
    connectedServerIds.set(own.id, getActiveServerId());
    setClientAccount(foreign.id, 2, 200);
    setClientAccount(own.id, 2, 200);
    (self as any).clients = {
      matchAll: async() => [foreign, own],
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

    expect(own.focus, 'the own server\'s window of the account was not routed to').toHaveBeenCalled();
    expect(foreign.focus).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalledWith(
      'pushClick',
      expect.anything(),
      false,
      foreign,
      undefined,
      10000
    );
    expect(mocks.invoke).toHaveBeenCalledWith(
      'pushClick',
      expect.objectContaining({user_id: 200}),
      false,
      own,
      undefined,
      10000
    );
    expect(mocks.invoke.mock.calls.filter(([method]) => method === 'pushClick')).toEqual([
      [
        'pushClick',
        expect.objectContaining({user_id: 200}),
        false,
        own,
        undefined,
        10000
      ]
    ]);
  });
});
