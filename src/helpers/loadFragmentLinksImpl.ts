// Worker code must not import this module.
const retry = <T>(load: () => Promise<T>) => load().catch(load);

// With a fragment, the link code loads only for a code the default server can open.
export async function loadFragmentLinksImpl(fragment?: string, isDefaultServer?: boolean) {
  if(fragment !== undefined) {
    const {isDispatchableFragment} = await retry(() => import('@lib/fragmentLink'));
    if(!isDispatchableFragment(fragment, !!isDefaultServer)) return;
  }

  return retry(() => import('@lib/fragmentLinks'));
}
