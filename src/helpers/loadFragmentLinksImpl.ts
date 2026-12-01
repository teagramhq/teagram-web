// Worker code must not import this module.
const retry = <T>(load: () => Promise<T>) => load().catch(load);
export async function loadFragmentLinksImpl(fragment?: string, isDefaultServer?: boolean) {
  if(fragment !== undefined) {
    const {isDispatchableFragment} = await retry(() => import('@lib/fragmentLink'));
    if(!isDispatchableFragment(fragment, !!isDefaultServer)) return;
  }

  return retry(() => import('@lib/fragmentLinks'));
}

export async function decodeV1InviteSecret(fragment: string) {
  const {decodeV1InviteSecret} = await retry(() => import('@lib/fragmentLink'));
  return decodeV1InviteSecret(fragment);
}
