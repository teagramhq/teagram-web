import {expect, test, vi} from 'vitest';

const HANDOFF_FRAGMENT = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
const HANDOFF_SECRET = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

test('captures a v1 invite before starting the app bootstrap', async() => {
  const fragment = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
  window.history.replaceState(window.history.state, '', `/?keep=1${fragment}`);
  vi.resetModules();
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

  expect(takePrivateUsernameV1InviteFragment()).toBe(fragment);
  expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();

  vi.doUnmock('@/bootstrap');
  vi.resetModules();
});

test('captures and clears a v1 invite written by replaceState without a hashchange event', async() => {
  const originalUrl = window.location.href;
  window.history.replaceState(window.history.state, '', '/?keep=1');
  vi.resetModules();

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
    vi.resetModules();
  }
});

test('holds app startup until the new-account invite handoff is captured', async() => {
  window.history.replaceState(window.history.state, '', '/?keep=1');
  window.name = 'teagram-v1-invite:5f0a2c7e-0000-4000-8000-000000000000';
  vi.resetModules();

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
  vi.resetModules();
});

test('flags a stored invite retry for signed-in startup', async() => {
  const secret = 'c'.repeat(64);
  window.history.replaceState(window.history.state, '', '/?keep=1');
  window.sessionStorage.setItem('teagram-invite-secret', secret);
  vi.resetModules();

  await import('@/helpers/capturePrivateUsernameInvite');
  expect((window as any).__teagramPrivateUsernameInvitePending).toBe(true);

  const {takePrivateUsernameInviteSecretFromFragment} = await import('@/pages/privateUsernameInvite');
  expect(takePrivateUsernameInviteSecretFromFragment()).toBe(secret);
  expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();
  expect((window as any).__teagramPrivateUsernameInvitePending).toBeUndefined();

  vi.resetModules();
});
