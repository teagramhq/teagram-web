import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  bundleLoaded: vi.fn(),
  loaderLoaded: vi.fn(),
  decoderLoaded: vi.fn(),
  decodedSecret: vi.fn((fragment: string) => fragment === '#~QQHDpNc' ? 'a'.repeat(64) : undefined),
  decoderChecked: vi.fn((fragment: string, isDefaultServer: boolean) =>
    fragment === '#~QQHDpNc' && isDefaultServer)
}));

vi.mock('@lib/fragmentLink', () => {
  mocks.decoderLoaded();
  return {
    FragmentLinkError: class FragmentLinkError extends Error {},
    isDispatchableFragment: mocks.decoderChecked,
    decodeV1InviteSecret: mocks.decodedSecret
  };
});

vi.mock('@lib/fragmentLinks', () => {
  mocks.bundleLoaded();
  return {openFragmentHash: vi.fn()};
});

vi.mock('@helpers/loadFragmentLinksImpl', async(importOriginal) => {
  mocks.loaderLoaded();
  return importOriginal<typeof import('@helpers/loadFragmentLinksImpl')>();
});

import {loadFragmentLinks} from '@helpers/loadFragmentLinks';
import {validateFragmentLink} from '@helpers/validateFragmentLink';
import {parsePrivateUsernameInviteSecret} from '@/pages/privateUsernameInviteParse';

describe('fragment opener loading', () => {
  beforeEach(() => {
    mocks.bundleLoaded.mockClear();
    mocks.loaderLoaded.mockClear();
    mocks.decoderLoaded.mockClear();
    mocks.decodedSecret.mockClear();
    mocks.decoderChecked.mockClear();
    vi.resetModules();
  });

  it.each(['#~YQsL89lf9Nd0cL6ssQHDpNc', '#~A'])('rejects host and wrong-version fragments before loading either chunk: %s', async(fragment) => {
    const request = vi.fn();
    vi.stubGlobal('fetch', request);

    try {
      await expect(loadFragmentLinks(fragment, true)).resolves.toBeUndefined();
      await expect(parsePrivateUsernameInviteSecret(fragment)).resolves.toBeUndefined();

      expect(mocks.decoderLoaded).not.toHaveBeenCalled();
      expect(mocks.decodedSecret).not.toHaveBeenCalled();
      expect(mocks.decoderChecked).not.toHaveBeenCalled();
      expect(mocks.loaderLoaded).not.toHaveBeenCalled();
      expect(mocks.bundleLoaded).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('loads the decoder for a malformed code with a supported v1 header', async() => {
    await expect(loadFragmentLinks('#~Q!', true)).resolves.toBeUndefined();

    expect(mocks.decoderChecked).toHaveBeenCalledOnce();
    expect(mocks.bundleLoaded).not.toHaveBeenCalled();
  });

  it('validates a startup link without loading the chat opener', async() => {
    await expect(validateFragmentLink('#~QQHDpNc', true)).resolves.toBe(true);

    expect(mocks.decoderChecked).toHaveBeenCalledOnce();
    expect(mocks.bundleLoaded).not.toHaveBeenCalled();
    expect(mocks.loaderLoaded).not.toHaveBeenCalled();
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

  it('decodes an invite secret without loading the chat opener', async() => {
    await expect(parsePrivateUsernameInviteSecret('#~QQHDpNc')).resolves.toBe('a'.repeat(64));

    expect(mocks.decodedSecret).toHaveBeenCalledOnce();
    expect(mocks.bundleLoaded).not.toHaveBeenCalled();
  });

  it('rethrows non-fragment errors from invite decoding', async() => {
    const failure = new Error('decoder chunk failed');
    mocks.decodedSecret.mockImplementationOnce(() => { throw failure; });

    await expect(parsePrivateUsernameInviteSecret('#~QQHDpNc')).rejects.toBe(failure);
  });
});
