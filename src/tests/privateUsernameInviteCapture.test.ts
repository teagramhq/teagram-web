import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {createFragmentLink, encodeFragmentLink} from '@/lib/fragmentLink';

const HANDOFF_FRAGMENT = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
const HANDOFF_SECRET = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

let initialUrl: string;
let captureListeners: Array<{type: string, listener: EventListenerOrEventListenerObject}>;

beforeEach(() => {
  vi.resetModules();
  initialUrl = window.location.href;
  captureListeners = [];
  delete (window as any).__teagramCapturedPrivateUsernameInvite;
  delete (window as any).__teagramCapturePrivateUsernameInviteFragment;
  delete (window.history as any).__teagramPrivateUsernameInviteHistoryCaptureInstalled;
  delete (window as any).__teagramPrivateUsernameInvitePending;
  Object.defineProperty(window.history, 'pushState', {
    value: History.prototype.pushState.bind(window.history),
    configurable: true,
    writable: true
  });
  Object.defineProperty(window.history, 'replaceState', {
    value: History.prototype.replaceState.bind(window.history),
    configurable: true,
    writable: true
  });

  const addEventListener = window.addEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    if(type === 'hashchange' || type === 'popstate') captureListeners.push({type, listener});
    addEventListener(type, listener as EventListener, options);
  }) as typeof window.addEventListener);
});

afterEach(() => {
  captureListeners.forEach(({type, listener}) => window.removeEventListener(type, listener));
  vi.restoreAllMocks();
  Object.defineProperty(window.history, 'pushState', {
    value: History.prototype.pushState.bind(window.history),
    configurable: true,
    writable: true
  });
  Object.defineProperty(window.history, 'replaceState', {
    value: History.prototype.replaceState.bind(window.history),
    configurable: true,
    writable: true
  });
  delete (window.history as any).__teagramPrivateUsernameInviteHistoryCaptureInstalled;
  delete (window as any).__teagramPrivateUsernameInvitePending;
  window.name = '';
  window.history.replaceState(window.history.state, '', initialUrl);
  vi.resetModules();
});

test('keeps a captured invite in module memory without exposing it on window', async() => {
  window.history.replaceState(window.history.state, '', '/?keep=1');
  window.history.replaceState(window.history.state, '', `/?keep=1${HANDOFF_FRAGMENT}`);

  const capture = await import('@/helpers/capturePrivateUsernameInvite');

  expect(capture.getCapturedPrivateUsernameInvite()).toBe(HANDOFF_FRAGMENT);
  expect(Object.getOwnPropertyNames(window).some((key) => (window as any)[key] === HANDOFF_FRAGMENT)).toBe(false);
  expect((window as any).__teagramCapturePrivateUsernameInviteFragment).toBeUndefined();
});

test('keeps the confirmed server profile bound to the tab across account switches', async() => {
  window.history.replaceState(window.history.state, '', '/?account=2');
  const capture = await import('@/helpers/privateUsernameInviteAccountHandoff');
  const profile = {
    host: 'chat.example',
    id: `custom-${'a'.repeat(64)}`,
    pin: {
      host: 'chat.example',
      endpoint: 'wss://chat.example/apiws',
      dc_id: 1,
      key_fingerprint: 'a'.repeat(64)
    }
  };

  capture.storePrivateUsernameInviteAccountProfileContext(profile);

  expect(capture.readPrivateUsernameInviteAccountProfileContext()).toEqual(profile);
  window.history.replaceState(window.history.state, '', '/?account=3');
  expect(capture.readPrivateUsernameInviteAccountProfileContext()).toEqual(profile);
  window.history.replaceState(window.history.state, '', '/');
  expect(capture.readPrivateUsernameInviteAccountProfileContext()).toEqual(profile);
});

test('captures a v1 invite before starting the app bootstrap', async() => {
  const fragment = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
  window.history.replaceState(window.history.state, '', `/?keep=1${fragment}`);
  const startBootstrap = vi.fn(() => Promise.resolve());
  let bootstrapSawClearedFragment = false;
  vi.doMock('@/bootstrap', () => {
    bootstrapSawClearedFragment = window.location.hash === '';
    return {startBootstrap};
  });

  const captureBootstrap = await import('@/captureBootstrap');
  expect(bootstrapSawClearedFragment).toBe(true);
  await captureBootstrap.bootstrapReady;
  expect(startBootstrap).toHaveBeenCalledOnce();
  const capture = await import('@/helpers/capturePrivateUsernameInvite');
  expect(window.location.search).toBe('?keep=1');
  expect(window.location.hash).toBe('');
  expect(capture.getCapturedPrivateUsernameInvite()).toBe(fragment);

  const {takePrivateUsernameV1InviteFragment} = await import('@/pages/privateUsernameInvite');

  expect((window as any).__teagramPrivateUsernameInvitePending).toBe(true);
  expect(takePrivateUsernameV1InviteFragment()).toBe(fragment);
  expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
  expect((window as any).__teagramPrivateUsernameInvitePending).toBeUndefined();

  vi.doUnmock('@/bootstrap');
});

