// Keep this guard local to validation so startup does not import the opener's dependency graph.
// Its behavior is pinned against loadFragmentLinks by the fragment-link vector tests.
export const mayLoadFragmentDecoder = (fragment: string) => /^#~(?!(?:[A-P]|[Y-Z]|[a-z0-9_-])|R[Q-Za-f])/.test(fragment);

export async function validateFragmentLink(fragment: string, isDefaultServer: boolean) {
  if(!mayLoadFragmentDecoder(fragment)) return false;
  const loadDecoder = () => import('@lib/fragmentLink');
  const {isDispatchableFragment} = await loadDecoder().catch(loadDecoder);
  return isDispatchableFragment(fragment, isDefaultServer);
}
