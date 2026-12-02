import {getActiveServerHost, getRuntimeServerId} from '@config/serverContext';
import {loadFragmentLinks} from '@helpers/loadFragmentLinks';
import {logger} from '@lib/logger';
import type {FragmentLink} from '@lib/fragmentLink';

const log = logger('FragmentLinkURL');

// Link builders run on a click or a popup open, never on the startup path, so the link code loads on demand.
export async function buildFragmentLinkURL(link: FragmentLink) {
  const isDefaultServer = getRuntimeServerId() === 'default';
  const host = isDefaultServer ? undefined : getActiveServerHost();
  if(!isDefaultServer && !host) throw new Error('No server host');
  const target = {...link, host} as FragmentLink;
  const {encodeFragmentLink} = await loadFragmentLinks();
  return `https://web.teagram.io/${encodeFragmentLink(target)}`;
}

// One place for the failure of a link build: it is logged here and reported through `onError`, and the result is
// undefined. `getLink` runs inside the guard, so a failed peer lookup is handled the same way.
export async function buildFragmentLinkURLOrReport(getLink: () => FragmentLink | Promise<FragmentLink>, onError?: () => void) {
  try {
    return await buildFragmentLinkURL(await getLink());
  } catch(error) {
    log.error('Could not build a link', error);
    onError?.();
  }
}
