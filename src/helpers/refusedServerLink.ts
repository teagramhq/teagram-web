import {DEFAULT_SERVER_HOST, HOSTLESS_LINK_HOST, isOwnServerHost, opensHostlessChatLink, opensHostlessInvite} from '@config/serverHost';
import {getCapturedPrivateUsernameInvite, subscribeToCapturedPrivateUsernameInviteFragment} from '@helpers/capturePrivateUsernameInvite';
import {cancelCarriedPress} from '@helpers/serverUsername';

// A link that was refused or dropped. Only the fact and the server it was refused for are remembered,
// across the reload that a server change causes, never the link or its code.
const REFUSED_LINK_KEY = 'teagram.server-link-refused.v1';

export type RefusedServerLink = 'Teagram.Server.LinkRefused' | 'Teagram.Server.LinkUnopened';

const listeners = new Set<() => void>();
type Refusal = {key: RefusedServerLink, host: string};
// keeps the line in this document when storage refuses the write
let refused: Refusal | undefined;

export function getRefusedServerLinkKey(server: string): RefusedServerLink {
  // the first line would not be true there: both names are Teagram's server, and it never names them
  return isOwnServerHost(server) ? 'Teagram.Server.LinkUnopened' : 'Teagram.Server.LinkRefused';
}

export function refuseServerLink(key: RefusedServerLink, host: string) {
  refused = {key, host};
  try {
    sessionStorage.setItem(REFUSED_LINK_KEY, JSON.stringify(refused));
  } catch(error) {
    console.error('Could not keep the refused link', error);
  }
  listeners.forEach((listener) => listener());
}

// Told only for the server it was refused for: on any other the line would be untrue, so whoever
// consumes there drops it
export function getRefusedServerLink(server: string, consume?: boolean) {
  let refusal = refused;
  if(consume) refused = undefined;
  let stored: string;
  try {
    stored = sessionStorage.getItem(REFUSED_LINK_KEY);
    refusal ||= JSON.parse(stored || 'null');
  } catch(error) {
    // the name of the error only: a parse message quotes what was stored
    console.error('Could not read the refused link', (error as Error).name);
    // one was kept, so it is told, by the line that holds for this server
    if(stored) refusal ||= {key: getRefusedServerLinkKey(server), host: server};
  }

  // also when it could not be read
  if(consume) {
    try {
      sessionStorage.removeItem(REFUSED_LINK_KEY);
    } catch(error) {
      console.error('Could not forget the refused link', error);
    }
  }

  return refusal && refusal.host === server ? refusal.key : undefined;
}

// The visitor has moved on: the line goes, also from a card that has already taken it
export function dismissRefusedServerLink() {
  getRefusedServerLink('', true);
  listeners.forEach((listener) => listener());
}

