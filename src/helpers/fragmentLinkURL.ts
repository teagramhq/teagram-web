import {loadFragmentLinks} from '@helpers/loadFragmentLinks';
import type {FragmentLinkInput} from '@lib/fragmentLink';

// Link builders run on a click or a popup open, never on the startup path, so the builders load with the link chunk.
export const buildFragmentLinkURL = (link: FragmentLinkInput) =>
  loadFragmentLinks().then((fragmentLinks) => fragmentLinks.buildFragmentLinkURL(link));

// A failed build, or a link chunk that did not load, is reported through `onError` and resolves to undefined.
export const buildFragmentLinkURLOrReport = (getLink: () => FragmentLinkInput | Promise<FragmentLinkInput>, onError?: (error?: unknown) => void) =>
  loadFragmentLinks().then((fragmentLinks) => fragmentLinks.buildFragmentLinkURLOrReport(getLink, onError), (error: unknown): undefined => {
    console.error('Could not load fragment link helpers', error);
    onError?.(error);
    return undefined;
  });
