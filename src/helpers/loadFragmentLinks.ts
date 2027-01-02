import privatePostFragmentType from '@helpers/privatePostFragmentType';

// Keep startup callers away from the v1 dependency map until a link needs it.
const load = () => import('@helpers/loadFragmentLinksImpl');

type FragmentLinksModule = typeof import('@lib/fragmentLinks');

// Reject wrong versions and hosted type-5 headers before the decoder chunk can load.
// Default-server type-5 invites are captured and dispatched by the invite flow.
export const mayLoadFragmentDecoder = (fragment: string) => /^#~(?!(?:[A-P]|[a-z0-9_-]))/.test(fragment);

export function loadFragmentLinks(): Promise<FragmentLinksModule>;
export function loadFragmentLinks(fragment: string, isDefaultServer: boolean): Promise<FragmentLinksModule | undefined>;
export function loadFragmentLinks(fragment?: string, isDefaultServer?: boolean) {
  if(fragment !== undefined && !mayLoadFragmentDecoder(fragment)) return Promise.resolve(undefined);
  // A failed chunk load is retried once.
  return load().catch(load).then(({loadFragmentLinksImpl}) => loadFragmentLinksImpl(fragment, isDefaultServer));
}

// * what a signed-in start waits for. A private post's code has the link's own 15 seconds, which the chat manager
// * counts, so the start does not wait for it
export const loadStartupFragmentLinks = (fragment: string, isDefaultServer: boolean) =>
  privatePostFragmentType(fragment) === 'Q' ? undefined : loadFragmentLinks(fragment, isDefaultServer);

export const handleFragmentLinkLoad = <T>(
  request: Promise<T>,
  onLoaded: (value: T) => unknown,
  onError: (error: unknown) => void
) => request.then(onLoaded).catch(onError);
