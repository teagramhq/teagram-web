import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  loadFragmentLinkBuilders: vi.fn()
}));

vi.mock('@helpers/loadFragmentLinkBuilders', () => ({loadFragmentLinkBuilders: mocks.loadFragmentLinkBuilders}));

import {buildFragmentLinkURLOrReport} from '@helpers/fragmentLinkURL';

describe('fragment link URL loading failures', () => {
  afterEach(() => vi.restoreAllMocks());

  beforeEach(() => {
    mocks.loadFragmentLinkBuilders.mockReset();
  });

  it('logs a failed link chunk load, notifies the caller and resolves undefined', async() => {
    const failure = new Error('link chunk failed to load');
    const logError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const onError = vi.fn();
    mocks.loadFragmentLinkBuilders.mockRejectedValueOnce(failure);

    await expect(buildFragmentLinkURLOrReport(() => ({type: 1, username: 'alice'}), onError)).resolves.toBeUndefined();

    expect(logError).toHaveBeenCalledWith('Could not load fragment link helpers', failure);
    expect(onError).toHaveBeenCalledWith(failure);
  });
});
