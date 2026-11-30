import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  loadImpl: vi.fn(async() => ({openFragmentHash: vi.fn()}))
}));

vi.mock('@helpers/loadFragmentLinksImpl', () => ({loadFragmentLinksImpl: mocks.loadImpl}));

import {loadFragmentLinks} from '@helpers/loadFragmentLinks';

describe('fragment opener loading', () => {
  beforeEach(() => mocks.loadImpl.mockClear());

  it('does not load the opener for a malformed v1 fragment', async() => {
    await expect(loadFragmentLinks('#~invalid!', true)).resolves.toBeUndefined();

    expect(mocks.loadImpl).not.toHaveBeenCalled();
  });

  it('does not load the opener for a hosted v1 fragment', async() => {
    await expect(loadFragmentLinks('#~YQsL89lf9Nd0cL6ssQHDpNc', true)).resolves.toBeUndefined();

    expect(mocks.loadImpl).not.toHaveBeenCalled();
  });

  it('loads the opener only after validating a default-server fragment', async() => {
    const linkOpener = {openFragmentHash: vi.fn()};
    mocks.loadImpl.mockResolvedValue(linkOpener as any);

    await expect(loadFragmentLinks('#~QQHDpNc', true)).resolves.toBe(linkOpener);

    expect(mocks.loadImpl).toHaveBeenCalledOnce();
  });
});
