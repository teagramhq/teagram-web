// Reject wrong versions, hosted links, and hostless invites before loading the decoder.
const mayLoadFragmentDecoder = (fragment: string) => /^#~(?!(?:[A-P]|[Y-Z]|[a-z0-9_-])|R[Q-Za-f])/.test(fragment);

export async function validateFragmentLink(fragment: string, isDefaultServer: boolean) {
  if(!mayLoadFragmentDecoder(fragment)) return false;
  const loadDecoder = () => import('@lib/fragmentLink');
  const {isDispatchableFragment} = await loadDecoder().catch(loadDecoder);
  return isDispatchableFragment(fragment, isDefaultServer);
}
