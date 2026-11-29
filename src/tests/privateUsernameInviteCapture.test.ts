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

  await import('@/captureBootstrap');
  await vi.waitFor(() => expect(bootstrapSawClearedHash).toHaveBeenCalledOnce());
  const capture = await import('@/helpers/capturePrivateUsernameInvite');
  expect(window.location.search).toBe('?keep=1');
  expect(window.location.hash).toBe('');
  expect(capture.peekCapturedPrivateUsernameInvite()).toBe(fragment);

  const {takePrivateUsernameV1InviteFragment} = await import('@/pages/privateUsernameInvite');

  expect(takePrivateUsernameV1InviteFragment()).toBe(fragment);
  expect(capture.peekCapturedPrivateUsernameInvite()).toBeUndefined();

  vi.doUnmock('@/bootstrap');
  vi.resetModules();
});
