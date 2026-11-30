import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  bundleLoaded: vi.fn()
}));

vi.mock('@lib/fragmentLinks', () => {
  mocks.bundleLoaded();
  return {openFragmentHash: vi.fn()};
});

import {loadFragmentLinks} from '@helpers/loadFragmentLinks';

describe('fragment opener loading', () => {
  beforeEach(() => {
    mocks.bundleLoaded.mockClear();
    vi.resetModules();
  });

  it('does not load the opener for a malformed v1 fragment', async() => {
    await expect(loadFragmentLinks('#~invalid!', true)).resolves.toBeUndefined();

    expect(mocks.bundleLoaded).not.toHaveBeenCalled();
  });

  it('does not load the opener for a hosted v1 fragment', async() => {
    await expect(loadFragmentLinks('#~YQsL89lf9Nd0cL6ssQHDpNc', true)).resolves.toBeUndefined();

    expect(mocks.bundleLoaded).not.toHaveBeenCalled();
  });

  it('does not load the opener on a custom server', async() => {
    await expect(loadFragmentLinks('#~QQHDpNc', false)).resolves.toBeUndefined();

    expect(mocks.bundleLoaded).not.toHaveBeenCalled();
  });

  it('loads the opener only after validating a default-server fragment', async() => {
    const linkOpener = await loadFragmentLinks('#~QQHDpNc', true);

    expect(linkOpener).toHaveProperty('openFragmentHash');
    expect(mocks.bundleLoaded).toHaveBeenCalledOnce();
  });
});
