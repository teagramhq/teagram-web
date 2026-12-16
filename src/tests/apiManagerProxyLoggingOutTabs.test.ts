import {afterEach, expect, test, vi} from 'vitest';
import appNavigationController from '@components/appNavigationController';
import toggleStorages from '@helpers/toggleStorages';
import {CURRENT_ACCOUNT_QUERY_PARAM} from '@lib/accounts/constants';
import telegramMeWebManager from '@lib/telegramMeWebManager';

const mocks = vi.hoisted(() => ({
  currentAccount: 4,
  pause: (_duration: number) => Promise.resolve()
}));

// * this tab shows account 4; another tab of the server signs out account 2, and account 4 moves down to slot 2
vi.mock('@lib/accounts/getCurrentAccount', () => ({getCurrentAccount: () => mocks.currentAccount, setCurrentAccount: vi.fn()}));
vi.mock('@helpers/toggleStorages', () => ({default: vi.fn().mockResolvedValue(undefined)}));
vi.mock('@lib/telegramMeWebManager', () => ({default: {setAuthorized: vi.fn().mockResolvedValue(undefined)}}));
vi.mock('@lib/webPushApiManager', () => ({default: {unsubscribe: vi.fn().mockResolvedValue(undefined)}}));
vi.mock('@helpers/schedulers/pause', () => ({default: (duration: number) => mocks.pause(duration)}));
vi.mock('@environment/webpSupport', () => ({default: true}));
vi.mock('@helpers/setWorkerProxy', () => ({makeWorkerURL: (url: string) => new URL(url, location.href)}));
vi.mock('@components/animationIntersector', () => ({default: {}}));
vi.stubGlobal('IntersectionObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
});
vi.stubGlobal('Worker', class Worker extends EventTarget {
  postMessage() {}
  terminate() {}
});
vi.stubGlobal('fetch', () => new Promise(() => {}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.mocked(telegramMeWebManager.setAuthorized).mockReset().mockResolvedValue(undefined);
  window.history.replaceState(window.history.state, '', '/');
  mocks.currentAccount = 4;
  mocks.pause = () => Promise.resolve();
});

async function resetLogoutState() {
  const proxy = (await import('@lib/apiManagerProxy')).default as any;
  await proxy.failedLoggingOutPromise;
  proxy.loggingOutStateKey = {};
  proxy.failedLoggingOutEventKeys = new Set();
  proxy.failedLoggingOutPending = [];
  proxy.failedLoggingOutPromise = undefined;
  vi.mocked(toggleStorages).mockClear();
  vi.mocked(toggleStorages).mockResolvedValue(undefined);
  return proxy;
}

async function loadLogoutHandlers() {
  const [accountEvents, apiManagerProxy] = await Promise.all([
    import('@lib/apiManagerProxyAccountEvents'),
    import('@lib/apiManagerProxy')
  ]);
  return {
    handleLoggingOut: accountEvents.handleLoggingOut,
    foldLoggingOutEvents: apiManagerProxy.foldLoggingOutEvents
  };
}

function rejectAccountTransitionLoad(proxy: any) {
  const error = new Error('account transition chunk failed');
  const log = {error: vi.fn()};
  proxy.log = log;
  vi.spyOn(proxy, 'loadAccountTransitionHandlers').mockRejectedValue(error);
  return {error, log};
}

test('a private tab whose account moved reloads into its new slot when another tab signs out', async() => {
  const {handleLoggingOut, foldLoggingOutEvents} = await loadLogoutHandlers();
  window.history.replaceState(window.history.state, '', '/?keep=1');
  window.location.hash = '#open-chat';
  expect(location.hash).toBe('#open-chat');
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});

  handleLoggingOut({}, {accountNumber: 2, moves: {4: 2}}, 4, {
    log: {error: vi.fn()},
    setAuthorized: async() => {},
    terminate: () => undefined,
    unregister: async() => undefined,
    closeWorker: vi.fn(),
    foldLoggingOutEvents
  });

  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect((reload.mock.calls[0][0] as URL).searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBe('2');
  expect((reload.mock.calls[0][0] as URL).hash).toBe('#open-chat');
});

