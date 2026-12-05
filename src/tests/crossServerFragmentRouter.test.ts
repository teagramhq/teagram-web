import {describe, expect, it, vi} from 'vitest';
import {createCrossServerFragmentRouter} from '@/lib/crossServerFragmentRouter';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => resolve = done);
  return {promise, resolve};
}

describe('cross-server fragment routing', () => {
  it('does not resolve the server until the displayed host is confirmed', async() => {
    const confirmation = deferred<{confirmed: boolean, context?: string}>();
    const confirm = vi.fn(() => confirmation.promise);
    const resolveServer = vi.fn(async(host: string) => ({host}));
    const open = vi.fn();
    const router = createCrossServerFragmentRouter({
      defaultHost: 'web.teagram.io',
      decode: async() => ({type: 1 as const, host: 'chat.example', username: 'alice'}),
      getHash: () => '#~hosted-link',
      confirm,
      resolveServer,
      open
    });

    const route = router.route('#~hosted-link');
    await Promise.resolve();

    expect(confirm).toHaveBeenCalledWith('chat.example', expect.any(AbortSignal), expect.any(Function), expect.objectContaining({type: 1}));
    expect(resolveServer).not.toHaveBeenCalled();

    confirmation.resolve({confirmed: true, context: 'new-tab'});
    await route;

    expect(resolveServer).toHaveBeenCalledWith('chat.example', expect.any(AbortSignal));
    expect(open).toHaveBeenCalledWith(
      {type: 1, host: 'chat.example', username: 'alice'},
      {host: 'chat.example'},
      'new-tab',
      expect.any(AbortSignal),
      '#~hosted-link'
    );
  });

  it('waits for consent before resolving a hosted invite server', async() => {
    const confirmation = deferred<{confirmed: boolean, context?: string}>();
    const confirm = vi.fn(() => confirmation.promise);
    const resolveServer = vi.fn(async(host: string) => ({host}));
    const open = vi.fn();
    const router = createCrossServerFragmentRouter({
      defaultHost: 'web.teagram.io',
      decode: async() => ({type: 5 as const, host: 'chat.example', secret: new Uint8Array(32)}),
      getHash: () => '#~hosted-invite',
      confirm,
      resolveServer,
      open
    });

    const route = router.route('#~hosted-invite');
    await Promise.resolve();

    expect(confirm).toHaveBeenCalledWith('chat.example', expect.any(AbortSignal), expect.any(Function), expect.objectContaining({type: 5}));
    expect(resolveServer).not.toHaveBeenCalled();

    confirmation.resolve({confirmed: true, context: 'new-tab'});
    await route;

    expect(resolveServer).toHaveBeenCalledWith('chat.example', expect.any(AbortSignal));
    expect(open).toHaveBeenCalledWith(
      {type: 5, host: 'chat.example', secret: new Uint8Array(32)},
      {host: 'chat.example'},
      'new-tab',
      expect.any(AbortSignal),
      '#~hosted-invite'
    );
  });

  it('does not show a confirmation for a fragment that is already stale', async() => {
    const confirm = vi.fn();
    const resolveServer = vi.fn();
    const open = vi.fn();
    const router = createCrossServerFragmentRouter({
      defaultHost: 'web.teagram.io',
      decode: async() => ({type: 1 as const, host: 'chat.example', username: 'alice'}),
      getHash: () => '#~new',
      confirm,
      resolveServer,
      open
    });

    await expect(router.route('#~old')).resolves.toBe(false);

    expect(confirm).not.toHaveBeenCalled();
    expect(resolveServer).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('disposes a captured confirmation when a hashchange replaces its target', async() => {
    const oldConfirmation = deferred<{confirmed: boolean, context?: string, dispose?: () => void}>();
    const newConfirmation = deferred<{confirmed: boolean}>();
    const disposed = vi.fn();
    const getHash = vi.fn(() => '#~first');
    const confirm = vi.fn((host: string) => host === 'first.example' ? oldConfirmation.promise : newConfirmation.promise);
    const resolveServer = vi.fn(async(host: string) => ({host}));
    const open = vi.fn();
    const onCancel = vi.fn();
    const router = createCrossServerFragmentRouter({
      defaultHost: 'web.teagram.io',
      decode: async(fragment: string) => ({
        type: 1 as const,
        host: fragment === '#~first' ? 'first.example' : 'second.example',
        username: 'alice'
      }),
      getHash,
      confirm,
      resolveServer,
      open,
      onCancel
    });

    const firstRoute = router.route('#~first');
    await Promise.resolve();
    getHash.mockReturnValue('#~second');
    const secondRoute = router.route('#~second');
    await Promise.resolve();

    oldConfirmation.resolve({confirmed: true, context: 'stale-tab', dispose: disposed});
    newConfirmation.resolve({confirmed: false});
    await Promise.all([firstRoute, secondRoute]);

    expect(disposed).toHaveBeenCalledOnce();
    expect(resolveServer).not.toHaveBeenCalled();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(open).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledWith('#~first');
  });
});
