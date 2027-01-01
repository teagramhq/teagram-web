import {DEFAULT_SERVER_HOST, opensHostlessInvite} from '@config/serverHost';
import {getActiveServerHost} from '@config/serverContext';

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
    if(link.type === 5) {
      if(!link.host && !isDefaultServer && !opensHostlessInvite(link.host, getActiveServerHost())) return;
      return retry(() => import('@lib/fragmentLinks'));
    }
    if(link.host && link.host !== DEFAULT_SERVER_HOST) {
      return retry(() => import('@lib/fragmentLinks'));
    }
    if(!isDispatchableFragment(fragment, !!isDefaultServer, getActiveServerHost())) return;
  }

  return retry(() => import('@lib/fragmentLinks'));
}

export async function decodeV1InviteSecret(fragment: string) {
  const {decodeV1InviteSecret} = await retry(() => import('@lib/fragmentLink'));
  return decodeV1InviteSecret(fragment);
}