test('a moved account does not carry a private username invite hash into the new slot', async() => {
  const {handleLoggingOut, foldLoggingOutEvents} = await loadLogoutHandlers();
  const invite = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
  window.history.replaceState(window.history.state, '', '/?keep=1');
  window.location.hash = invite;
  expect(location.hash).toBe(invite);
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});

  handleLoggingOut({}, {accountNumber: 2, moves: {4: 2}}, 4, {
    log: {error: vi.fn()},
    setAuthorized: async() => {},
    terminate: () => undefined,
    unregister: async() => undefined,
    closeWorker: vi.fn(),
    foldLoggingOutEvents
  });

  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect((reload.mock.calls[0][0] as URL).searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBe('2');
  expect((reload.mock.calls[0][0] as URL).hash).toBe('');
});

test('a migrate-to sign-out clears a private username invite hash', async() => {
  const {handleLoggingOut, foldLoggingOutEvents} = await loadLogoutHandlers();
  const invite = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
  window.history.replaceState(window.history.state, '', '/?keep=1');
  window.location.hash = invite;
  expect(location.hash).toBe(invite);
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});

  handleLoggingOut({}, {accountNumber: 2, migrateTo: 1}, 2, {
    log: {error: vi.fn()},
    setAuthorized: async() => {},
    terminate: () => undefined,
    unregister: async() => undefined,
    closeWorker: vi.fn(),
    foldLoggingOutEvents
  });

  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect((reload.mock.calls[0][0] as URL).searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBeNull();
  expect((reload.mock.calls[0][0] as URL).hash).toBe('');
});

test('a same-slot migration clears the signed-out account hash', async() => {
  const {handleLoggingOut, foldLoggingOutEvents} = await loadLogoutHandlers();
  window.history.replaceState(window.history.state, '', `/?${CURRENT_ACCOUNT_QUERY_PARAM}=2&keep=1`);
  window.location.hash = '#open-chat';
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});

  handleLoggingOut({}, {accountNumber: 2, migrateTo: 2}, 2, {
    log: {error: vi.fn()},
    setAuthorized: async() => {},
    terminate: () => undefined,
    unregister: async() => undefined,
    closeWorker: vi.fn(),
    foldLoggingOutEvents
  });

  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  const destination = reload.mock.calls[0][0] as URL;
  expect(destination.searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBe('2');
  expect(destination.searchParams.get('keep')).toBe('1');
  expect(destination.hash).toBe('');
});

test('a later slot move keeps a same-slot hash clear in the normal reload path', async() => {
  mocks.currentAccount = 2;
  await resetLogoutState();
  const {handleLoggingOut, foldLoggingOutEvents} = await loadLogoutHandlers();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  window.history.replaceState(window.history.state, '', `/?${CURRENT_ACCOUNT_QUERY_PARAM}=2&keep=1`);
  window.location.hash = '#open-chat';
  let finishStorageToggle!: () => void;
  vi.mocked(toggleStorages).mockImplementation(() => new Promise((resolve) => {
    finishStorageToggle = resolve;
  }));
  const events = [
    {eventId: 'same-slot-duplicate', accountNumber: 2 as const, migrateTo: 2 as const},
    {eventId: 'move-after-duplicate', accountNumber: 1 as const, moves: {2: 1 as const}}
  ];
  const stateKey = {};
  const actions = {
    log: {error: vi.fn()},
    setAuthorized: async(): Promise<void> => {},
    terminate: (): void => {},
    unregister: async(): Promise<void> => {},
    closeWorker: vi.fn(),
    foldLoggingOutEvents
  };

  for(const event of events) handleLoggingOut(stateKey, event, 2, actions);
  await vi.waitFor(() => expect(toggleStorages).toHaveBeenCalledOnce());
  finishStorageToggle();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());

  const destination = reload.mock.calls[0][0] as URL;
  expect(destination.searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBeNull();
  expect(destination.hash).toBe('');
});

