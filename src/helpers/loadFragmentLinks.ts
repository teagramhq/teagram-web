// Keep startup callers away from the v1 dependency map until a link needs it.
const load = () => import('@helpers/loadFragmentLinksImpl');

type FragmentLinksModule = typeof import('@lib/fragmentLinks');

export function loadFragmentLinks(): Promise<FragmentLinksModule>;
export function loadFragmentLinks(fragment: string, isDefaultServer: boolean): Promise<FragmentLinksModule | undefined>;
export function loadFragmentLinks(fragment?: string, isDefaultServer?: boolean) {
  // A failed chunk load is retried once.
  return load().catch(load).then(({loadFragmentLinksImpl}) => loadFragmentLinksImpl(fragment, isDefaultServer));
}
