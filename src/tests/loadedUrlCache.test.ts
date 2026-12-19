import {
  beginLoadedURLLoad,
  finishLoadedURLLoad,
  forgetLoadedURL,
  hasLoadedURL,
  markLoadedURL,
  resetLoadedURLCache
} from '@helpers/dom/loadedUrlCache';

describe('loaded URL cache', () => {
  it('does not restore invalidated metadata from a late load', () => {
    const url = 'blob:loaded-cache/late';
    const load = beginLoadedURLLoad(url);

    forgetLoadedURL(url);
    finishLoadedURLLoad(load, true);

    expect(hasLoadedURL(url)).toBe(false);
  });

  it('invalidates in-flight loads on account reset', () => {
    const url = 'blob:loaded-cache/account-switch';
    const load = beginLoadedURLLoad(url);
    markLoadedURL('blob:loaded-cache/loaded-account-image');

    resetLoadedURLCache();
    finishLoadedURLLoad(load, true);

    expect(hasLoadedURL(url)).toBe(false);
    expect(hasLoadedURL('blob:loaded-cache/loaded-account-image')).toBe(false);
  });
});
