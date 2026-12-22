/*
 * A click on a notification goes to a tab of the notification's account, and finding out which tab
 * that is waits for the tabs to say their accounts. A tab of another account pinging meanwhile must
 * not take the click as a pending one, nor leave the right tab with nothing.
 */
import {beforeEach, describe, expect, test, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  isUsingPasscode: false,
  invokeVoid: vi.fn(),
  invoke: vi.fn(async(..._args: any[]): Promise<any> => true),
  getClientAccount: vi.fn(),
  clientUserIds: new Map<string, number>(),
  setClientAccount: vi.fn((clientId: string, _accountNumber: number, userId?: number) => {
    if(userId === undefined) mocks.clientUserIds.delete(clientId);
    else mocks.clientUserIds.set(clientId, userId);
  }),
  getClientUserId: vi.fn((clientId: string) => mocks.clientUserIds.get(clientId)),
  warn: vi.fn(),
  saved: new Map<string, unknown>(),
  saveCalls: new Map<string, number>(),
  failSaveKey: undefined as string | undefined
}));

vi.mock('@lib/serviceWorker/index.service', () => ({
  log: Object.assign(() => {}, {error: () => {}, warn: mocks.warn}),
  serviceMessagePort: {invoke: mocks.invoke, invokeVoid: mocks.invokeVoid}
}));
vi.mock('@lib/serviceWorker/clientAccounts', () => ({
  default: mocks.getClientAccount,
  setClientAccount: mocks.setClientAccount,
  getClientUserId: mocks.getClientUserId
}));
vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {isUsingPasscode: async() => mocks.isUsingPasscode}}));
vi.mock('@lib/passcode/keyStore', () => ({default: {get: async(): Promise<undefined> => undefined}}));
vi.mock('@lib/files/idb', () => ({
  default: class {
    get() {
      return Promise.resolve(undefined);
    }

    save(key: string, value: unknown) {
      mocks.saved.set(key, value);
      mocks.saveCalls.set(key, (mocks.saveCalls.get(key) || 0) + 1);
      if(mocks.failSaveKey === key) {
        mocks.failSaveKey = undefined;
        const rejected = Promise.reject(new Error('storage write failed'));
        void rejected.catch(() => {});
        return rejected;
      }

      return Promise.resolve();
    }
  }
}));

import {onPing, resetPushAccounts} from '@lib/serviceWorker/push';
import {connectedServerIds} from '@lib/serviceWorker/connectedServers';
import {setPortClient} from '@lib/serviceWorker/pingClients';
import {getActiveServerId} from '@config/serverContext';

beforeEach(() => {
  mocks.isUsingPasscode = false;
  mocks.invoke.mockReset().mockResolvedValue(true);
  mocks.invokeVoid.mockReset();
  mocks.getClientAccount.mockReset();
  mocks.clientUserIds.clear();
  mocks.setClientAccount.mockClear();
  mocks.getClientUserId.mockClear();
  mocks.warn.mockReset();
  mocks.saved.clear();
  mocks.saveCalls.clear();
  mocks.failSaveKey = undefined;
});

// * a tab takes part in routing once its handshake has proved it belongs to this worker's server
const handshake = (tab: {id: string}) => connectedServerIds.set(tab.id, getActiveServerId());
const reportClientAccount = (tab: {id: string}, accountNumber: number, userId: number) =>
  mocks.setClientAccount(tab.id, accountNumber, userId);

const ping = (
  source?: any,
  settings: any = {},
  accounts: Record<number, number> = {1: 100, 2: 200},
  keysIdsBase64: string[] = [],
  keysIdsWithAccounts: [string, number][] = []
) => onPing({
  localNotifications: true,
  accounts,
  settings,
  keysIdsBase64,
  keysIdsWithAccounts
} as any, source);

const expectPushClick = (payload: Record<string, unknown>, target: any) => {
  const calls = mocks.invoke.mock.calls.filter(([method]) => method === 'pushClick');
  expect(calls[calls.length - 1]).toEqual([
    'pushClick', expect.objectContaining(payload), false, target, undefined, 10_000
  ]);
};

const expectNoPushClick = (target: any) => {
  expect(mocks.invoke.mock.calls.some(([method, , , port]) => method === 'pushClick' && port === target)).toBe(false);
};

