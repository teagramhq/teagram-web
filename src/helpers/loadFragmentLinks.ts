// Keep startup callers away from the v1 dependency map until a link needs it.
const load = () => import('@helpers/loadFragmentLinksImpl');

// A code that names a host or another version is rejected here, before any decoder request. The header
// character of a default-server v1 code is one of Q to X; a character outside the alphabet is left to the decoder.
export const mayLoadFragmentDecoder = (fragment: string) => /^#~(?![A-PY-Za-z0-9_-])/.test(fragment);

type FragmentLinksModule = typeof import('@lib/fragmentLinks');

export async function validateFragmentLink(fragment: string, isDefaultServer: boolean) {
  if(!mayLoadFragmentDecoder(fragment)) return false;
  const loadDecoder = () => import('@lib/fragmentLink');
  const {isDispatchableFragment} = await loadDecoder().catch(loadDecoder);
  return isDispatchableFragment(fragment, isDefaultServer);
}

export function loadFragmentLinks(): Promise<FragmentLinksModule>;
export function loadFragmentLinks(fragment: string, isDefaultServer: boolean): Promise<FragmentLinksModule | undefined>;
export function loadFragmentLinks(fragment?: string, isDefaultServer?: boolean) {
  if(fragment !== undefined && !mayLoadFragmentDecoder(fragment)) return Promise.resolve(undefined);
  // A failed chunk load is retried once.
  return load().catch(load).then(({loadFragmentLinksImpl}) => loadFragmentLinksImpl(fragment, isDefaultServer));
}
