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
  } catch{}
  listeners.forEach((listener) => listener());
}

export function getRefusedServerLink(consume?: boolean) {
  let key = refused;
  if(consume) refused = undefined;
  try {
    key ||= sessionStorage.getItem(REFUSED_LINK_KEY) as RefusedServerLink;
    if(consume) sessionStorage.removeItem(REFUSED_LINK_KEY);
  } catch{}

  return key || undefined;
}

export function subscribeToRefusedServerLink(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
