import {afterEach, describe, expect, it, vi} from 'vitest';

type WorkerGlobal = typeof globalThis & {__TEAGRAM_WORKER_SEARCH__?: string};

describe('worker flags', () => {
  afterEach(() => {
    delete (globalThis as WorkerGlobal).__TEAGRAM_WORKER_SEARCH__;
    vi.resetModules();
  });

  it('reads the flags a private worker was handed, since its blob URL has no query', async() => {
    (globalThis as WorkerGlobal).__TEAGRAM_WORKER_SEARCH__ = '?noObjectUrlRevoke=1';
    const {default: Modes} = await import('@config/modes');

    expect(Modes.noObjectUrlRevoke).toBe(true);
  });

  it('reads the page URL when no worker search was handed over', async() => {
    const {default: Modes} = await import('@config/modes');

    expect(Modes.noObjectUrlRevoke).toBe(false);
  });
});
