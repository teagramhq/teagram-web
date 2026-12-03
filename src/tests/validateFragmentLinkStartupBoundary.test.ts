import {describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  loadFragmentLinksImported: vi.fn()
}));

vi.mock('@helpers/loadFragmentLinks', () => {
  mocks.loadFragmentLinksImported();
  return {mayLoadFragmentDecoder: () => true};
});

describe('fragment startup validation dependencies', () => {
  it('does not import the chat fragment loader', async() => {
    vi.resetModules();

    await import('@helpers/validateFragmentLink');

    expect(mocks.loadFragmentLinksImported).not.toHaveBeenCalled();
  });
});