test('captures and clears a v1 invite written by replaceState without a hashchange event', async() => {
  const originalUrl = window.location.href;
  window.history.replaceState(window.history.state, '', '/?keep=1');

  const capture = await import('@/helpers/capturePrivateUsernameInvite');
  const hashChange = vi.fn();
  window.addEventListener('hashchange', hashChange);

  try {
    window.history.replaceState(window.history.state, '', `/?keep=1${HANDOFF_FRAGMENT}`);

    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('?keep=1');
    expect(capture.getCapturedPrivateUsernameInvite()).toBe(HANDOFF_FRAGMENT);
    expect(hashChange).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener('hashchange', hashChange);
    window.history.replaceState(window.history.state, '', originalUrl);
  }
});

test('holds app startup until the new-account invite handoff is captured', async() => {
  window.history.replaceState(window.history.state, '', '/?keep=1');
  window.name = 'teagram-v1-invite:5f0a2c7e-0000-4000-8000-000000000000';

  let receiveFragment: ((fragment: string) => void) | undefined;
  let bootstrapModuleLoaded = false;
  let bootstrapSawClearedFragment = false;
  let finishHandoff: ((received: boolean) => void) | undefined;
  const handoff = new Promise<boolean>((resolve) => {
    finishHandoff = resolve;
  });
  vi.doMock('@helpers/privateUsernameInviteHandoff', () => ({
    capturePrivateUsernameInviteAccountHandoff: (receive: (fragment: string) => void) => {
      receiveFragment = receive;
      return handoff;
    }
  }));
  const startBootstrap = vi.fn(() => Promise.resolve());
  vi.doMock('@/bootstrap', () => {
    bootstrapModuleLoaded = true;
    bootstrapSawClearedFragment = window.location.hash === '';
    return {startBootstrap};
  });

  const captureBootstrap = await import('@/captureBootstrap');
  expect(bootstrapModuleLoaded).toBe(true);
  expect(bootstrapSawClearedFragment).toBe(true);
  expect(startBootstrap).not.toHaveBeenCalled();

  await vi.waitFor(() => expect(receiveFragment).toBeDefined());
  receiveFragment!(HANDOFF_FRAGMENT);
  finishHandoff!(true);
  await captureBootstrap.bootstrapReady;

  expect(bootstrapModuleLoaded).toBe(true);
  expect(startBootstrap).toHaveBeenCalledOnce();
  expect(window.location.hash).toBe('');
  const capture = await import('@/helpers/capturePrivateUsernameInvite');
  expect(capture.getCapturedPrivateUsernameInvite()).toBe(HANDOFF_FRAGMENT);

  const invite = await import('@/pages/privateUsernameInvite');
  expect(invite.takePrivateUsernameV1InviteFragment()).toBe(HANDOFF_FRAGMENT);
  expect(invite.takePrivateUsernameInviteSecretFromFragment()).toBeUndefined();
  const fragmentLink = await import('@/lib/fragmentLink');
  fragmentLink.resolvePrivateUsernameV1InviteSecret(HANDOFF_FRAGMENT);
  expect(fragmentLink.takePrivateUsernameV1InviteSecretFromFragment()).toBe(HANDOFF_SECRET);
  expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();

  window.name = '';
  vi.doUnmock('@/bootstrap');
  vi.doUnmock('@helpers/privateUsernameInviteHandoff');
});

