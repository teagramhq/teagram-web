import {
  getCapturedPrivateUsernameInvite,
  getPrivateUsernameInviteCaptureCount,
  INVITE_SECRET_PATTERN,
  INVITE_SECRET_SESSION_KEY,
  isPrivateUsernameInviteForElsewhere,
  isPrivateUsernameInviteReserved,
  V1_INVITE_PREFIX,
  subscribeToCapturedPrivateUsernameInviteFragment,
  subscribeToReleasedPrivateUsernameInvite
} from '@helpers/capturePrivateUsernameInvite';
import {getActiveServerHost, getRuntimeServerId} from '@config/serverContext';
import {getServerSelectionAction} from '@config/serverSelection';
import {getRefusedServerLinkKey, isForTeagramServer, isUnreadableLink, refuseServerLink} from '@helpers/refusedServerLink';
import {opensHostlessInvite} from '@config/serverHost';

// the server a stored secret is for: it goes to no other one
const INVITE_SECRET_HOST_SESSION_KEY = 'teagram-invite-secret-host';

let inviteSecretFromFragment: string | undefined;
let v1InviteFragment: string | undefined;
const v1InviteFragmentListeners = new Set<(fragment: string) => void>();
const refusedInviteListeners = new Set<() => void>();
// what came after a link that is still being read
let chatLinksOpened = 0;
let signInPresses = 0;

export const isChatLinkAddress = () => location.hash.startsWith('#~') && !V1_INVITE_PREFIX.test(location.hash);

export function noteSignInPress() {
  ++signInPresses;
}

function clearFragment() {
  window.history.replaceState(
    window.history.state,
    '',
    `${window.location.pathname}${window.location.search}`
  );
}

export function capturePrivateUsernameInviteSecretFromFragment() {
  const pendingFragment = getCapturedPrivateUsernameInvite();
  const fromBootstrap = pendingFragment !== undefined;
  const fragment = pendingFragment || window.location.hash;
  const secret = fragment.slice(1);
  if(INVITE_SECRET_PATTERN.test(secret)) {
    inviteSecretFromFragment = secret.toLowerCase();
    if(!fromBootstrap) clearFragment();
    return;
  }

  if(!V1_INVITE_PREFIX.test(fragment)) return;
  if(!fromBootstrap) clearFragment();
  if(!isInviteForActiveServerKind(fragment)) {
    // one without a host that arrived while the app loaded is told, as one that arrives later
    if(!fragment.startsWith('#~Z') && canChooseServer()) refuseTeagramInvite();
    else if(fromBootstrap && !isPrivateUsernameInviteReserved(fragment)) getCapturedPrivateUsernameInvite(true);
    return;
  }
  v1InviteFragment = fragment;
  refuseUnreadableInvite(fragment);
}

// consumes a taken invite, and with it the pending flag. Another one captured meanwhile stays held
function consumeCapture(isTaken: (captured: string) => boolean) {
  const captured = getCapturedPrivateUsernameInvite();
  if(captured === undefined || isTaken(captured)) getCapturedPrivateUsernameInvite(true);
}

export function takePrivateUsernameV1InviteFragment() {
  const fragment = v1InviteFragment;
  // stays held until it is known whose it is
  if(fragment && isPrivateUsernameInviteReserved(fragment)) return;
  v1InviteFragment = undefined;
  if(!fragment || isPrivateUsernameInviteForElsewhere(fragment)) return;
  consumeCapture((captured) => captured === fragment);
  return fragment;
}

export function restorePrivateUsernameV1InviteFragment(fragment: string, afterRestore?: () => void) {
  if(!V1_INVITE_PREFIX.test(fragment)) return false;
  if(!isInviteForActiveServerKind(fragment)) return false;
  v1InviteFragment = fragment;
  (window as any).__teagramPrivateUsernameInvitePending = true;
  afterRestore?.();
  v1InviteFragmentListeners.forEach((listener) => listener(fragment));
  return true;
}

