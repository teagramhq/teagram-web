// Kept free of imports so lazy chunks can validate hosts without pulling in server selection.
export const DEFAULT_SERVER_HOST = 'web.teagram.io';

// The two names of the server Teagram runs for web.teagram.io. Exact matches only: a port or a
// longer name is another server.
export function isOwnServerHost(host: string) {
  return host === DEFAULT_SERVER_HOST || host === 'server.teagram.io';
}

// A v1 link without a host is Teagram's server's, also for a page connected to it under exactly its
// other name, and for nothing else is that name `DEFAULT_SERVER_HOST`'s. Decided for one link and the
// host the page is connected to, with a rule each for chat links and for sign-up invites
export const HOSTLESS_LINK_HOST = 'server.teagram.io';

export function opensHostlessChatLink(link: {type: number, host?: string}, connectedHost: string) {
  return link.type !== 5 && !link.host && connectedHost === HOSTLESS_LINK_HOST;
}

export function opensHostlessInvite(inviteHost: string, connectedHost: string) {
  return !inviteHost && connectedHost === HOSTLESS_LINK_HOST;
}

// * a private post's link (type 3): `#~Q`, or `#~Y` when it names a server
const PRIVATE_POST = /^#~([QY])[w-z0-9_-]/;

export function privatePostFragmentType(fragment: string) {
  return PRIVATE_POST.exec(fragment)?.[1] as 'Q' | 'Y';
}

export const CROSS_SERVER_PROFILE_CONTEXT_KEY = 'teagram.cross-server-profile-context.v1';
export const CROSS_SERVER_PROFILE_QUERY_PARAM = '__tg_cross_server_profile';
export const PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_KEY = 'teagram.private-invite-account-profile.v1';
export const PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_CONTEXT_KEY = 'teagram.private-invite-account-profile-context.v1';

// Only whether a linked-server context exists; reading and validating it stays in the on-demand link chunk.
export function hasCrossServerProfileContext() {
  try {
    return !!sessionStorage.getItem(CROSS_SERVER_PROFILE_CONTEXT_KEY);
  } catch{
    return false;
  }
}

export function hasPrivateUsernameInviteAccountProfileContext() {
  try {
    return !!sessionStorage.getItem(PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_CONTEXT_KEY);
  } catch{
    return false;
  }
}

export function normalizeServerHost(input: string) {
  const value = input.trim();
  const separator = value.lastIndexOf(':');
  const hasPort = separator >= 0;
  if(hasPort && value.indexOf(':') !== separator) {
    throw new Error('Enter the address without a port');
  }
  const hostname = hasPort ? value.slice(0, separator) : value;
  const portText = hasPort ? value.slice(separator + 1) : '';
  const port = hasPort ? Number(portText) : undefined;
  if(hasPort && (!/^\d+$/.test(portText) || typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new Error('Enter a valid server host');
  }
  if(!hostname || /[\/?#@\\\s]/.test(hostname)) {
    throw new Error('Enter a valid server host');
  }

  let url: URL;
  try {
    url = new URL('https://' + hostname);
  } catch{
    throw new Error('Enter a valid server host');
  }

  const host = url.hostname.toLowerCase().replace(/\.+$/, '');
  if(host === 'telegram.org' || host.endsWith('.telegram.org')) {
    throw new Error('This server host is not allowed');
  }
  if(!host || url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
    host.length > 253 || host.split('.').some((label) => !label || label.length > 63 ||
      !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))) {
    throw new Error('Enter a valid server host');
  }
  return port ? `${host}:${port}` : host;
}
