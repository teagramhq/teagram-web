import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  loadFragmentLinks: vi.fn(),
  logError: vi.fn()
}));

vi.mock('@helpers/loadFragmentLinks', () => ({loadFragmentLinks: mocks.loadFragmentLinks}));
vi.mock('@lib/logger', () => ({logger: () => ({error: mocks.logError})}));

import {buildFragmentLinkURLOrReport} from '@helpers/fragmentLinkURL';

describe('fragment link URL loading failures', () => {
  beforeEach(() => {
    mocks.loadFragmentLinks.mockReset();
    mocks.logError.mockClear();
  });

  it('logs a failed link chunk load and notifies the caller', async() => {
    const failure = new Error('link chunk failed to load');
    const onError = vi.fn();
    mocks.loadFragmentLinks.mockRejectedValueOnce(failure);

    await expect(buildFragmentLinkURLOrReport(() => ({type: 1, username: 'alice'}), onError)).resolves.toBeUndefined();

    expect(mocks.logError).toHaveBeenCalledWith('Could not load fragment link helpers', failure);
    expect(onError).toHaveBeenCalledOnce();
  });
});
