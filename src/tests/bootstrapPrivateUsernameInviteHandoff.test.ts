import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {MTProtoTarget} from '@config/mtprotoTarget';
import {getReservedInviteAccountProfileRejection} from '@/lib/reservedInviteAccountProfile';
import {ACTIVE_SERVER_ID_KEY} from '@config/serverSelection';

const handoffMocks = vi.hoisted(() => ({
  capture: vi.fn(),
  reject: vi.fn(),
  fetchConfig: vi.fn(async() => undefined),
  isServerSelectionOrigin: vi.fn(() => false),
  getSavedServerTarget: vi.fn(),
  resolveProfile: vi.fn(),
  pinMatches: vi.fn(),
  importApp: vi.fn()
}));

vi.mock('@config/deploymentConfig', () => ({fetchTeagramDeploymentConfig: handoffMocks.fetchConfig}));
vi.mock('@config/serverHost', async(importOriginal) => ({
  privatePostFragmentType: (await importOriginal<typeof import('@config/serverHost')>()).privatePostFragmentType,
  CROSS_SERVER_PROFILE_CONTEXT_KEY: 'cross-server-profile',
  DEFAULT_SERVER_HOST: 'web.teagram.io',
  PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_CONTEXT_KEY: 'private-invite-account-profile-context',
  PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_KEY: 'private-invite-account-profile',
  hasPrivateUsernameInviteAccountProfileContext: () => !!sessionStorage.getItem('private-invite-account-profile-context'),
  normalizeServerHost: (host: string) => host,
  isOwnServerHost: (host: string) => host === 'web.teagram.io' || host === 'server.teagram.io',
  hasCrossServerProfileContext: () => false
}));
vi.mock('@config/serverSelection', async(importOriginal) => ({
  ...await importOriginal<typeof import('@config/serverSelection')>(),
  getServerConnectSources: () => ['https:', 'wss:'],
  getSavedServerTarget: handoffMocks.getSavedServerTarget,
  isServerSelectionOrigin: handoffMocks.isServerSelectionOrigin,
  pinMatches: handoffMocks.pinMatches,
  resolveServerProfile: handoffMocks.resolveProfile,
  writeServerPin: vi.fn()
}));
vi.mock('@helpers/privateUsernameInviteHandoff', () => ({
  capturePrivateUsernameInviteAccountHandoff: handoffMocks.capture,
  rejectPrivateUsernameInviteAccountHandoff: handoffMocks.reject,
  isPrivateUsernameInviteAccountHandoffPending: () => false,
  preparePrivateUsernameInviteAccountHandoff: vi.fn()
}));
vi.mock('@lib/langPack', () => ({i18n: () => ''}));
vi.mock('@config/modes', async(importOriginal) => ({
  ...await importOriginal<typeof import('@config/modes')>(),
  applyServerKeptFlags: () => {}
}));
vi.mock('@components/putPreloader', () => ({putPreloader: vi.fn()}));
vi.mock('@components/serverEndpointDetails', () => ({createServerEndpointBlock: vi.fn()}));
vi.mock('../index', () => {
  handoffMocks.importApp();
  return {};
});

