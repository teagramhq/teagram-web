import {expect, test, vi} from 'vitest';

test('captures a v1 invite before loading the app bootstrap', async() => {
  const fragment = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
  window.history.replaceState(window.history.state, '', `/?keep=1${fragment}`);
  vi.resetModules();
  const bootstrapSawClearedHash = vi.fn(() => expect(window.location.hash).toBe(''));
  vi.doMock('@/bootstrap', () => {
    bootstrapSawClearedHash();
    return {};
  });

  const captureBootstrap = await import('@/captureBootstrap');
  await captureBootstrap.bootstrapReady;
  expect(bootstrapSawClearedHash).toHaveBeenCalledOnce();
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
