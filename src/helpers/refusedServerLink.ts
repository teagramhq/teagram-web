import {DEFAULT_SERVER_HOST} from '@config/serverHost';
import {getCapturedPrivateUsernameInvite, subscribeToCapturedPrivateUsernameInviteFragment} from '@helpers/capturePrivateUsernameInvite';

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

// `#~Y` and `#~Z` codes name their host; any other is Teagram's server's
export const namesLinkHost = (fragment: string) => /^#~[YZ]/.test(fragment);

export async function isForTeagramServer(fragment: string) {
  if(!namesLinkHost(fragment)) return true;
  const {decodeFragmentLink} = await import('@lib/fragmentLink');
  try {
    return decodeFragmentLink(fragment).host === DEFAULT_SERVER_HOST;
  } catch{
    return false;
  }
}

// A link for Teagram's server, when another server is used instead, is dropped: its code leaves the
// address and memory, and only the fact stays. `rejected` is a link that startup refused. `address`
// is what the address held when the caller began reading it: a newer link is left there.
export async function dropWaitingLink(host: string, unreadable?: boolean, rejected?: string, address = location.hash) {
  const captured = getCapturedPrivateUsernameInvite();
  const invite = captured !== undefined &&
    (captured === rejected || !captured.startsWith('#~Z') || await isForTeagramServer(captured));
  const link = address.startsWith('#~') && location.hash === address;
  if(!invite && !link && rejected === undefined) return;
  // not a newer one that arrived while this one was being read
  if(invite && getCapturedPrivateUsernameInvite() === captured) getCapturedPrivateUsernameInvite(true);
  if(link) history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  refuseServerLink(unreadable ? 'Teagram.Server.LinkUnopened' : getRefusedServerLinkKey(host));
}

async function refuseOpenedLink(server: string, hash: string, latest: () => boolean) {
  if(!await isForTeagramServer(hash)) return;
  const {isReadableFragment} = await import('@helpers/validateFragmentLink');
  const unreadable = !await isReadableFragment(hash);
  if(!latest()) return;
  // the app would otherwise put the code back in the address
  (window as any).__TEAGRAM_CLEAR_APP_HASH__?.();
  await dropWaitingLink(server, unreadable, hash);
}

// Once the app runs on another server than web.teagram.io, it can't open a chat link for Teagram's
// server: the link is dropped and told, as one that arrives before the app is. An invite has its
// own capture, registered earlier, which takes it out of the address first.
export function refuseOpenedLinks(server: string) {
  // The latest link wins: one still being read when another arrives is neither dropped nor told.
  // The address does not say so by itself, as the app also clears a link it can't open.
  let opened = 0;
  const unsubscribe = subscribeToCapturedPrivateUsernameInviteFragment(() => { ++opened; });
  // the app intercepts the navigation, which then has no `hashchange`
  const listener = () => {
    const {hash} = location;
    if(!hash.startsWith('#~')) return;
    const own = ++opened;
    void refuseOpenedLink(server, hash, () => own === opened)
    .catch((error) => console.error('Could not read the opened link', error));
  };
  window.addEventListener('popstate', listener);
  return () => {
    unsubscribe();
    window.removeEventListener('popstate', listener);
  };
}