// the pinned and presented keys, and a way to close them that accepts neither
async function expectIdentityChange() {
  const selector = '[role="dialog"][aria-labelledby^="boot-dialog-title"]';
  const dialog = await vi.waitFor(() => {
    const element = document.querySelector(selector);
    expect(element).not.toBeNull();
    return element;
  });
  expect(dialog.textContent).toContain('Server identity changed');
  expect(dialog.textContent).toContain('aaaa-aaaa');
  expect(dialog.textContent).toContain('bbbb-bbbb');
  expect([...dialog.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Cancel']);
  dialog.querySelector('button').click();
  expect(document.querySelector(selector)).toBeNull();
  expect(document.body.textContent).toContain('This server no longer matches the identity pinned in this browser');
}

// a start made by an earlier test still listens on this window, and would time the next one's links
const hashListeners: EventListener[] = [];
const addEventListener = window.addEventListener.bind(window);
beforeEach(() => {
  vi.spyOn(window, 'addEventListener').mockImplementation((type: string, listener: any, options?: any) => {
    if(type === 'hashchange') hashListeners.push(listener);
    addEventListener(type, listener, options);
  });
});
afterEach(() => {
  hashListeners.splice(0).forEach((listener) => window.removeEventListener('hashchange', listener));
  vi.mocked(window.addEventListener).mockRestore?.();
});

describe('bootstrap private username invite account handoff', () => {
  afterEach(() => {
    vi.resetModules();
    handoffMocks.capture.mockReset();
    handoffMocks.reject.mockReset();
    handoffMocks.fetchConfig.mockReset();
    handoffMocks.fetchConfig.mockResolvedValue(undefined);
    handoffMocks.isServerSelectionOrigin.mockReset();
    handoffMocks.isServerSelectionOrigin.mockReturnValue(false);
    handoffMocks.getSavedServerTarget.mockReset();
    handoffMocks.resolveProfile.mockReset();
    handoffMocks.pinMatches.mockReset();
    handoffMocks.importApp.mockReset();
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
    window.name = '';
    history.replaceState(history.state, '', '/');
    document.head.querySelectorAll('[data-server-policy]').forEach((element) => element.remove());
    delete (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__;
    delete (window as any).__TEAGRAM_ACTIVE_SERVER_ID__;
    delete (window as any).__TEAGRAM_ACTIVE_MTPROTO_TARGET__;
    delete (window as any).__TEAGRAM_ACTIVE_SERVER_PIN__;
  });

  it('starts the handoff for a pinless default profile on its matching fixed-target host', async() => {
    const transferId = '12345678-1234-1234-1234-123456789abc';
    const host = MTProtoTarget.mode === 'private' ? new URL(MTProtoTarget.endpoint).hostname : location.hostname;
    window.name = `teagram-v1-invite:${transferId}`;
    history.replaceState(history.state, '', '/?account=2');
    sessionStorage.setItem('private-invite-account-profile', JSON.stringify({transferId, host, id: 'default'}));
    handoffMocks.capture.mockResolvedValue(true);

    const {startBootstrap} = await import('@/bootstrap');
    await startBootstrap();

    expect(handoffMocks.reject).not.toHaveBeenCalled();
    expect(handoffMocks.capture).toHaveBeenCalledOnce();
    expect(handoffMocks.capture.mock.calls[0][2]).toBe(host);
    expect((window as any).__TEAGRAM_ACTIVE_SERVER_HOST__).toBe(host);
    expect((window as any).__TEAGRAM_ACTIVE_SERVER_ID__).toBe('default');
    expect(handoffMocks.importApp).toHaveBeenCalledOnce();
  });

  it('keeps the confirmed server when switching to account one despite a different saved choice', async() => {
    localStorage.clear();
    sessionStorage.clear();
    const transferId = '12345678-1234-1234-1234-123456789abc';
    const profilePin = {
      host: 'chat.example',
      endpoint: 'wss://chat.example/apiws',
      dc_id: 1,
      key_fingerprint: 'b'.repeat(64)
    };
    const profileId = `custom-${'a'.repeat(64)}`;
    window.name = `teagram-v1-invite:${transferId}`;
    history.replaceState(history.state, '', '/?account=3');
    localStorage.setItem('server-choice', 'other.example');
    sessionStorage.setItem('private-invite-account-profile', JSON.stringify({
      transferId,
      host: 'chat.example',
      id: profileId,
      pin: profilePin
    }));
    const captureBootstrap = await import('@helpers/privateUsernameInviteAccountHandoff');
    expect(captureBootstrap.takePrivateUsernameInviteAccountProfileContext(transferId)).toEqual({
      host: 'chat.example',
      id: profileId,
      pin: profilePin
    });
    sessionStorage.setItem('private-invite-account-profile', JSON.stringify({
      transferId,
      host: 'chat.example',
      id: profileId,
      pin: profilePin
    }));
    const discovered = {
      host: 'chat.example',
      id: profileId,
      target: {mode: 'private', endpoint: profilePin.endpoint},
      pin: profilePin,
      guestSignUpEnabled: false
    };
    handoffMocks.resolveProfile.mockResolvedValue({id: profileId, pinState: 'match', server: discovered, pin: profilePin});
    handoffMocks.pinMatches.mockReturnValue(true);
    handoffMocks.capture.mockImplementation(async() => true);
    handoffMocks.reject.mockImplementation(() => true);
    class OpenWebSocket extends EventTarget {
      static CLOSING = 2;
      readyState = 1;

      constructor() {
        super();
        queueMicrotask(() => this.dispatchEvent(new Event('open')));
      }

      close() {
        this.readyState = 3;
      }
    }
    vi.stubGlobal('WebSocket', OpenWebSocket);

    const {startBootstrap} = await import('@/bootstrap');
    await startBootstrap();

    expect(handoffMocks.resolveProfile).toHaveBeenCalledWith('chat.example');
    expect(handoffMocks.pinMatches).toHaveBeenCalledWith(discovered, profilePin);
    expect(handoffMocks.capture).toHaveBeenCalledOnce();
    expect(handoffMocks.reject).not.toHaveBeenCalled();
    expect(handoffMocks.capture.mock.calls[0][2]).toBe('chat.example');
    expect((window as any).__TEAGRAM_ACTIVE_SERVER_HOST__).toBe('chat.example');
    expect((window as any).__TEAGRAM_ACTIVE_SERVER_ID__).toBe(profileId);
    expect(localStorage.getItem('server-choice')).toBe('other.example');
    expect(sessionStorage.getItem('private-invite-account-profile')).toBeNull();

    handoffMocks.isServerSelectionOrigin.mockReturnValue(true);
    handoffMocks.getSavedServerTarget.mockReturnValue({
      host: 'other.example',
      id: `custom-${'c'.repeat(64)}`,
      target: {mode: 'private', endpoint: 'wss://other.example/apiws'},
      pin: {host: 'other.example', endpoint: 'wss://other.example/apiws', dc_id: 1, key_fingerprint: 'c'.repeat(64)}
    });
    sessionStorage.setItem('teagram.server-ready.v1', 'other.example');
    history.replaceState(history.state, '', '/');
    window.name = '';
    vi.resetModules();
    handoffMocks.resolveProfile.mockClear();

    const {startBootstrap: startAfterSwitch} = await import('@/bootstrap');
    await startAfterSwitch();

    expect(handoffMocks.resolveProfile).toHaveBeenCalledWith('chat.example');
    expect((window as any).__TEAGRAM_ACTIVE_SERVER_HOST__).toBe('chat.example');
    expect(localStorage.getItem('server-choice')).toBe('other.example');
  });

  it('does not load invite handoff code for a cold secondary-account tab without invite state', async() => {
    history.replaceState(history.state, '', '/?account=2');
    let accountHandoffModuleLoaded = false;
    vi.doMock('@helpers/privateUsernameInviteAccountHandoff', () => {
      accountHandoffModuleLoaded = true;
      return {readPrivateUsernameInviteAccountProfileContext: vi.fn(() => undefined)};
    });

    try {
      const {startBootstrap} = await import('@/bootstrap');
      await startBootstrap();

      expect(accountHandoffModuleLoaded).toBe(false);
    } finally {
      vi.doUnmock('@helpers/privateUsernameInviteAccountHandoff');
    }
  });

  it('does not terminally reject the invite when discovery is temporarily unavailable', async() => {
    const transferId = '12345678-1234-1234-1234-123456789abc';
    const profilePin = {
      host: 'chat.example',
      endpoint: 'wss://chat.example/apiws',
      dc_id: 1,
      key_fingerprint: 'b'.repeat(64)
    };
    window.name = `teagram-v1-invite:${transferId}`;
    history.replaceState(history.state, '', '/?account=3');
    sessionStorage.setItem('private-invite-account-profile', JSON.stringify({
      transferId,
      host: 'chat.example',
      id: `custom-${'a'.repeat(64)}`,
      pin: profilePin
    }));
    // as `fetchServerDiscovery` reports a request that did not get through
    const {ServerUnreachableError} = await import('@config/serverSelection');
    handoffMocks.resolveProfile.mockRejectedValue(new ServerUnreachableError('Failed to fetch'));

    const {startBootstrap} = await import('@/bootstrap');
    await startBootstrap();

    expect(handoffMocks.reject).not.toHaveBeenCalled();
    expect(handoffMocks.capture).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Could not connect to this server. Check your connection, then try again.'));
    expect(document.body.textContent).toContain('Server: chat.example');
  });

  it('does not terminally reject the invite when the confirmed server WebSocket is unavailable', async() => {
    const transferId = '12345678-1234-1234-1234-123456789abc';
    const profilePin = {
      host: 'chat.example',
      endpoint: 'wss://chat.example/apiws',
      dc_id: 1,
      key_fingerprint: 'b'.repeat(64)
    };
    const profileId = `custom-${'a'.repeat(64)}`;
    const discovered = {
      host: 'chat.example',
      id: profileId,
      target: {mode: 'private', endpoint: profilePin.endpoint},
      pin: profilePin,
      guestSignUpEnabled: false
    };
    window.name = `teagram-v1-invite:${transferId}`;
    history.replaceState(history.state, '', '/?account=3');
    sessionStorage.setItem('private-invite-account-profile', JSON.stringify({
      transferId,
      host: 'chat.example',
      id: profileId,
      pin: profilePin
    }));
    handoffMocks.resolveProfile.mockResolvedValue({id: profileId, pinState: 'match', server: discovered, pin: profilePin});
    handoffMocks.pinMatches.mockReturnValue(true);
    class FailedWebSocket extends EventTarget {
      static CLOSING = 2;
      readyState = 1;

      constructor() {
        super();
        queueMicrotask(() => this.dispatchEvent(new Event('error')));
      }

      close() {
        this.readyState = 3;
      }
    }
    vi.stubGlobal('WebSocket', FailedWebSocket);

    const {startBootstrap} = await import('@/bootstrap');
    await startBootstrap();

    expect(handoffMocks.reject).not.toHaveBeenCalled();
    expect(handoffMocks.capture).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Could not connect to this server. Check your connection, then try again.'));
  });

  it('rejects a reserved invite opened on a different configured build host as for another server', async() => {
    const transferId = '12345678-1234-1234-1234-123456789abc';
    window.name = `teagram-v1-invite:${transferId}`;
    history.replaceState(history.state, '', '/?account=2');
    sessionStorage.setItem('private-invite-account-profile', JSON.stringify({
      transferId,
      host: 'chat.example',
      id: 'default'
    }));
    handoffMocks.reject.mockResolvedValue(true);

    const {startBootstrap} = await import('@/bootstrap');
    await startBootstrap();

    expect(handoffMocks.reject).toHaveBeenCalledWith(window, 'invite-for-other-server');
    expect(document.body.textContent).toContain('This account tab was opened for chat.example, but this build is configured for');
    expect(document.querySelector('.server-picker button')).toBeNull();
  });

  it('classifies a pinless reserved profile as unavailable when no build target exists', () => {
    expect(getReservedInviteAccountProfileRejection({host: 'web.teagram.io', id: 'default'}, undefined, 'web.teagram.io'))
    .toEqual({
      reason: 'server-identity-unavailable',
      message: 'The confirmed profile for web.teagram.io is no longer available.'
    });
  });

  it('rejects a deferred invite when a configured server no longer matches its pin', async() => {
    const transferId = '12345678-1234-1234-1234-123456789abc';
    const profilePin = {host: 'chat.example', endpoint: 'wss://chat.example/apiws', dc_id: 1, key_fingerprint: 'a'.repeat(64)};
    window.name = `teagram-v1-invite:${transferId}`;
    history.replaceState(history.state, '', '/?account=2');
    sessionStorage.setItem('private-invite-account-profile', JSON.stringify({
      transferId,
      host: 'chat.example',
      id: `custom-${'a'.repeat(64)}`,
      pin: profilePin
    }));
    handoffMocks.resolveProfile.mockResolvedValue({
      id: `custom-${'a'.repeat(64)}`,
      pinState: 'mismatch',
      pin: {host: 'chat.example', endpoint: 'wss://chat.example/apiws', dc_id: 1, key_fingerprint: 'a'.repeat(64)},
      server: {
        host: 'chat.example',
        id: `custom-${'a'.repeat(64)}`,
        target: {mode: 'private', endpoint: 'wss://chat.example/apiws'},
        spkiFingerprint: 'b'.repeat(64)
      }
    });
    handoffMocks.reject.mockResolvedValue(true);

    try {
      const {startBootstrap} = await import('@/bootstrap');
      await startBootstrap();

      expect(handoffMocks.reject).toHaveBeenCalledWith(window, 'server-identity-mismatch');
      expect(handoffMocks.capture).not.toHaveBeenCalled();
      await expectIdentityChange();
    } finally {
      window.name = '';
      history.replaceState(history.state, '', '/');
    }
  });

  it('shows both keys on a site locked to a server whose key changed, with nothing to accept', async() => {
    const pin = {host: 'chat.example', endpoint: 'wss://chat.example/apiws', dc_id: 1, key_fingerprint: 'a'.repeat(64)};
    handoffMocks.fetchConfig.mockResolvedValue({server: 'chat.example', autoGuest: false} as never);
    handoffMocks.resolveProfile.mockResolvedValue({
      id: `custom-${'a'.repeat(64)}`,
      pinState: 'mismatch',
      pin,
      server: {
        host: 'chat.example',
        id: `custom-${'a'.repeat(64)}`,
        target: {mode: 'private', endpoint: pin.endpoint},
        spkiFingerprint: 'b'.repeat(64)
      }
    });

    const {startBootstrap} = await import('@/bootstrap');
    await startBootstrap();

    await expectIdentityChange();
    expect(handoffMocks.importApp).not.toHaveBeenCalled();
  });

  it('rejects a deferred invite with a non-retryable reason when no build target exists', async() => {
    handoffMocks.reject.mockResolvedValue(true);

    const {bootWithoutTarget} = await import('@/bootstrap');
    await bootWithoutTarget(true);

    expect(handoffMocks.reject).toHaveBeenCalledOnce();
    expect(handoffMocks.reject).toHaveBeenCalledWith(window, 'server-identity-unavailable');
  });

  // * a type 3 fragment link, channel 42, post 2: the checks run as shipped, and what they load does not arrive
  it.each([
    ['stalls', () => new Promise<never>(() => {}), 10_000],
    ['fails to load', async(): Promise<never> => { throw new TypeError('Failed to fetch dynamically imported module'); }, 0]
  ])('starts the app and keeps a private post link when its decoder %s', async(_, load, wait) => {
    const fragment = '#~QwEqAg';
    const importApp = vi.fn();
    vi.useFakeTimers();
    vi.doMock('@lib/fragmentLink', load);
    // * the app of an earlier case stays imported
    vi.doMock('../index', () => {
      importApp();
      return {};
    });
    history.replaceState(history.state, '', '/' + fragment);

    try {
      const {startBootstrap} = await import('@/bootstrap');
      let started = false;
      const openedAt = Date.now();
      void startBootstrap().then(() => started = true);
      await vi.dynamicImportSettled().catch(() => {});
      await vi.advanceTimersByTimeAsync(wait);
      await vi.waitFor(() => expect(started).toBe(true));

      expect(importApp).toHaveBeenCalledOnce();
      expect(location.hash).toBe(fragment);
      expect((globalThis as any).__TEAGRAM_LINK_ASKED_AT__).toBe(openedAt);
    } finally {
      delete (globalThis as any).__TEAGRAM_LINK_ASKED_AT__;
      vi.doUnmock('@lib/fragmentLink');
      vi.useRealTimers();
    }
  });

  // * the app counts the link's 15 seconds from this time, whatever the start waited for meanwhile
  it('times a private post link over a slow configuration and a server lookup that stalls past it', async() => {
    const id = `custom-${'a'.repeat(64)}`;
    const target = {mode: 'private', endpoint: 'wss://chat.example/apiws'};
    const importApp = vi.fn();
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', class extends EventTarget {
      static CLOSING = 2;
      readyState = 1;
      close() {}
      constructor() {
        super();
        queueMicrotask(() => this.dispatchEvent(new Event('open')));
      }
    });
    vi.doMock('../index', () => {
      importApp();
      return {};
    });
    handoffMocks.fetchConfig.mockImplementation(() => new Promise((resolve) =>
      setTimeout(() => resolve({server: 'chat.example', autoGuest: false} as never), 4_000)));
    handoffMocks.resolveProfile.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve({
      id,
      pinState: 'trusted',
      server: {host: 'chat.example', id, target, spkiFingerprint: 'a'.repeat(64)}
    }), 20_000)));
    localStorage.setItem(ACTIVE_SERVER_ID_KEY, id);
    history.replaceState(history.state, '', '/#~QwEqAg');

    try {
      const {startBootstrap} = await import('@/bootstrap');
      const openedAt = Date.now();
      let started = false;
      void startBootstrap().then(() => started = true);
      await vi.advanceTimersByTimeAsync(4_000);
      // * the checks before the lookup load their code in real time
      await vi.waitFor(() => expect(handoffMocks.resolveProfile).toHaveBeenCalled(), {timeout: 30_000});
      await vi.advanceTimersByTimeAsync(20_000);
      await vi.waitFor(() => expect(started).toBe(true), {timeout: 30_000});
      expect(Date.now() - openedAt).toBeGreaterThan(15_000);

      expect(importApp).toHaveBeenCalledOnce();
      expect((globalThis as any).__TEAGRAM_LINK_ASKED_AT__).toBe(openedAt);
    } finally {
      delete (globalThis as any).__TEAGRAM_LINK_ASKED_AT__;
      vi.useRealTimers();
    }
  });

  it('keeps a private post link\'s time through presses that retry nothing, and times a newer link anew', async() => {
    const runtime = globalThis as {__TEAGRAM_LINK_ASKED_AT__?: number};
    const button = document.createElement('button');
    const blank = document.createElement('div');
    document.body.append(button, blank);
    const key = (key: string) => blank.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true}));
    vi.useFakeTimers();
    history.replaceState(history.state, '', '/#~QwEqAg');

    try {
      const {startBootstrap} = await import('@/bootstrap');
      const openedAt = Date.now();
      await startBootstrap();
      const later = async(event: () => void) => {
        await vi.advanceTimersByTimeAsync(20_000);
        event();
        return runtime.__TEAGRAM_LINK_ASKED_AT__;
      };

      expect(await later(() => blank.click())).toBe(openedAt);
      expect(await later(() => button.click())).toBe(openedAt);
      expect(await later(() => key('Enter'))).toBe(openedAt);

      const goTo = (hash: string) => () => {
        history.replaceState(history.state, '', '/' + hash);
        window.dispatchEvent(new Event('hashchange'));
      };
      // * the passcode lock takes the link out of the address, and its unlock puts it back
      expect(await later(goTo(''))).toBe(openedAt);
      expect(await later(goTo('#~QwEqAg'))).toBe(openedAt);

      let now = await later(goTo('#~QwEqAw'));
      expect(now).toBe(Date.now());

      // * the same link, opened again once the app has taken it
      delete runtime.__TEAGRAM_LINK_ASKED_AT__;
      now = await later(goTo('#~QwEqAw'));
      expect(now).toBe(Date.now());

      // * a sign-in card is up
      runtime.__TEAGRAM_LINK_ASKED_AT__ = 0;
      expect(await later(goTo('#~QwEqAg'))).toBe(0);
    } finally {
      delete runtime.__TEAGRAM_LINK_ASKED_AT__;
      button.remove();
      blank.remove();
      vi.useRealTimers();
    }
  });

  // * nothing of the app is there yet to tell of a link the start holds past its 15 seconds
  it.each([
    ['a signed-in user', '1', ['An error occurred. Please try again later.']],
    // * signing in takes their own time
    ['a visitor who is not signed in', '0', []]
  ])('tells %s of a private post link held by a stalled configuration fetch', async(_, accounts, told) => {
    const importApp = vi.fn();
    let configure: (config: undefined) => void;
    vi.useFakeTimers();
    vi.doMock('../index', () => {
      importApp();
      return {};
    });
    handoffMocks.fetchConfig.mockImplementation(() => new Promise((resolve) => configure = resolve));
    localStorage.setItem('number_of_accounts', accounts);
    history.replaceState(history.state, '', '/#~QwEqAg');
    const shown = () => [...document.querySelectorAll('.toast')].map((toast) => toast.textContent);

    try {
      const {startBootstrap} = await import('@/bootstrap');
      let started = false;
      void startBootstrap().then(() => started = true);
      await vi.advanceTimersByTimeAsync(14_999);
      expect(shown()).toEqual([]);

      await vi.advanceTimersByTimeAsync(1);
      expect(shown()).toEqual(told);
      expect(location.hash).toBe('#~QwEqAg');

      await vi.advanceTimersByTimeAsync(20_000);
      configure(undefined);
      await vi.waitFor(() => expect(started).toBe(true), {timeout: 30_000});

      expect(importApp).toHaveBeenCalledOnce();
      expect(location.hash).toBe('#~QwEqAg');
      // * -1 is a link already told of, which the app leaves alone
      if(told.length) expect((globalThis as any).__TEAGRAM_LINK_ASKED_AT__).toBe(-1);
      expect(document.body.textContent).not.toContain('Could not start');
    } finally {
      delete (globalThis as any).__TEAGRAM_LINK_ASKED_AT__;
      vi.useRealTimers();
    }
  });

  it.each([
    ['still waiting', 5_000],
    ['already told of as late', 15_000]
  ])('drops the time of a private post link %s when another link takes its place', async(_, waited) => {
    let configure: (config: undefined) => void;
    vi.useFakeTimers();
    vi.doMock('../index', () => ({}));
    handoffMocks.fetchConfig.mockImplementation(() => new Promise((resolve) => configure = resolve));
    localStorage.setItem('number_of_accounts', '1');
    history.replaceState(history.state, '', '/#~QwEqAg');
    const clock = globalThis as {__TEAGRAM_LINK_ASKED_AT__?: number};
    const open = (fragment: string) => {
      history.replaceState(history.state, '', '/' + fragment);
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    };

    try {
      const {startBootstrap} = await import('@/bootstrap');
      let started = false;
      void startBootstrap().then(() => started = true);
      await vi.advanceTimersByTimeAsync(waited);

      // * a link that names a server, which the start does not time
      open('#~YwEqAg');
      expect(clock.__TEAGRAM_LINK_ASKED_AT__).toBeUndefined();

      // * the first link again is a new opening
      open('#~QwEqAg');
      expect(clock.__TEAGRAM_LINK_ASKED_AT__).toBe(Date.now());

      configure(undefined);
      await vi.waitFor(() => expect(started).toBe(true), {timeout: 30_000});
    } finally {
      delete clock.__TEAGRAM_LINK_ASKED_AT__;
      document.querySelectorAll('.toasts-container').forEach((toasts) => toasts.remove());
      vi.useRealTimers();
    }
  });

  // * a post link without a host routes nowhere else, so the router for those that do is not asked for
  it.each([
    ['stalls', () => new Promise<never>(() => {})],
    ['fails to load', async(): Promise<never> => { throw new TypeError('Failed to fetch dynamically imported module'); }]
  ])('starts the app with a checked private post link when the server router %s', async(_, load) => {
    const fragment = '#~QwEqAg';
    const importApp = vi.fn();
    vi.doMock('@lib/crossServerFragmentBoot', load);
    vi.doMock('../index', () => {
      importApp();
      return {};
    });
    history.replaceState(history.state, '', '/' + fragment);

    try {
      const {startBootstrap} = await import('@/bootstrap');
      await startBootstrap();

      expect(importApp).toHaveBeenCalledOnce();
      expect(location.hash).toBe(fragment);
      expect(document.body.textContent).not.toContain('Could not start');
    } finally {
      delete (globalThis as any).__TEAGRAM_LINK_ASKED_AT__;
      vi.doUnmock('@lib/crossServerFragmentBoot');
    }
  }, 20_000);
});