test('a duplicate that returns to the original slot keeps its chat hash cleared in the normal reload path', async() => {
  mocks.currentAccount = 2;
  await resetLogoutState();
  const {handleLoggingOut, foldLoggingOutEvents} = await loadLogoutHandlers();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  window.history.replaceState(window.history.state, '', `/?${CURRENT_ACCOUNT_QUERY_PARAM}=2&keep=1`);
  window.location.hash = '#open-chat';
  let finishStorageToggle!: () => void;
  vi.mocked(toggleStorages).mockImplementation(() => new Promise((resolve) => {
    finishStorageToggle = resolve;
  }));
  const actions = {
    log: {error: vi.fn()},
    setAuthorized: async(): Promise<void> => {},
    terminate: (): void => {},
    unregister: async(): Promise<void> => {},
    closeWorker: vi.fn(),
    foldLoggingOutEvents
  };
  const stateKey = {};

  handleLoggingOut(stateKey, {eventId: 'duplicate-moves-away', accountNumber: 2, migrateTo: 3}, 2, actions);
  handleLoggingOut(stateKey, {eventId: 'logout-moves-back', accountNumber: 1, moves: {3: 2}}, 2, actions);
  await vi.waitFor(() => expect(toggleStorages).toHaveBeenCalledOnce());
  finishStorageToggle();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());

  const destination = reload.mock.calls[0][0] as URL;
  expect(destination.searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBe('2');
  expect(destination.searchParams.get('keep')).toBe('1');
  expect(destination.hash).toBe('');
});

test('a later slot move keeps a same-slot hash clear in failed-load recovery', async() => {
  mocks.currentAccount = 2;
  const proxy = await resetLogoutState();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  rejectAccountTransitionLoad(proxy);
  window.history.replaceState(window.history.state, '', `/?${CURRENT_ACCOUNT_QUERY_PARAM}=2&keep=1`);
  window.location.hash = '#open-chat';
  const firstEvent = {eventId: 'recovery-same-slot-duplicate', accountNumber: 2 as const, migrateTo: 2 as const};
  const secondEvent = {eventId: 'recovery-move-after-duplicate', accountNumber: 1 as const, moves: {2: 1 as const}};

  proxy.onLoggingOut(firstEvent);
  proxy.onLoggingOut(secondEvent);
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());

  const destination = reload.mock.calls[0][0] as URL;
  expect(reload).toHaveBeenCalledOnce();
  expect(destination.searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBeNull();
  expect(destination.hash).toBe('');
});

test('logs a failed sign-out cleanup action', async() => {
  mocks.currentAccount = 4;
  const proxy = await resetLogoutState();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  vi.spyOn(proxy, 'invokeVoid').mockResolvedValue(undefined);
  const log = {error: vi.fn()};
  (proxy as any).log = log;
  const error = new Error('storage cleanup failed');
  vi.mocked(toggleStorages).mockRejectedValue(error);

  proxy.onLoggingOut({accountNumber: 2, moves: {4: 2}});

  await vi.waitFor(() => expect(log.error).toHaveBeenCalledWith('sign-out cleanup failed', error));
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
});