describe('a notification click', () => {
  test.each(['click', 'ping'])('refuses conflicting user and key slots detected on %s even if a later ping omits the key', async(phase) => {
    const tab = {id: 'slot-one', focus: vi.fn()};
    handshake(tab);
    reportClientAccount(tab, 1, 100);
    mocks.getClientAccount.mockResolvedValue(1);
    const openWindow = vi.fn();
    (window as any).clients = {matchAll: async() => [tab], openWindow};
    const accounts = {1: 100, 3: 300};
    if(phase === 'click') await ping(undefined, {}, accounts, [], [['third-key', 3]]);
    else await ping(undefined, {}, {});
    let handled!: Promise<unknown>;
    window.dispatchEvent(Object.assign(new Event('notificationclick'), {
      notification: {close: vi.fn(), data: {user_id: 100, keyIdBase64: 'third-key', custom: {msg_id: 'conflict'}}},
      action: '',
      waitUntil: (promise: Promise<unknown>) => handled = promise
    }));
    await handled;
    if(phase === 'ping') await ping(tab, {}, accounts, [], [['third-key', 3]]);
    await ping(tab, {}, accounts);
    expectPushClick({switchFailed: true}, tab);
    expect(tab.focus).toHaveBeenCalledTimes(phase === 'click' ? 1 : 0);
    expect(openWindow).toHaveBeenCalledTimes(phase === 'click' ? 0 : 1);
    expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining('conflict'), 1, 3);
  });

  test('opens the default app when a generic notification without a recipient is tapped', async() => {
    const openWindow = vi.fn();
    (window as any).clients = {matchAll: async(): Promise<any[]> => [], openWindow};
    await ping(undefined, {baseUrl: 'https://web.teagram.io/?account=2'});

    let handled!: Promise<unknown>;
    window.dispatchEvent(Object.assign(new Event('notificationclick'), {
      notification: {close: vi.fn(), data: {custom: {msg_id: 'generic'}}},
      action: '',
      waitUntil: (promise: Promise<unknown>) => handled = promise
    }));
    await handled;

    expect(openWindow).toHaveBeenCalledOnce();
    expect(new URL(openWindow.mock.calls[0][0]).href).toBe('https://web.teagram.io/');
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  test('waits for the tabs\' accounts without handing the click to a tab that pings meanwhile', async() => {
    const tabOfAccount1 = {id: 'tab-1', focus: vi.fn()};
    const tabOfAccount2 = {id: 'tab-2', focus: vi.fn()};
    handshake(tabOfAccount1);
    handshake(tabOfAccount2);
    reportClientAccount(tabOfAccount1, 1, 100);
    reportClientAccount(tabOfAccount2, 2, 200);
    (window as any).clients = {
      matchAll: async() => [tabOfAccount1, tabOfAccount2],
      openWindow: vi.fn()
    };
    await ping();

    let tellAccounts: () => void;
    const accountsTold = new Promise<void>((resolve) => tellAccounts = resolve);
    mocks.getClientAccount.mockImplementation(async(client: any) => {
      await accountsTold;
      return client === tabOfAccount1 ? 1 : 2;
    });

    const data = {user_id: 200, custom: {msg_id: '1'}};
    let handled: Promise<any>;
    window.dispatchEvent(Object.assign(new Event('notificationclick'), {
      notification: {close: () => {}, data},
      action: '',
      waitUntil: (promise: Promise<any>) => handled = promise
    }));
    await vi.waitFor(() => expect(mocks.getClientAccount).toHaveBeenCalled());

    // * account 1's tab pings while the accounts are asked
    await ping(tabOfAccount1);
    expectNoPushClick(tabOfAccount1);

    tellAccounts();
    await handled;
    expect(tabOfAccount2.focus).toHaveBeenCalled();
    expectPushClick({user_id: 200, accountNumber: 2}, tabOfAccount2);

    // * delivered: nothing is left pending for the next tab to ping
    await ping(tabOfAccount1);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  test('a concurrent ping does not redeliver a click while direct delivery awaits acknowledgement', async() => {
    const tab = {id: 'tab-2', focus: vi.fn()};
    handshake(tab);
    reportClientAccount(tab, 2, 200);
    mocks.getClientAccount.mockResolvedValue(2);
    (window as any).clients = {matchAll: async() => [tab], openWindow: vi.fn()};
    await ping();
    mocks.invoke.mockClear();

    let acknowledge: (accepted: boolean) => void;
    const acknowledgement = new Promise<boolean>((resolve) => acknowledge = resolve);
    mocks.invoke.mockImplementation(async() => acknowledgement);

    let handled: Promise<any>;
    window.dispatchEvent(Object.assign(new Event('notificationclick'), {
      notification: {close: () => {}, data: {user_id: 200, custom: {msg_id: 'concurrent-ack'}}},
      action: '',
      waitUntil: (promise: Promise<any>) => handled = promise
    }));
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledTimes(1));

    const concurrentPing = ping(tab, {nopreview: true});
    await new Promise((resolve) => setTimeout(resolve, 0));
    acknowledge!(true);
    await Promise.all([handled!, concurrentPing]);

    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  test('treats a legacy undefined response as completion on direct and pending delivery', async() => {
    const tab = {id: 'legacy-tab', focus: vi.fn()};
    handshake(tab);
    reportClientAccount(tab, 2, 200);
    mocks.getClientAccount.mockResolvedValue(2);
    (window as any).clients = {matchAll: async() => [tab], openWindow: vi.fn()};
    await ping();
    mocks.invoke.mockResolvedValue(undefined);

    const click = (msgId: string) => {
      let handled: Promise<any>;
      window.dispatchEvent(Object.assign(new Event('notificationclick'), {
        notification: {close: () => {}, data: {user_id: 200, custom: {msg_id: msgId}}},
        action: '',
        waitUntil: (promise: Promise<any>) => handled = promise
      }));
      return handled!;
    };

    await click('legacy-direct');
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    await ping(tab);
    expect(mocks.invoke, 'direct legacy delivery was replayed').toHaveBeenCalledTimes(1);

    mocks.invoke.mockClear();
    (window as any).clients = {matchAll: async(): Promise<any[]> => [], openWindow: vi.fn()};
    await click('legacy-pending');
    await ping(tab);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    await ping(tab);
    expect(mocks.invoke, 'pending legacy delivery was replayed').toHaveBeenCalledTimes(1);
  });

  test('keeps a deactivated tab click pending until a later ping acknowledges it', async() => {
    const tab: {id: string, focus: ReturnType<typeof vi.fn>, deactivatedReason?: string} = {
      id: 'deactivated-tab',
      focus: vi.fn(),
      deactivatedReason: 'account-switch'
    };
    handshake(tab);
    reportClientAccount(tab, 2, 200);
    mocks.getClientAccount.mockResolvedValue(2);
    (window as any).clients = {matchAll: async() => [tab], openWindow: vi.fn()};
    await ping();
    mocks.invoke.mockImplementation(async(method: string, _data: any, _encrypt: boolean, target: any) => {
      if(method === 'pushClick' && target === tab && target.deactivatedReason) {
        return false;
      }

      return true;
    });

    let handled: Promise<any>;
    window.dispatchEvent(Object.assign(new Event('notificationclick'), {
      notification: {close: () => {}, data: {user_id: 200, custom: {msg_id: 'deactivated'}}},
      action: '',
      waitUntil: (promise: Promise<any>) => handled = promise
    }));
    await handled!;
    const pushClickCount = () => mocks.invoke.mock.calls.filter(([method]) => method === 'pushClick').length;
    expect(pushClickCount()).toBe(1);

    await ping(tab);
    expect(pushClickCount()).toBe(2);

    delete tab.deactivatedReason;
    await ping(tab);
    expect(pushClickCount()).toBe(3);
    await ping(tab);
    expect(pushClickCount()).toBe(3);
  });

  test('retries a click after a frozen recipient times out and refreshes the delivery deadline', async() => {
    vi.useFakeTimers();
    try {
      const frozenTab = {id: 'frozen-tab', focus: vi.fn()};
      const healthyTab = {id: 'healthy-tab', focus: vi.fn()};
      handshake(frozenTab);
      handshake(healthyTab);
      reportClientAccount(frozenTab, 2, 200);
      reportClientAccount(healthyTab, 2, 200);
      mocks.getClientAccount.mockResolvedValue(2);
      (window as any).clients = {matchAll: async() => [frozenTab], openWindow: vi.fn()};
      await ping();
      let lateAcknowledge!: (accepted: boolean) => void;
      const deadlines: number[] = [];
      mocks.invoke.mockImplementationOnce((_method: string, data: any) => {
        deadlines.push(data.deliveryExpiresAt);
        return new Promise<boolean>((resolve) => lateAcknowledge = resolve);
      }).mockImplementationOnce((_method: string, data: any) => {
        deadlines.push(data.deliveryExpiresAt);
        return Promise.resolve(true);
      });

      let handled: Promise<any>;
      window.dispatchEvent(Object.assign(new Event('notificationclick'), {
        notification: {close: () => {}, data: {user_id: 200, custom: {msg_id: 'frozen'}}},
        action: '',
        waitUntil: (promise: Promise<any>) => handled = promise
      }));
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.invoke).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(10_000);
      await handled!;
      expect(mocks.warn).toHaveBeenCalledWith(
        'notification click delivery failed',
        frozenTab.id,
        expect.any(Error)
      );

      await ping(healthyTab);
      expect(mocks.invoke).toHaveBeenCalledTimes(2);
      expect(deadlines[1]).toBeGreaterThan(deadlines[0]);

      lateAcknowledge(true);
      await Promise.resolve();
      await ping(healthyTab);
      expect(mocks.invoke).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test('delivered at once, it supersedes an earlier click still pending', async() => {
    mocks.getClientAccount.mockImplementation(async() => 2);
    const tabOfAccount2 = {id: 'tab-2', focus: vi.fn()};
    handshake(tabOfAccount2);
    reportClientAccount(tabOfAccount2, 2, 200);
    (window as any).clients = {matchAll: async(): Promise<any[]> => [], openWindow: vi.fn()};
    await ping();
    mocks.invoke.mockClear();
    const click = (data: any) => {
      let handled: Promise<any>;
      window.dispatchEvent(Object.assign(new Event('notificationclick'), {
        notification: {close: () => {}, data},
        action: '',
        waitUntil: (promise: Promise<any>) => handled = promise
      }));
      return handled;
    };

    // * no tab of the account yet: the first click waits for one, in a window opened for it
    (window as any).clients = {matchAll: async(): Promise<any[]> => [], openWindow: vi.fn()};
    await click({user_id: 200, custom: {msg_id: '1'}});
    // * the account's tab is there by the second click, which goes to it at once
    (window as any).clients = {matchAll: async() => [tabOfAccount2], openWindow: vi.fn()};
    await click({user_id: 200, custom: {msg_id: '2'}});
    expectPushClick({custom: {msg_id: '2'}}, tabOfAccount2);

    await ping(tabOfAccount2);
    expect(mocks.invoke, 'the earlier click came again').toHaveBeenCalledTimes(1);
  });

  test('a tab of the account that has not handshaked is not focused', async() => {
    mocks.getClientAccount.mockImplementation(async() => 2);
    const unhandshakedTab = {id: 'tab-unknown', focus: vi.fn()};
    connectedServerIds.delete(unhandshakedTab.id);
    (window as any).clients = {matchAll: async() => [unhandshakedTab], openWindow: vi.fn()};
    await ping();
    mocks.invoke.mockClear();
    mocks.warn.mockClear();

    const data = {user_id: 200, custom: {msg_id: '1'}};
    let handled: Promise<any>;
    window.dispatchEvent(Object.assign(new Event('notificationclick'), {
      notification: {close: () => {}, data},
      action: '',
      waitUntil: (promise: Promise<any>) => handled = promise
    }));
    await handled!;

    expect(unhandshakedTab.focus).not.toHaveBeenCalled();
    expectNoPushClick(unhandshakedTab);
    expect(mocks.warn).toHaveBeenCalledWith(
      'notification click refused for unverified window',
      unhandshakedTab.id,
      undefined,
      getActiveServerId()
    );
  });

  test('an older click delivered late leaves a newer one pending for the window opened for it', async() => {
    (window as any).clients = {matchAll: async(): Promise<any[]> => [], openWindow: vi.fn()};
    await ping();
    mocks.invoke.mockClear();

    // * the first click's tab is slow to say its account; the second click finds no tab and opens one
    const slowTab = {id: 'slow-tab', focus: vi.fn()};
    handshake(slowTab);
    reportClientAccount(slowTab, 2, 200);
    let tellAccount: () => void;
    const accountTold = new Promise<void>((resolve) => tellAccount = resolve);
    mocks.getClientAccount.mockImplementation(async() => {
      await accountTold;
      return 2;
    });
    const lists = [[slowTab], []];
    (window as any).clients = {matchAll: async() => lists.shift(), openWindow: vi.fn()};
    const click = (data: any) => {
      let handled: Promise<any>;
      window.dispatchEvent(Object.assign(new Event('notificationclick'), {
        notification: {close: () => {}, data},
        action: '',
        waitUntil: (promise: Promise<any>) => handled = promise
      }));
      return handled;
    };

    const older = click({user_id: 200, custom: {msg_id: '1'}});
    await vi.waitFor(() => expect(mocks.getClientAccount).toHaveBeenCalled());
    await click({user_id: 200, custom: {msg_id: '2'}});
    tellAccount();
    await older;
    // * the older click goes to the tab it was for, and only that one; the newer click waits for its window
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expectPushClick({custom: {msg_id: '1'}}, slowTab);

    const newWindow = {id: 'new-window', focus: vi.fn()};
    handshake(newWindow);
    reportClientAccount(newWindow, 2, 200);
    await ping(newWindow);
    expectPushClick({custom: {msg_id: '2'}}, newWindow);
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
  });

  test('a click kept for another account is not taken by a tab of a different one', async() => {
    const tabOfAccount1 = {id: 'tab-1', focus: vi.fn()};
    const tabOfAccount2 = {id: 'tab-2', focus: vi.fn()};
    handshake(tabOfAccount1);
    handshake(tabOfAccount2);
    reportClientAccount(tabOfAccount1, 1, 100);
    reportClientAccount(tabOfAccount2, 2, 200);
    mocks.getClientAccount.mockImplementation(async(client: any) => client === tabOfAccount1 ? 1 : 2);

    // * no tab of account 2 yet: the click waits for one, in a window opened for it
    (window as any).clients = {matchAll: async() => [tabOfAccount1], openWindow: vi.fn()};
    await ping();
    mocks.invoke.mockClear();
    let handled: Promise<any>;
    window.dispatchEvent(Object.assign(new Event('notificationclick'), {
      notification: {close: () => {}, data: {user_id: 200, custom: {msg_id: '1'}}},
      action: '',
      waitUntil: (promise: Promise<any>) => handled = promise
    }));
    await handled!;

    // * account 1's tab pings first: the click is not its, and it stays for account 2's tab
    await ping(tabOfAccount1);
    expectNoPushClick(tabOfAccount1);

    await ping(tabOfAccount2);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expectPushClick({custom: {msg_id: '1'}}, tabOfAccount2);
  });

  test('a ping over the port of a tab takes the click for the account of that tab', async() => {
    const tabOfAccount2 = {id: 'tab-2', focus: vi.fn()};
    handshake(tabOfAccount2);
    reportClientAccount(tabOfAccount2, 2, 200);
    // * the worker sent its port to tab 2: pings over it come from that tab, not from a client
    const port = {} as MessagePort;
    setPortClient(port, tabOfAccount2 as any);
    // * only a client can tell its account: a port asked for one gives none
    mocks.getClientAccount.mockImplementation(async(client: any) => client === tabOfAccount2 ? 2 : undefined);

    await ping();
    mocks.invoke.mockClear();
    (window as any).clients = {matchAll: async(): Promise<any[]> => [], openWindow: vi.fn()};
    let handled: Promise<any>;
    window.dispatchEvent(Object.assign(new Event('notificationclick'), {
      notification: {close: () => {}, data: {user_id: 200, custom: {msg_id: '1'}}},
      action: '',
      waitUntil: (promise: Promise<any>) => handled = promise
    }));
    await handled!;
    expect(mocks.invoke).not.toHaveBeenCalled();

    await ping(port);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expectPushClick({user_id: 200, accountNumber: 2}, port);
  });

  test('a click kept for an account is not given to a tab that has not proved it belongs to this server', async() => {
    mocks.getClientAccount.mockImplementation(async() => 2);
    const unhandshakedTab = {id: 'tab-unknown', focus: vi.fn()};
    const otherServerTab = {id: 'tab-other-server', focus: vi.fn()};
    const handshakedTab = {id: 'tab-2', focus: vi.fn()};
    connectedServerIds.set(otherServerTab.id, 'other-server');
    handshake(handshakedTab);
    reportClientAccount(handshakedTab, 2, 200);

    // * no tab of account 2 yet: the click waits for one
    (window as any).clients = {matchAll: async(): Promise<any[]> => [], openWindow: vi.fn()};
    await ping();
    mocks.invoke.mockClear();
    let handled: Promise<any>;
    window.dispatchEvent(Object.assign(new Event('notificationclick'), {
      notification: {close: () => {}, data: {user_id: 200, custom: {msg_id: '1'}}},
      action: '',
      waitUntil: (promise: Promise<any>) => handled = promise
    }));
    await handled!;

    // * a tab of account 2 that has not handshaked, or that belongs to another server, takes nothing
    mocks.warn.mockClear();
    await ping(unhandshakedTab);
    expect(mocks.warn).toHaveBeenCalledWith(
      'notification click refused for unverified window',
      unhandshakedTab.id,
      undefined,
      getActiveServerId()
    );
    mocks.warn.mockClear();
    await ping(otherServerTab);
    expect(mocks.warn).toHaveBeenCalledWith(
      'notification click refused for unverified window',
      otherServerTab.id,
      'other-server',
      getActiveServerId()
    );
    expect(mocks.invoke, 'a tab outside this server took the click').not.toHaveBeenCalled();

    await ping(handshakedTab);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expectPushClick({custom: {msg_id: '1'}}, handshakedTab);
  });

  test('forgets passcode-protected account routing when the last window closes', async() => {
    const openWindow = vi.fn();
    (window as any).clients = {matchAll: async(): Promise<any[]> => [], openWindow};
    const click = (msgId: string) => {
      let handled: Promise<any>;
      window.dispatchEvent(Object.assign(new Event('notificationclick'), {
        notification: {close: () => {}, data: {user_id: 200, custom: {msg_id: msgId}}},
        action: '',
        waitUntil: (promise: Promise<any>) => handled = promise
      }));
      return handled!;
    };

    mocks.isUsingPasscode = true;
    await ping(undefined, {baseUrl: 'https://web.teagram.io/'}, {1: 100, 2: 200});
    expect(mocks.saved.get('push_accounts') ?? {}).toEqual({});
    await click('before-reset');
    expect(openWindow).toHaveBeenCalledOnce();
    expect(new URL(openWindow.mock.calls[0][0]).searchParams.get('account')).toBe('2');

    resetPushAccounts();
    await click('after-reset');
    expect(openWindow).toHaveBeenCalledTimes(2);
    expect(new URL(openWindow.mock.calls[1][0]).searchParams.has('account')).toBe(false);
  });

  test('opens account 1 without a stale account query and delivers its pending click', async() => {
    mocks.getClientAccount.mockImplementation(async() => 1);
    const openWindow = vi.fn();
    (window as any).clients = {matchAll: async(): Promise<any[]> => [], openWindow};
    await ping(undefined, {baseUrl: 'https://web.teagram.io/?account=2'});
    mocks.invoke.mockClear();

    let handled: Promise<any>;
    window.dispatchEvent(Object.assign(new Event('notificationclick'), {
      notification: {close: () => {}, data: {user_id: 100, custom: {msg_id: 'account-1'}}},
      action: '',
      waitUntil: (promise: Promise<any>) => handled = promise
    }));
    await handled!;

    expect(openWindow).toHaveBeenCalledOnce();
    expect(new URL(openWindow.mock.calls[0][0]).searchParams.has('account')).toBe(false);

    const openedTab = {id: 'opened-account-1'};
    handshake(openedTab);
    reportClientAccount(openedTab, 1, 100);
    await ping(openedTab);
    expectPushClick({user_id: 100, accountNumber: 1}, openedTab);
  });

  test('keeps a legacy plaintext click for slot 3 when slot 1 pings first', async() => {
    const tabOfAccount1 = {id: 'tab-1', focus: vi.fn()};
    const tabOfAccount3 = {id: 'tab-3', focus: vi.fn()};
    handshake(tabOfAccount1);
    handshake(tabOfAccount3);
    reportClientAccount(tabOfAccount1, 1, 100);
    reportClientAccount(tabOfAccount3, 3, 300);
    mocks.getClientAccount.mockImplementation(async(client: any) => client === tabOfAccount1 ? 1 : 3);
    const openWindow = vi.fn();
    (window as any).clients = {matchAll: async(): Promise<any[]> => [], openWindow};
    mocks.invoke.mockClear();

    // * the worker's saved map is stale and does not yet know the user's slot 3
    await ping();
    let handled: Promise<any>;
    window.dispatchEvent(Object.assign(new Event('notificationclick'), {
      notification: {close: () => {}, data: {user_id: 300, custom: {msg_id: 'slot-three'}}},
      action: '',
      waitUntil: (promise: Promise<any>) => handled = promise
    }));
    await handled!;

    // * the next ping has the current sparse slots, but slot 1 must not claim slot 3's click
    await ping(tabOfAccount1, {}, {1: 100, 3: 300});
    expectNoPushClick(tabOfAccount1);

    await ping(tabOfAccount3, {}, {1: 100, 3: 300});
    expectPushClick({user_id: 300, accountNumber: 3}, tabOfAccount3);
  });

  test('routes a newly opened tab to slot 3 when its saved account map predates that slot', async() => {
    const openedTab: any = {
      id: 'opened-for-slot-3',
      url: 'https://web.teagram.io/',
      accountNumber: 1,
      focus: vi.fn(),
      navigate: vi.fn(async(target: URL | string) => {
        const url = new URL(target);
        openedTab.url = url.href;
        openedTab.accountNumber = +(url.searchParams.get('account') || 1);
        return openedTab;
      })
    };
    handshake(openedTab);
    reportClientAccount(openedTab, 1, 100);
    mocks.getClientAccount.mockImplementation(async(client: any) => client.accountNumber);
    const openWindow = vi.fn(async(url: URL) => {
      openedTab.url = url.href;
      openedTab.accountNumber = +(url.searchParams.get('account') || 1);
      return openedTab;
    });
    (window as any).clients = {matchAll: async(): Promise<any[]> => [], openWindow};
    mocks.invoke.mockClear();
    await ping(undefined, {baseUrl: 'https://web.teagram.io/'}, {1: 100, 2: 200});

    let handled: Promise<any>;
    window.dispatchEvent(Object.assign(new Event('notificationclick'), {
      notification: {close: () => {}, data: {user_id: 300, custom: {msg_id: 'slot-three'}}},
      action: '',
      waitUntil: (promise: Promise<any>) => handled = promise
    }));
    await handled!;

    expect(new URL(openWindow.mock.calls[0][0]).searchParams.has('account')).toBe(false);
    await ping(openedTab, {}, {1: 100, 3: 300});
    expect(openedTab.navigate).toHaveBeenCalledOnce();
    expect(new URL(openedTab.navigate.mock.calls[0][0]).searchParams.get('account')).toBe('3');
    expectNoPushClick(openedTab);

    reportClientAccount(openedTab, 3, 300);
    await ping(openedTab, {}, {1: 100, 3: 300});
    expectPushClick({user_id: 300, accountNumber: 3}, openedTab);
  });

  test('re-resolves a pending plaintext click after its saved slot is reused', async() => {
    const openedTab: any = {
      id: 'opened-for-reused-slot',
      url: 'https://web.teagram.io/',
      accountNumber: 1,
      focus: vi.fn(),
      navigate: vi.fn(async(target: URL | string) => {
        const url = new URL(target);
        openedTab.url = url.href;
        openedTab.accountNumber = +(url.searchParams.get('account') || 1);
        return openedTab;
      })
    };
    handshake(openedTab);
    reportClientAccount(openedTab, 2, 200);
    mocks.getClientAccount.mockImplementation(async(client: any) => client.accountNumber);
    const openWindow = vi.fn(async(url: URL) => {
      openedTab.url = url.href;
      openedTab.accountNumber = +(url.searchParams.get('account') || 1);
      return openedTab;
    });
    (window as any).clients = {matchAll: async(): Promise<any[]> => [], openWindow};
    mocks.invoke.mockClear();
    await ping(undefined, {baseUrl: 'https://web.teagram.io/'}, {1: 100, 2: 200});

    let handled: Promise<any>;
    window.dispatchEvent(Object.assign(new Event('notificationclick'), {
      notification: {close: () => {}, data: {user_id: 200, custom: {msg_id: 'moved-user'}}},
      action: '',
      waitUntil: (promise: Promise<any>) => handled = promise
    }));
    await handled!;
    expect(openedTab.accountNumber).toBe(2);

    await ping(openedTab, {}, {1: 200, 2: 300});
    expect(openedTab.navigate).toHaveBeenCalledOnce();
    expect(new URL(openedTab.navigate.mock.calls[0][0]).searchParams.has('account')).toBe(false);
    expect(openedTab.accountNumber).toBe(1);
    expectNoPushClick(openedTab);

    reportClientAccount(openedTab, 1, 200);
    await ping(openedTab, {}, {1: 200, 2: 300});
    expectPushClick({user_id: 200, accountNumber: 1}, openedTab);
  });

  test('uses the key owner slot when a locked notification cannot be decrypted', async() => {
    mocks.invoke.mockRejectedValueOnce(new Error('notification is locked'));
    const showNotification = vi.fn().mockResolvedValue(undefined);
    (window as any).registration = {showNotification};
    (window as any).clients = {matchAll: async(): Promise<any[]> => []};

    await onPing({
      localNotifications: true,
      accounts: {1: 100, 3: 300},
      keysIdsBase64: ['slot-three-key'],
      keysIdsWithAccounts: [['slot-three-key', 3]]
    } as any);

    let handled: Promise<any>;
    window.dispatchEvent(Object.assign(new Event('push'), {
      data: {json: () => ({p: 'slot-three-key.encrypted'})},
      waitUntil: (promise: Promise<any>) => handled = promise
    }));
    await handled!;

    expect(showNotification).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({data: expect.objectContaining({accountNumber: 3})})
    );

    const tabOfAccount3 = {id: 'tab-3', focus: vi.fn()};
    handshake(tabOfAccount3);
    reportClientAccount(tabOfAccount3, 3, 300);
    mocks.getClientAccount.mockImplementation(async() => 3);
    (window as any).clients = {matchAll: async(): Promise<any[]> => [tabOfAccount3], openWindow: vi.fn()};
    let clicked: Promise<any>;
    window.dispatchEvent(Object.assign(new Event('notificationclick'), {
      notification: {close: () => {}, data: showNotification.mock.calls[0][1].data},
      action: '',
      waitUntil: (promise: Promise<any>) => clicked = promise
    }));
    await clicked!;

    expectPushClick({accountNumber: 3}, tabOfAccount3);
  });

  test('retains the encryption key id on a successfully decrypted notification', async() => {
    const showNotification = vi.fn().mockResolvedValue(undefined);
    (window as any).registration = {showNotification};
    (window as any).clients = {matchAll: async(): Promise<any[]> => []};
    const decrypted = {
      loc_key: 'message',
      loc_args: [] as string[],
      custom: {from_id: '200', msg_id: 'encrypted-message'},
      random_id: 1,
      description: 'message body',
      mute: '0',
      title: 'message title',
      user_id: 200,
      accountNumber: 2
    };
    mocks.invoke.mockResolvedValueOnce(decrypted);

    await ping(undefined, {}, {1: 100, 2: 200}, [], [['key-for-200', 2]]);
    let handled: Promise<any>;
    window.dispatchEvent(Object.assign(new Event('push'), {
      data: {json: () => ({p: 'key-for-200.encrypted'})},
      waitUntil: (promise: Promise<any>) => handled = promise
    }));
    await handled!;

    expect(showNotification).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({data: expect.objectContaining({keyIdBase64: 'key-for-200'})})
    );
  });

  test('uses saved sparse account slots for a legacy key list when decryption is unavailable', async() => {
    mocks.invoke.mockRejectedValueOnce(new Error('notification is locked'));
    const showNotification = vi.fn().mockResolvedValue(undefined);
    (window as any).registration = {showNotification};
    (window as any).clients = {matchAll: async(): Promise<any[]> => []};

    await onPing({
      localNotifications: true,
      accounts: {1: 100, 3: 300},
      keysIdsBase64: ['slot-one-key', 'slot-three-key']
    } as any);

    let handled: Promise<any>;
    window.dispatchEvent(Object.assign(new Event('push'), {
      data: {json: () => ({p: 'slot-three-key.encrypted'})},
      waitUntil: (promise: Promise<any>) => handled = promise
    }));
    await handled!;

    expect(showNotification).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({data: expect.objectContaining({accountNumber: 3})})
    );
  });

  test('keeps a direct click pending when the open slot has been reused by another user', async() => {
    const tabOfSlot2: any = {id: 'tab-slot-2', accountNumber: 2, focus: vi.fn()};
    const tabOfSlot1: any = {id: 'tab-slot-1', accountNumber: 1, focus: vi.fn()};
    handshake(tabOfSlot2);
    handshake(tabOfSlot1);
    reportClientAccount(tabOfSlot2, 2, 300);
    reportClientAccount(tabOfSlot1, 1, 200);
    mocks.getClientAccount.mockImplementation(async(client: any) => client.accountNumber);
    (window as any).clients = {matchAll: async() => [tabOfSlot2], openWindow: vi.fn()};
    await ping(undefined, {}, {1: 100, 2: 200});

    let handled: Promise<any>;
    window.dispatchEvent(Object.assign(new Event('notificationclick'), {
      notification: {close: () => {}, data: {user_id: 200, custom: {msg_id: 'reused-slot'}}},
      action: '',
      waitUntil: (promise: Promise<any>) => handled = promise
    }));
    await handled!;
    expectNoPushClick(tabOfSlot2);
    expect(mocks.invoke).not.toHaveBeenCalled();

    await ping(tabOfSlot2, {}, {1: 200, 2: 300});
    expectNoPushClick(tabOfSlot2);

    await ping(tabOfSlot1, {}, {1: 200, 2: 300});
    expectPushClick({user_id: 200, accountNumber: 1}, tabOfSlot1);
  });

  test('re-resolves an encrypted pending click by its key when the key moves before slot 2 pings', async() => {
    const openedTab: any = {
      id: 'opened-slot-2',
      url: 'https://web.teagram.io/?account=2',
      accountNumber: 2,
      focus: vi.fn(),
      navigate: vi.fn(async(target: URL | string) => {
        const url = new URL(target);
        openedTab.url = url.href;
        openedTab.accountNumber = +(url.searchParams.get('account') || 1);
        return openedTab;
      })
    };
    handshake(openedTab);
    reportClientAccount(openedTab, 2, 200);
    mocks.getClientAccount.mockImplementation(async(client: any) => client.accountNumber);
    const openWindow = vi.fn(async() => openedTab);
    (window as any).clients = {matchAll: async(): Promise<any[]> => [], openWindow};
    await ping(undefined, {}, {1: 100, 2: 200}, [], [['key-for-200', 2]]);

    let handled: Promise<any>;
    window.dispatchEvent(Object.assign(new Event('notificationclick'), {
      notification: {close: () => {}, data: {
        user_id: 200,
        accountNumber: 2,
        p: 'key-for-200.encrypted',
        keyIdBase64: 'key-for-200',
        custom: {msg_id: 'moved-key'}
      }},
      action: '',
      waitUntil: (promise: Promise<any>) => handled = promise
    }));
    await handled!;

    await ping(openedTab, {}, {1: 200, 2: 300}, [], [['key-for-200', 1]]);
    expect(openedTab.navigate).toHaveBeenCalledOnce();
    expect(new URL(openedTab.navigate.mock.calls[0][0]).searchParams.has('account')).toBe(false);
    expectNoPushClick(openedTab);

    reportClientAccount(openedTab, 1, 200);
    await ping(openedTab, {}, {1: 200, 2: 300}, [], [['key-for-200', 1]]);
    expectPushClick({keyIdBase64: 'key-for-200', accountNumber: 1}, openedTab);
  });

  test('logs a failed account navigation, keeps the click, and persists the new maps', async() => {
    const openedTab: any = {
      id: 'opened-for-navigation-retry',
      url: 'https://web.teagram.io/?account=2',
      accountNumber: 2,
      focus: vi.fn(),
      navigate: vi.fn()
        .mockRejectedValueOnce(new Error('navigation failed'))
        .mockImplementation(async(target: URL | string) => {
          const url = new URL(target);
          openedTab.url = url.href;
          openedTab.accountNumber = +(url.searchParams.get('account') || 1);
          return openedTab;
        })
    };
    handshake(openedTab);
    reportClientAccount(openedTab, 2, 200);
    mocks.getClientAccount.mockImplementation(async(client: any) => client.accountNumber);
    const openWindow = vi.fn(async() => openedTab);
    (window as any).clients = {matchAll: async(): Promise<any[]> => [], openWindow};
    await ping(undefined, {}, {1: 100, 2: 200}, [], [['key-for-200', 2]]);

    let handled: Promise<any>;
    window.dispatchEvent(Object.assign(new Event('notificationclick'), {
      notification: {close: () => {}, data: {user_id: 200, custom: {msg_id: 'navigate-retry'}}},
      action: '',
      waitUntil: (promise: Promise<any>) => handled = promise
    }));
    await handled!;

    mocks.warn.mockClear();
    await expect(ping(openedTab, {}, {1: 200, 2: 300}, [], [['key-for-200', 1]])).resolves.toBeUndefined();
    expect(mocks.saved.get('push_accounts')).toEqual({1: 200, 2: 300});
    expect(mocks.saved.get('push_keys_ids_with_accounts')).toEqual([['key-for-200', 1]]);
    expect(mocks.warn).toHaveBeenCalledWith(
      'notification click navigation failed',
      openedTab.id,
      1,
      expect.any(Error)
    );

    reportClientAccount(openedTab, 1, 200);
    await ping(openedTab, {}, {1: 200, 2: 300}, [], [['key-for-200', 1]]);
    expect(openedTab.accountNumber).toBe(1);
    await ping(openedTab, {}, {1: 200, 2: 300}, [], [['key-for-200', 1]]);
    expectPushClick({user_id: 200, accountNumber: 1}, openedTab);
  });

  test('retries an identical account map after its first IndexedDB write fails', async() => {
    const accounts = {1: 100, 2: 200};
    const keysIdsBase64 = ['key-for-200'];
    const keysIdsWithAccounts: [string, number][] = [['key-for-200', 2]];
    mocks.failSaveKey = 'push_keys_ids_with_accounts';

    await ping(undefined, {}, accounts, keysIdsBase64, keysIdsWithAccounts);
    expect(mocks.saveCalls.get('push_keys_ids_with_accounts')).toBe(1);

    await ping(undefined, {}, accounts, keysIdsBase64, keysIdsWithAccounts);
    expect(mocks.saveCalls.get('push_keys_ids_with_accounts')).toBe(2);
    expect(mocks.saved.get('push_keys_ids_with_accounts')).toEqual(keysIdsWithAccounts);
  });
});
