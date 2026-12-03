import {getActiveServerHost, getRuntimeServerId} from '@config/serverContext';
import {logger} from '@lib/logger';
import {encodeFragmentLink, type FragmentLink} from '@lib/fragmentLink';

const log = logger('FragmentLinkURL');

// Loads with the link chunk; `helpers/fragmentLinkURL` is the startup-side entry to these builders.
export async function buildFragmentLinkURL(link: FragmentLink) {
  const isDefaultServer = getRuntimeServerId() === 'default';
  const host = isDefaultServer ? undefined : getActiveServerHost();
  if(!isDefaultServer && !host) throw new Error('No server host');
  const target = {...link, host} as FragmentLink;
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