export function clearPrivateUsernameV1InviteFragment(fragment: string) {
  // the older form, a bare secret, is held apart
  if(inviteSecretFromFragment && fragment.slice(1).toLowerCase() === inviteSecretFromFragment) {
    inviteSecretFromFragment = undefined;
  } else if(v1InviteFragment === fragment) {
    v1InviteFragment = undefined;
  } else {
    return false;
  }

  if(!inviteSecretFromFragment && !getCapturedPrivateUsernameInvite()) {
    let hasStoredSecret = false;
    try {
      hasStoredSecret = !!window.sessionStorage.getItem(INVITE_SECRET_SESSION_KEY);
    } catch{}
    if(!hasStoredSecret) delete (window as any).__teagramPrivateUsernameInvitePending;
  }
  return true;
}

if(typeof window !== 'undefined') {
  (window as any).__TEAGRAM_CLEAR_PRIVATE_USERNAME_INVITE__ = clearPrivateUsernameV1InviteFragment;
}

export function subscribeToPrivateUsernameV1InviteFragment(listener: (fragment: string) => void) {
  v1InviteFragmentListeners.add(listener);
  return () => v1InviteFragmentListeners.delete(listener);
}

// a site locked to its server, or another operator's, keeps its own invite errors
const canChooseServer = () => !!getServerSelectionAction() && !getServerSelectionAction().locked;

// a link for Teagram's server, opened while another one is in use
function refuseTeagramInvite(supersedes = true) {
  getCapturedPrivateUsernameInvite(true);
  refuseServerLink(getRefusedServerLinkKey(getActiveServerHost()), getActiveServerHost());
  if(supersedes) refusedInviteListeners.forEach((listener) => listener());
}

export function subscribeToRefusedPrivateUsernameInvite(listener: () => void) {
  refusedInviteListeners.add(listener);
  return () => { refusedInviteListeners.delete(listener); };
}

// Drops an invite that was taken as it arrived, once reading it shows that this server can't have it
async function refuseTakenInvite(fragment: string, isRefused: () => Promise<boolean | void>) {
  const capture = getPrivateUsernameInviteCaptureCount();
  const chatLink = chatLinksOpened;
  const press = signInPresses;
  // a decoder that does not load leaves it to whoever reads the invite, which says so
  if(!await isRefused()) return;
  clearPrivateUsernameV1InviteFragment(fragment);
  // not told when a newer invite arrived meanwhile, which stays held
  if(capture !== getPrivateUsernameInviteCaptureCount()) return;
  // nor after a newer chat link: this one only goes
  if(chatLink !== chatLinksOpened) getCapturedPrivateUsernameInvite(true);
  // a newer press is told about the link, and runs on
  else refuseTeagramInvite(press === signInPresses);
}

// `#~Z` names its host, which takes the decoder to read
function refuseInviteNamingTeagram(fragment: string) {
  if(!fragment.startsWith('#~Z') || !canChooseServer()) return;
  void refuseTakenInvite(fragment, () => isForTeagramServer(fragment)
  .catch((error) => console.error('Could not read the invite', error)))
  .catch((error) => console.error('Could not refuse the invite', error));
}

// One that can't be read is refused on server.teagram.io, with either prefix: `#~Z` then names no
// host, which the check above lets pass
function refuseUnreadableInvite(fragment: string) {
  if(!opensHostlessInvite(undefined, getActiveServerHost()) || !canChooseServer()) return;
  void refuseTakenInvite(fragment, () => isUnreadableLink(fragment))
  .catch((error) => console.error('Could not refuse the invite', error));
}

