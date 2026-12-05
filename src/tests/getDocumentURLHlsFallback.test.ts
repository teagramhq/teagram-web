import {describe, expect, it, vi} from 'vitest';

import {getHlsStreamCacheContext} from '@appManagers/utils/docs/getDocumentURL';

describe('HLS stream cache context', () => {
  it('uses the HLS URL while the service worker is online', async() => {
    const getFallback = vi.fn(() => ({url: 'blob:cached-video'}));

    const context = await getHlsStreamCacheContext({} as any, true, getFallback);

    expect(context.url).toMatch(/^hls\//);
    expect(getFallback).not.toHaveBeenCalled();
  });

  it('uses the cache fallback when the service worker is offline', async() => {
    const fallbackContext = {url: 'blob:cached-video'};
    const getFallback = vi.fn(() => fallbackContext);

    await expect(getHlsStreamCacheContext({} as any, false, getFallback)).resolves.toBe(fallbackContext);
    expect(getFallback).toHaveBeenCalledOnce();
  });
});