test('discards the running app copy when a captured hosted invite is cancelled', async() => {
  const runtime = globalThis as typeof globalThis & {__TEAGRAM_ACTIVE_SERVER_ID__?: string};
  const previousServerId = runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
  runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = `custom-${'a'.repeat(64)}`;
  window.history.replaceState(window.history.state, '', '/');

  try {
    const capture = await import('@/helpers/capturePrivateUsernameInvite');
    const pageInvite = await import('@/pages/privateUsernameInvite');
    const fragment = encodeFragmentLink(createFragmentLink({
      type: 5,
      host: 'chat.example',
      secret: new Uint8Array(32)
    }));
    window.history.replaceState(window.history.state, '', `/${fragment}`);

    expect(capture.getCapturedPrivateUsernameInvite()).toBe(fragment);
    expect(pageInvite.takePrivateUsernameV1InviteFragment()).toBe(fragment);
    pageInvite.restorePrivateUsernameV1InviteFragment(fragment);
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();

    (window as any).__TEAGRAM_CLEAR_CAPTURED_PRIVATE_USERNAME_INVITE__?.(fragment);
    (window as any).__TEAGRAM_CLEAR_PRIVATE_USERNAME_INVITE__?.(fragment);

    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(pageInvite.takePrivateUsernameV1InviteFragment()).toBeUndefined();
  } finally {
    if(previousServerId === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
    else runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = previousServerId;
  }
});

test('waits for the custom profile to be ready before requesting a cross-server invite', async() => {
  window.history.replaceState(window.history.state, '', '/?__tg_cross_server_profile=1');
  window.name = 'teagram-v1-invite:5f0a2c7e-0000-4000-8000-000000000000';
  const captureHandoff = vi.fn(async() => false);
  vi.doMock('@helpers/privateUsernameInviteHandoff', () => ({
    capturePrivateUsernameInviteAccountHandoff: captureHandoff
  }));

  const capture = await import('@/helpers/privateUsernameInviteAccountHandoff');

  expect(captureHandoff).not.toHaveBeenCalled();
  expect(window.name).toMatch(/^teagram-v1-invite:/);
  await capture.startPrivateUsernameInviteHandoff();
  expect(captureHandoff).toHaveBeenCalledOnce();

  vi.doUnmock('@helpers/privateUsernameInviteHandoff');
});

test('logs a failure to load the invite handoff when startup begins', async() => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  window.history.replaceState(window.history.state, '', '/?__tg_cross_server_profile=1');
  window.name = 'teagram-v1-invite:5f0a2c7e-0000-4000-8000-000000000000';
  const handoffError = new Error('handoff module unavailable');
  vi.doMock('@helpers/privateUsernameInviteHandoff', () => { throw handoffError; });

  try {
    const capture = await import('@/helpers/privateUsernameInviteAccountHandoff');

    await expect(capture.startPrivateUsernameInviteHandoff()).resolves.toBe(false);
    expect(consoleError).toHaveBeenCalledOnce();
    expect(consoleError.mock.calls[0][0]).toBe('could not start private username invite handoff');
    expect(consoleError.mock.calls[0][1]).toHaveProperty('cause', handoffError);
  } finally {
    vi.doUnmock('@helpers/privateUsernameInviteHandoff');
  }
});

test('logs a failure to reject a pending invite handoff', async() => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  window.history.replaceState(window.history.state, '', '/?__tg_cross_server_profile=1');
  window.name = 'teagram-v1-invite:5f0a2c7e-0000-4000-8000-000000000000';
  const handoffError = new Error('handoff rejection failed');
  vi.doMock('@helpers/privateUsernameInviteHandoff', () => ({
    rejectPrivateUsernameInviteAccountHandoff: () => { throw handoffError; }
  }));

  try {
    const capture = await import('@/helpers/privateUsernameInviteAccountHandoff');

    await expect(capture.rejectPendingPrivateUsernameInviteHandoff('server-identity-mismatch')).resolves.toBe(false);
    expect(consoleError).toHaveBeenCalledWith('could not reject pending private username invite handoff', handoffError);
  } finally {
    vi.doUnmock('@helpers/privateUsernameInviteHandoff');
  }
});

test('does not load account handoff code during ordinary startup', async() => {
  window.history.replaceState(window.history.state, '', '/');
  window.name = '';
  vi.doMock('@/helpers/privateUsernameInviteAccountHandoff', () => {
    throw new Error('account handoff chunk should stay unloaded');
  });

  try {
    const capture = await import('@/helpers/capturePrivateUsernameInvite');
    await expect(capture.privateInviteHandoff).resolves.toBe(false);
  } finally {
    vi.doUnmock('@/helpers/privateUsernameInviteAccountHandoff');
  }
});

test('flags a stored invite retry for signed-in startup', async() => {
  const secret = 'c'.repeat(64);
  window.history.replaceState(window.history.state, '', '/?keep=1');
  window.sessionStorage.setItem('teagram-invite-secret', secret);

  await import('@/helpers/capturePrivateUsernameInvite');
  expect((window as any).__teagramPrivateUsernameInvitePending).toBe(true);

  const {takePrivateUsernameInviteSecretFromFragment} = await import('@/pages/privateUsernameInvite');
  expect(takePrivateUsernameInviteSecretFromFragment()).toBe(secret);
  expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();
  expect((window as any).__teagramPrivateUsernameInvitePending).toBeUndefined();
});

test('tells that an invite without a host, captured before the app loaded, was not opened on another server', async() => {
  window.history.replaceState(window.history.state, '', `/${HANDOFF_FRAGMENT}`);
  const capture = await import('@/helpers/capturePrivateUsernameInvite');
  const {setActiveServerContext} = await import('@config/activeServer');
  const {setServerSelectionAction} = await import('@config/serverSelection');
  const {getRefusedServerLink} = await import('@helpers/refusedServerLink');
  setActiveServerContext(`custom-${'a'.repeat(64)}`, 'chat.example', {mode: 'telegram'});
  setServerSelectionAction({host: 'chat.example', change: () => true});

  try {
    await import('@/pages/privateUsernameInvite');

    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(getRefusedServerLink('chat.example', true)).toBe('Teagram.Server.LinkRefused');
  } finally {
    setServerSelectionAction(undefined);
    Object.keys(window).filter((key) => key.startsWith('__TEAGRAM_ACTIVE_'))
    .forEach((key) => delete (window as any)[key]);
  }
});