subscribeToCapturedPrivateUsernameInviteFragment((fragment) => {
  // the latest invite wins: one held from before goes, whichever server the new one is for
  v1InviteFragment = inviteSecretFromFragment = undefined;
  if(INVITE_SECRET_PATTERN.test(fragment.slice(1))) {
    inviteSecretFromFragment = fragment.slice(1).toLowerCase();
  } else if(V1_INVITE_PREFIX.test(fragment) && isInviteForActiveServerKind(fragment)) {
    v1InviteFragment = fragment;
    // a listener reads what it is handed, so a reserved one is announced once it is released
    if(!isPrivateUsernameInviteReserved(fragment)) v1InviteFragmentListeners.forEach((listener) => listener(fragment));
    refuseInviteNamingTeagram(fragment);
    refuseUnreadableInvite(fragment);
  } else if(V1_INVITE_PREFIX.test(fragment) && !fragment.startsWith('#~Z') && canChooseServer()) {
    refuseTeagramInvite();
  }
});

subscribeToReleasedPrivateUsernameInvite((fragment) => {
  // on its way to another server
  if(isPrivateUsernameInviteForElsewhere(fragment)) return;
  if(v1InviteFragment === fragment) v1InviteFragmentListeners.forEach((listener) => listener(fragment));
  // one this kind of server can't take, which was left held while it was read
  else if(!isInviteForActiveServerKind(fragment)) consumeCapture((captured) => captured === fragment);
});

function isInviteForActiveServerKind(fragment: string) {
  // R is hostless and Z carries a host; exact host matching stays in the deferred decoder/auth flow.
  const inviteHasHost = fragment.startsWith('#~Z');
  const activeServerIsCustom = getRuntimeServerId() !== 'default';
  return inviteHasHost === activeServerIsCustom ||
    !inviteHasHost && opensHostlessInvite(undefined, getActiveServerHost());
}

export function isPrivateUsernameV1InviteFragment(fragment: string) {
  return V1_INVITE_PREFIX.test(fragment);
}

export function takePrivateUsernameInviteSecretFromFragment() {
  let secret = inviteSecretFromFragment;
  inviteSecretFromFragment = undefined;

  if(typeof window !== 'undefined') {
    try {
      const here = window.sessionStorage.getItem(INVITE_SECRET_HOST_SESSION_KEY) === (getActiveServerHost() || null);
      if(!secret && here) secret = window.sessionStorage.getItem(INVITE_SECRET_SESSION_KEY) || undefined;
      window.sessionStorage.removeItem(INVITE_SECRET_SESSION_KEY);
      window.sessionStorage.removeItem(INVITE_SECRET_HOST_SESSION_KEY);
    } catch(err) {}
  }
  if(secret) consumeCapture((captured) => captured.slice(1).toLowerCase() === secret.toLowerCase());

  if(secret && !INVITE_SECRET_PATTERN.test(secret)) return;
  return secret;
}

export function storePrivateUsernameInviteSecretForAccountSwitch(secret: string) {
  if(!INVITE_SECRET_PATTERN.test(secret)) return false;

  try {
    const host = getActiveServerHost();
    // first, so that a secret is never stored without it
    if(host) window.sessionStorage.setItem(INVITE_SECRET_HOST_SESSION_KEY, host);
    else window.sessionStorage.removeItem(INVITE_SECRET_HOST_SESSION_KEY);
    window.sessionStorage.setItem(INVITE_SECRET_SESSION_KEY, secret.toLowerCase());
    return true;
  } catch(err) {
    return false;
  }
}

export function restorePrivateUsernameInviteSecretForRetry(
  secret: string
) {
  if(!INVITE_SECRET_PATTERN.test(secret)) return false;

  const normalizedSecret = secret.toLowerCase();
  inviteSecretFromFragment = normalizedSecret;
  return storePrivateUsernameInviteSecretForAccountSwitch(normalizedSecret);
}

// The capture bootstrap evaluates this module before loading the app graph.
if(typeof window !== 'undefined') {
  capturePrivateUsernameInviteSecretFromFragment();

  // a navigation the app intercepts has no `hashchange`
  const countChatLink = () => { if(isChatLinkAddress()) ++chatLinksOpened; };
  window.addEventListener('popstate', countChatLink);
  window.addEventListener('hashchange', countChatLink);
}
