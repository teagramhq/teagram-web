import {getActiveServerHost, getRuntimeServerId} from '@config/serverContext';
import {loadFragmentLinks} from '@helpers/loadFragmentLinks';
import type {FragmentLink} from '@lib/fragmentLink';

// Link builders run on a click or a popup open, never on the startup path, so the link code loads on demand.
export async function buildFragmentLinkURL(link: FragmentLink) {
  const isDefaultServer = getRuntimeServerId() === 'default';
  const host = isDefaultServer ? undefined : getActiveServerHost();
  if(!isDefaultServer && !host) throw new Error('No server host');
  const target = {...link, host} as FragmentLink;
  const {encodeFragmentLink} = await loadFragmentLinks();
  return `https://web.teagram.io/${encodeFragmentLink(target)}`;
}
