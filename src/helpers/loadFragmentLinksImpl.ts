import {DEFAULT_SERVER_HOST} from '@config/serverHost';

// Worker code must not import this module.
const retry = <T>(load: () => Promise<T>) => load().catch(load);
export async function loadFragmentLinksImpl(fragment?: string, isDefaultServer?: boolean) {
  if(fragment !== undefined) {
    const {decodeFragmentLink, FragmentLinkError, isDispatchableFragment} = await retry(() => import('@lib/fragmentLink'));
    let link;
    try {
      link = decodeFragmentLink(fragment);
    } catch(error) {
      if(error instanceof FragmentLinkError) return;
      throw error;
    }
    if(link.type === 5) return;
    if(link.host && link.host !== DEFAULT_SERVER_HOST) {
      return retry(() => import('@lib/fragmentLinks'));
    }
    if(!isDispatchableFragment(fragment, !!isDefaultServer)) return;
  }

  return retry(() => import('@lib/fragmentLinks'));
}
