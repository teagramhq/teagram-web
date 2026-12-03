import {loadFragmentLinks} from '@helpers/loadFragmentLinks';
import type {FragmentLink} from '@lib/fragmentLink';

// Link builders run on a click or a popup open, never on the startup path, so the builders load with the link chunk.
export const buildFragmentLinkURL = (link: FragmentLink) =>
  loadFragmentLinks().then((fragmentLinks) => fragmentLinks.buildFragmentLinkURL(link));

// A failed build, or a link chunk that did not load, is reported through `onError` and resolves to undefined.
export const buildFragmentLinkURLOrReport = (getLink: () => FragmentLink | Promise<FragmentLink>, onError?: () => void) =>
  loadFragmentLinks().then((fragmentLinks) => fragmentLinks.buildFragmentLinkURLOrReport(getLink, onError), (error: unknown): Promise<undefined> =>
    import('@lib/logger').then(({logger}): undefined => {
      logger('FragmentLinkURL').error('Could not load fragment link helpers', error);
      onError?.();
      return undefined;
    }, (): undefined => {
      onError?.();
      return undefined;
    })
  );
