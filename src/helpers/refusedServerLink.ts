import {DEFAULT_SERVER_HOST} from '@config/serverHost';
import {getCapturedPrivateUsernameInvite} from '@helpers/capturePrivateUsernameInvite';

// A link without a host that was refused or dropped. Only the fact is remembered, across the reload
// that a server change causes, never the link or its code.
const REFUSED_LINK_KEY = 'teagram.server-link-refused.v1';

export type RefusedServerLink = 'Teagram.Server.LinkRefused' | 'Teagram.Server.LinkUnopened';

const listeners = new Set<() => void>();
// keeps the line in this document when storage refuses the write
let refused: RefusedServerLink | undefined;

export function getRefusedServerLinkKey(server: string): RefusedServerLink {
  // the first line would not be true there: server.teagram.io is Teagram's server too
  return server === 'server.teagram.io' ? 'Teagram.Server.LinkUnopened' : 'Teagram.Server.LinkRefused';
}

export function refuseServerLink(key: RefusedServerLink) {
  refused = key;
  try {
    sessionStorage.setItem(REFUSED_LINK_KEY, key);
  } catch(error) {
    console.error('Could not keep the refused link', error);
  }
  listeners.forEach((listener) => listener());
}

export function getRefusedServerLink(consume?: boolean) {
  let key = refused;
  if(consume) refused = undefined;
  try {
    key ||= sessionStorage.getItem(REFUSED_LINK_KEY) as RefusedServerLink;
    if(consume) sessionStorage.removeItem(REFUSED_LINK_KEY);
  } catch(error) {
    console.error('Could not keep the refused link', error);
  }

  return key || undefined;
}

export function subscribeToRefusedServerLink(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// `#~Z` names its host; anything else captured is Teagram's server's
export async function isForTeagramServer(fragment: string) {
  if(!fragment.startsWith('#~Z')) return true;
  const {decodeFragmentLink} = await import('@lib/fragmentLink');
  try {
    return decodeFragmentLink(fragment).host === DEFAULT_SERVER_HOST;
  } catch{
    return false;
  }
}

// A link for Teagram's server, when another server is used instead, is dropped: its code leaves the
// address and memory, and only the fact stays. `rejected` is a link that startup refused.
export async function dropWaitingLink(host: string, unreadable?: boolean, rejected?: string) {
  const captured = getCapturedPrivateUsernameInvite();
  const invite = captured !== undefined &&
    (captured === rejected || !captured.startsWith('#~Z') || await isForTeagramServer(captured));
  const link = location.hash.startsWith('#~');
  if(!invite && !link && rejected === undefined) return;
  // not a newer one that arrived while this one was being read
  if(invite && getCapturedPrivateUsernameInvite() === captured) getCapturedPrivateUsernameInvite(true);
  if(link) history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  refuseServerLink(unreadable ? 'Teagram.Server.LinkUnopened' : getRefusedServerLinkKey(host));
}
