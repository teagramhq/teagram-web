// Keep startup callers away from the v1 dependency map until a link needs it.
const load = () => import('@helpers/loadFragmentLinksImpl');

type FragmentLinksModule = typeof import('@lib/fragmentLinks');

// Keep wrong-version, hosted, and invite headers from loading the link loader.
export const mayLoadFragmentDecoder = (fragment: string) => /^#~(?!(?:[A-P]|[Y-Z]|[a-z0-9_-])|R[Q-Za-f])/.test(fragment);

export function loadFragmentLinks(): Promise<FragmentLinksModule>;
export function loadFragmentLinks(fragment: string, isDefaultServer: boolean): Promise<FragmentLinksModule | undefined>;
export function loadFragmentLinks(fragment?: string, isDefaultServer?: boolean) {
  if(fragment !== undefined && !mayLoadFragmentDecoder(fragment)) return Promise.resolve(undefined);
  // A failed chunk load is retried once.
  return load().catch(load).then(({loadFragmentLinksImpl}) => loadFragmentLinksImpl(fragment, isDefaultServer));
}

export const handleFragmentLinkLoad = <T>(
  request: Promise<T>,
  onLoaded: (value: T) => unknown,
  onError: (error: unknown) => void
) => request.then(onLoaded).catch(onError);