test('logs a failed account transition chunk load and still cleans up and follows slot moves', async() => {
  mocks.currentAccount = 4;
  const proxy = await resetLogoutState();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  const closeWorker = vi.fn();
  const unregister = vi.fn().mockResolvedValue(undefined);
  const invokeVoid = vi.spyOn(proxy, 'invokeVoid').mockResolvedValue(undefined);
  const log = {error: vi.fn()};
  const importError = new Error('account transition chunk failed');
  (proxy as any).log = log;
  (proxy as any).closeMTProtoWorker = closeWorker;
  (proxy as any).serviceWorkerRegistration = {unregister};
  vi.spyOn(proxy as any, 'loadAccountTransitionHandlers').mockRejectedValue(importError);
  window.history.replaceState(window.history.state, '', '/?keep=1');
  window.location.hash = '#open-chat';

  proxy.onLoggingOut({eventId: 'chunk-failed', accountNumber: 2, moves: {4: 2}});

  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect(log.error).toHaveBeenCalledWith('failed to load account transition handlers', importError);
  expect(toggleStorages).toHaveBeenCalledWith(false, true);
  expect(invokeVoid).toHaveBeenCalledWith('terminate', undefined);
  expect(unregister).toHaveBeenCalledOnce();
  expect(closeWorker).toHaveBeenCalledOnce();
  expect((reload.mock.calls[0][0] as URL).searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBe('2');
  expect((reload.mock.calls[0][0] as URL).hash).toBe('#open-chat');
});

test('a same-slot sign-out clears the hash when account transition loading fails', async() => {
  mocks.currentAccount = 2;
  const proxy = await resetLogoutState();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  vi.spyOn(proxy, 'loadAccountTransitionHandlers').mockRejectedValue(new Error('account transition chunk failed'));
  window.history.replaceState(window.history.state, '', `/?${CURRENT_ACCOUNT_QUERY_PARAM}=2&keep=1`);
  window.location.hash = '#open-chat';

  proxy.onLoggingOut({eventId: 'same-slot-chunk-failed', accountNumber: 2, migrateTo: 2});

  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  const destination = reload.mock.calls[0][0] as URL;
  expect(destination.searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBe('2');
  expect(destination.searchParams.get('keep')).toBe('1');
  expect(destination.hash).toBe('');
});

test('a duplicate that returns to the original slot keeps its chat hash cleared after transition-load recovery', async() => {
  mocks.currentAccount = 2;
  const proxy = await resetLogoutState();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  rejectAccountTransitionLoad(proxy);
  window.history.replaceState(window.history.state, '', `/?${CURRENT_ACCOUNT_QUERY_PARAM}=2&keep=1`);
  window.location.hash = '#open-chat';
  let finishStorageToggle!: () => void;
  vi.mocked(toggleStorages).mockImplementation(() => new Promise((resolve) => {
    finishStorageToggle = resolve;
  }));

  proxy.onLoggingOut({eventId: 'recovery-duplicate-moves-away', accountNumber: 2, migrateTo: 3});
  proxy.onLoggingOut({eventId: 'recovery-logout-moves-back', accountNumber: 1, moves: {3: 2}});
  await vi.waitFor(() => expect(toggleStorages).toHaveBeenCalledOnce());
  finishStorageToggle();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());

  const destination = reload.mock.calls[0][0] as URL;
  expect(destination.searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBe('2');
  expect(destination.searchParams.get('keep')).toBe('1');
  expect(destination.hash).toBe('');
});

test('a repeated failed sign-out event reloads only once', async() => {
  mocks.currentAccount = 2;
  const proxy = await resetLogoutState();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  const loadHandlers = vi.spyOn(proxy, 'loadAccountTransitionHandlers').mockRejectedValue(new Error('account transition chunk failed'));
  const payload = {eventId: 'repeated-chunk-failed-sign-out', accountNumber: 2, migrateTo: 2};

  proxy.onLoggingOut(payload);
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  await new Promise((resolve) => setTimeout(resolve, 20));

  proxy.onLoggingOut(payload);
  await vi.waitFor(() => expect(loadHandlers).toHaveBeenCalledTimes(2));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(reload).toHaveBeenCalledOnce();
});

test('a sign-out-all clears the account after a failed account transition load', async() => {
  mocks.currentAccount = 2;
  const proxy = await resetLogoutState();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  rejectAccountTransitionLoad(proxy);
  window.history.replaceState(window.history.state, '', `/?${CURRENT_ACCOUNT_QUERY_PARAM}=2&keep=1`);

  proxy.onLoggingOut({eventId: 'failed-sign-out-all', accountNumber: undefined});

  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect((reload.mock.calls[0][0] as URL).searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBeNull();
});

test('a failed account transition load follows a migrate-to slot', async() => {
  mocks.currentAccount = 2;
  const proxy = await resetLogoutState();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  rejectAccountTransitionLoad(proxy);
  window.history.replaceState(window.history.state, '', `/?${CURRENT_ACCOUNT_QUERY_PARAM}=2&keep=1`);

  proxy.onLoggingOut({eventId: 'failed-migrate-to-slot', accountNumber: 2, migrateTo: 3});

  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect((reload.mock.calls[0][0] as URL).searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBe('3');
});

test('failed-load recovery folds queued sign-outs like account event handling', async() => {
  mocks.currentAccount = 4;
  window.history.replaceState(window.history.state, '', `/?${CURRENT_ACCOUNT_QUERY_PARAM}=4&keep=1`);
  window.location.hash = '#open-chat';
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  const firstEvent = {eventId: 'fold-a', accountNumber: 2 as const, moves: {4: 2 as const}};
  const secondEvent = {eventId: 'fold-b', accountNumber: 1 as const, moves: {2: 1 as const, 3: 2 as const}};
  const {handleLoggingOut, foldLoggingOutEvents} = await loadLogoutHandlers();
  const actions = {
    log: {error: vi.fn()},
    setAuthorized: async() => {},
    terminate: (): void => {},
    unregister: async() => {},
    closeWorker: vi.fn(),
    foldLoggingOutEvents
  };
  const normalStateKey = {};

  let finishNormalCleanup!: () => void;
  vi.mocked(toggleStorages).mockImplementation(() => new Promise((resolve) => {
    finishNormalCleanup = resolve;
  }));
  handleLoggingOut(normalStateKey, firstEvent, 4, actions);
  handleLoggingOut(normalStateKey, secondEvent, 4, actions);
  await vi.waitFor(() => expect(toggleStorages).toHaveBeenCalledOnce());
  finishNormalCleanup();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  const normalURL = reload.mock.calls[0][0] as URL;
  expect(normalURL.searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBeNull();

  await new Promise((resolve) => setTimeout(resolve, 20));
  reload.mockClear();
  const proxy = await resetLogoutState();
  rejectAccountTransitionLoad(proxy);
  let finishRecoveryCleanup!: () => void;
  vi.mocked(toggleStorages).mockImplementation(() => new Promise((resolve) => {
    finishRecoveryCleanup = resolve;
  }));

  proxy.onLoggingOut(firstEvent);
  proxy.onLoggingOut(secondEvent);

  await vi.waitFor(() => expect(toggleStorages).toHaveBeenCalledOnce());
  expect(reload).not.toHaveBeenCalled();
  finishRecoveryCleanup();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  const recoveredURL = reload.mock.calls[0][0] as URL;
  expect(recoveredURL.searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBeNull();
  expect(recoveredURL.href).toBe(normalURL.href);
});

test('an in-flight duplicate on a failed account transition keeps the moved slot', async() => {
  mocks.currentAccount = 4;
  const proxy = await resetLogoutState();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  const {log} = rejectAccountTransitionLoad(proxy);
  const payload = {eventId: 'in-flight-failed-sign-out', accountNumber: 2, moves: {4: 2}};
  let finishStorageToggle!: () => void;
  vi.mocked(toggleStorages).mockImplementation(() => new Promise((resolve) => {
    finishStorageToggle = resolve;
  }));

  proxy.onLoggingOut(payload);
  proxy.onLoggingOut(payload);

  await vi.waitFor(() => expect(toggleStorages).toHaveBeenCalledOnce());
  expect(reload).not.toHaveBeenCalled();
  finishStorageToggle();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect(log.error).toHaveBeenCalledWith('failed to load account transition handlers', expect.any(Error));
  expect((reload.mock.calls[0][0] as URL).searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBe('2');
});

test('the same sign-out arriving from the worker and from the channel reloads the tab once', async() => {
  mocks.currentAccount = 4;
  const proxy = await resetLogoutState();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  vi.spyOn(proxy, 'invokeVoid').mockResolvedValue(undefined);
  const payload = {eventId: 'same-sign-out', accountNumber: 2, moves: {4: 2}};

  proxy.onLoggingOut(payload);
  proxy.onLoggingOut(payload);

  await vi.waitFor(() => expect(toggleStorages).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(reload).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(reload).toHaveBeenCalledOnce();
});

test('two distinct sign-outs queued before reload apply both slot moves', async() => {
  mocks.currentAccount = 3;
  const proxy = await resetLogoutState();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  vi.spyOn(proxy, 'invokeVoid').mockResolvedValue(undefined);

  let finishStorageToggle!: () => void;
  vi.mocked(toggleStorages).mockImplementation(() => new Promise((resolve) => {
    finishStorageToggle = resolve;
  }));

  proxy.onLoggingOut({eventId: 'sign-out-2', accountNumber: 2, moves: {3: 2, 4: 3}});
  proxy.onLoggingOut({eventId: 'sign-out-1', accountNumber: 1, moves: {2: 1, 3: 2}});

  await vi.waitFor(() => expect(toggleStorages).toHaveBeenCalledOnce());
  expect(reload).not.toHaveBeenCalled();
  finishStorageToggle();

  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect((reload.mock.calls[0][0] as URL).searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBeNull();
});

test('logs a failed account transition recovery reload', async() => {
  mocks.currentAccount = 4;
  const proxy = await resetLogoutState();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  const {log} = rejectAccountTransitionLoad(proxy);
  const recoveryError = new Error('worker close failed during recovery');
  const closeWorker = vi.spyOn(proxy, 'closeMTProtoWorker').mockImplementation(() => {
    throw recoveryError;
  });

  proxy.onLoggingOut({eventId: 'failed-recovery-reload', accountNumber: 2, moves: {4: 2}});
  const recovery = (proxy as any).failedLoggingOutPromise as Promise<void>;

  await vi.waitFor(() => expect(log.error).toHaveBeenCalledWith('sign-out recovery reload failed', recoveryError));
  expect(reload).toHaveBeenCalledOnce();
  expect((reload.mock.calls[0][0] as URL).href).toBe(new URL('/', location.href).href);
  await recovery;
  closeWorker.mockRestore();
});

test('a failed account transition waits up to three seconds for authorization cleanup before reloading', async() => {
  vi.useFakeTimers();
  mocks.currentAccount = 4;
  mocks.pause = (duration) => new Promise<void>((resolve) => {
    setTimeout(resolve, duration);
  });
  const proxy = await resetLogoutState();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  const {log} = rejectAccountTransitionLoad(proxy);
  vi.mocked(telegramMeWebManager.setAuthorized).mockImplementation(() => new Promise(() => {}));

  proxy.onLoggingOut({eventId: 'wait-for-authorization-cleanup', accountNumber: 2, moves: {4: 2}});
  await Promise.resolve();
  await Promise.resolve();

  const recovery = (proxy as any).failedLoggingOutPromise as Promise<void>;
  expect(recovery).toBeDefined();
  await vi.advanceTimersByTimeAsync(2999);
  expect(reload).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(1);
  await recovery;
  expect(log.error.mock.calls).toEqual([
    ['failed to load account transition handlers', expect.any(Error)]
  ]);
  expect(reload).toHaveBeenCalledOnce();
  expect((reload.mock.calls[0][0] as URL).searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBe('2');
});

test('a later slot move keeps the hash cleared after a duplicate migrates in the normal reload path', async() => {
  mocks.currentAccount = 3;
  const {handleLoggingOut, foldLoggingOutEvents} = await loadLogoutHandlers();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  window.history.replaceState(window.history.state, '', `/?${CURRENT_ACCOUNT_QUERY_PARAM}=3&keep=1`);
  window.location.hash = '#open-chat';
  let finishStorageToggle!: () => void;
  vi.mocked(toggleStorages).mockImplementation(() => new Promise((resolve) => {
    finishStorageToggle = resolve;
  }));
  const stateKey = {};
  const actions = {
    log: {error: vi.fn()},
    setAuthorized: async(): Promise<void> => {},
    terminate: (): void => {},
    unregister: async(): Promise<void> => {},
    closeWorker: vi.fn(),
    foldLoggingOutEvents
  };

  handleLoggingOut(stateKey, {eventId: 'duplicate-migrate-3-to-2', accountNumber: 3, migrateTo: 2}, 3, actions);
  handleLoggingOut(stateKey, {eventId: 'logout-1-moves-2-to-1', accountNumber: 1, moves: {2: 1}}, 3, actions);
  await vi.waitFor(() => expect(toggleStorages).toHaveBeenCalledOnce());
  finishStorageToggle();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());

  const destination = reload.mock.calls[0][0] as URL;
  expect(destination.searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBeNull();
  expect(destination.hash).toBe('');
});

test('a later slot move keeps the hash cleared after a duplicate migrates in failed-load recovery', async() => {
  mocks.currentAccount = 3;
  const proxy = await resetLogoutState();
  const reload = vi.spyOn(appNavigationController, 'reload').mockImplementation(() => {});
  rejectAccountTransitionLoad(proxy);
  window.history.replaceState(window.history.state, '', `/?${CURRENT_ACCOUNT_QUERY_PARAM}=3&keep=1`);
  window.location.hash = '#open-chat';
  let finishStorageToggle!: () => void;
  vi.mocked(toggleStorages).mockImplementation(() => new Promise((resolve) => {
    finishStorageToggle = resolve;
  }));

  proxy.onLoggingOut({eventId: 'recovery-duplicate-migrate-3-to-2', accountNumber: 3, migrateTo: 2});
  proxy.onLoggingOut({eventId: 'recovery-logout-1-moves-2-to-1', accountNumber: 1, moves: {2: 1}});
  await vi.waitFor(() => expect(toggleStorages).toHaveBeenCalledOnce());
  finishStorageToggle();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());

  const destination = reload.mock.calls[0][0] as URL;
  expect(destination.searchParams.get(CURRENT_ACCOUNT_QUERY_PARAM)).toBeNull();
  expect(destination.hash).toBe('');
});