export function subscribeToRefusedServerLink(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// `#~Y` and `#~Z` codes name their host; any other is Teagram's server's
export const namesLinkHost = (fragment: string) => /^#~[YZ]/.test(fragment);

const loadDecoder = () => import('@lib/fragmentLink');

// Rejects when the decoder does not load, also on a second try; `undefined` is a link it can't read
async function readLink(fragment: string) {
  const {decodeFragmentLink} = await loadDecoder().catch((error) => {
    console.error('Could not load the link decoder, retrying', error);
    return loadDecoder();
  });
  try {
    return decodeFragmentLink(fragment);
  } catch(error) {
    console.error('Could not read the link', error);
    return;
  }
}

export async function readLinkHost(fragment: string) {
  return (await readLink(fragment))?.host;
}

// A link without a host that `server` opens all the same. One that can't be read is not: it is
// refused there as on any server but web.teagram.io
export async function opensWithoutHost(fragment: string, server: string) {
  if(server !== HOSTLESS_LINK_HOST || !fragment.startsWith('#~') || namesLinkHost(fragment)) return false;
  const link = await readLink(fragment).catch((error): undefined => void console.error('Could not check the link', error) as undefined);
  if(!link) return false;
  return link.type === 5 ? opensHostlessInvite(link.host, server) : opensHostlessChatLink(link, server);
}

export async function isForTeagramServer(fragment: string) {
  return !namesLinkHost(fragment) || await readLinkHost(fragment) === DEFAULT_SERVER_HOST;
}

// A check that does not load, say after a release replaced its files, counts as a link that can't be
// read: it is still dropped
export async function isUnreadableLink(fragment: string) {
  try {
    const {isReadableFragment} = await import('@helpers/validateFragmentLink');
    return !await isReadableFragment(fragment);
  } catch(error) {
    console.error('Could not check the link', error);
    return true;
  }
}

// A link for Teagram's server, when another server is used instead, is dropped: its code leaves the
// address and memory, and only the fact stays. `rejected` is a link that startup refused. Answers
// whether anything was dropped.
export async function dropWaitingLink(host: string, unreadable?: boolean, rejected?: string): Promise<boolean | void> {
  const address = location.hash;
  const captured = getCapturedPrivateUsernameInvite();
  // one that `host` opens all the same waits on
  const checked = host === HOSTLESS_LINK_HOST;
  const invite = captured !== undefined && (captured === rejected ||
    (!captured.startsWith('#~Z') || await isForTeagramServer(captured)) &&
    !(checked && await opensWithoutHost(captured, host)));
  const stays = checked && address !== rejected && await opensWithoutHost(address, host);
  const link = !stays && address.startsWith('#~') && location.hash === address;
  if(!invite && !link && rejected === undefined) return false;
  // not a newer one that arrived while this one was being read
  if(invite && getCapturedPrivateUsernameInvite() === captured) getCapturedPrivateUsernameInvite(true);
  if(link) history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  refuseServerLink(unreadable ? 'Teagram.Server.LinkUnopened' : getRefusedServerLinkKey(host), host);
  return true;
}

async function refuseOpenedLink(server: string, hash: string, latest: () => boolean) {
  // one that names another server is the app's; one that can't be read is nobody's, and is told
  const unread = (error: unknown): undefined => void console.error('Could not read the opened link', error) as undefined;
  const host = namesLinkHost(hash) && await readLinkHost(hash).catch(unread);
  if(host && host !== DEFAULT_SERVER_HOST) return;
  // the app's to open, and as the latest action it ends the line about one refused before
  if(server === HOSTLESS_LINK_HOST && await opensWithoutHost(hash, server)) {
    if(latest()) dismissRefusedServerLink();
    return;
  }
  const unreadable = await isUnreadableLink(hash);
  if(!latest()) return;
  // the app would otherwise put the code back in the address
  (window as any).__TEAGRAM_CLEAR_APP_HASH__?.();
  // whose the held invite is can't be told: it goes too, or the link would stay. Not a newer one
  await dropWaitingLink(server, unreadable, hash).catch(async(error) => {
    console.error('Could not drop the waiting link', error);
    if(!latest()) return;
    try {
      await dropWaitingLink(server, true, getCapturedPrivateUsernameInvite());
    } catch(error) {
      console.error('Could not drop the waiting link on the second try', error);
      refuseServerLink('Teagram.Server.LinkUnopened', server);
    } finally {
      // its code leaves the address either way, unless a newer link stands there by now
      if(location.hash === hash) history.replaceState(history.state, '', `${location.pathname}${location.search}`);
    }
  });
}

// Once the app runs on another server than web.teagram.io, it can't open a chat link for Teagram's
// server, but for one without a host on server.teagram.io: the link is dropped and told, as one that
// arrives before the app is. An invite has its own capture, registered earlier, which takes it out of
// the address first.
export function refuseOpenedLinks(server: string) {
  // The latest link wins: one still being read when another arrives is neither dropped nor told.
  // The address does not say so by itself, as the app also clears a link it can't open.
  let opened = 0;
  // a newer link also takes back what the app's card has yet to send
  const unsubscribe = subscribeToCapturedPrivateUsernameInviteFragment(() => {
    ++opened;
    cancelCarriedPress(server);
  });
  // the app intercepts the navigation, which then has no `hashchange`
  const listener = () => {
    const {hash} = location;
    if(!hash.startsWith('#~')) return;
    cancelCarriedPress(server);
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
