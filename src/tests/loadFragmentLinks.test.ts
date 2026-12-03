import {beforeEach, describe, expect, it, vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

const mocks = vi.hoisted(() => ({
  bundleLoaded: vi.fn(),
  loaderLoaded: vi.fn(),
  decoderLoaded: vi.fn(),
  decoderChecked: vi.fn((fragment: string, isDefaultServer: boolean) =>
    fragment === '#~QQHDpNc' && isDefaultServer)
}));

vi.mock('@lib/fragmentLink', () => {
  mocks.decoderLoaded();
  return {
    FragmentLinkError: class FragmentLinkError extends Error {},
    isDispatchableFragment: mocks.decoderChecked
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

import {handleFragmentLinkLoad, loadFragmentLinks, mayLoadFragmentDecoder as mayLoadFragmentDecoderFromLoader} from '@helpers/loadFragmentLinks';
import {mayLoadFragmentDecoder as mayLoadFragmentDecoderFromValidator, validateFragmentLink} from '@helpers/validateFragmentLink';

type FragmentVector = {code: string};
const fragmentVectors = JSON.parse(readFileSync(resolve(process.cwd(), 'src/tests/fixtures/fragment-link-v1-vectors.json'), 'utf8')) as {
  valid: FragmentVector[],
  invalid: FragmentVector[]
};

describe('fragment opener loading', () => {
  beforeEach(() => {
    mocks.bundleLoaded.mockClear();
    mocks.loaderLoaded.mockClear();
    mocks.decoderLoaded.mockClear();
    mocks.decoderChecked.mockClear();
    vi.resetModules();
  });

  it.each([...fragmentVectors.valid, ...fragmentVectors.invalid])('keeps startup and opener preflight checks aligned for $code', ({code}) => {
    expect(mayLoadFragmentDecoderFromValidator(code)).toBe(mayLoadFragmentDecoderFromLoader(code));
  });

  it.each(['#~YQsL89lf9Nd0cL6ssQHDpNc', '#~ZQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f', '#~A'])('rejects host and wrong-version fragments before loading either chunk: %s', async(fragment) => {
    const request = vi.fn();
    vi.stubGlobal('fetch', request);

    try {
      await expect(loadFragmentLinks(fragment, true)).resolves.toBeUndefined();
      await expect(validateFragmentLink(fragment, true)).resolves.toBe(false);

      expect(mocks.decoderLoaded).not.toHaveBeenCalled();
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

  it('rejects a type-5 invite code before loading any chunk', async() => {
    const invite = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';

    await expect(loadFragmentLinks(invite, true)).resolves.toBeUndefined();
    await expect(validateFragmentLink(invite, true)).resolves.toBe(false);

    expect(mocks.decoderLoaded).not.toHaveBeenCalled();
    expect(mocks.bundleLoaded).not.toHaveBeenCalled();
  });

  it('handles a failed link load through the supplied error reporter', async() => {
    const failure = new Error('link chunk failed to load');
    const onLoaded = vi.fn();
    const onError = vi.fn();

    await expect(handleFragmentLinkLoad(Promise.reject(failure), onLoaded, onError)).resolves.toBeUndefined();

    expect(onLoaded).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(failure);
  });
});
