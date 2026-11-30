import {describe, expect, it, vi} from 'vitest';
import awaitRetryablePromise from '@helpers/awaitRetryablePromise';

describe('AppSearchSuper initial loading', () => {
  it('retries the first-load counter request after a transient failure', async() => {
    const error = new Error('counter request failed');
    const getSearchCounters = vi.fn()
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce([]);
    const loadState: {promise?: Promise<void>} = {};
    const loadFirstTime = async() => {
      await getSearchCounters();
    };
    const load = () => awaitRetryablePromise(
      () => loadState.promise,
      (promise) => { loadState.promise = promise; },
      loadFirstTime
    );

    await expect(load()).rejects.toBe(error);
    await expect(load()).resolves.toBeUndefined();

    expect(getSearchCounters).toHaveBeenCalledTimes(2);
  });
});
