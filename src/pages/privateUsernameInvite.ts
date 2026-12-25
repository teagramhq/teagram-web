import {
  getCapturedPrivateUsernameInvite,
  INVITE_SECRET_PATTERN,
  INVITE_SECRET_SESSION_KEY,
  V1_INVITE_PREFIX,
  subscribeToCapturedPrivateUsernameInviteFragment
} from '@helpers/capturePrivateUsernameInvite';
import {getActiveServerHost, getRuntimeServerId} from '@config/serverContext';
import {getServerSelectionAction} from '@config/serverSelection';
import {getRefusedServerLinkKey, refuseServerLink} from '@helpers/refusedServerLink';

let inviteSecretFromFragment: string | undefined;
let v1InviteFragment: string | undefined;
const v1InviteFragmentListeners = new Set<(fragment: string) => void>();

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
    if(fromBootstrap) getCapturedPrivateUsernameInvite(true);
    return;
  }
  v1InviteFragment = fragment;
}

export function takePrivateUsernameV1InviteFragment() {
  const fragment = v1InviteFragment;
  v1InviteFragment = undefined;
  if(fragment) getCapturedPrivateUsernameInvite(true);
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
  if(v1InviteFragment !== fragment) return false;
  v1InviteFragment = undefined;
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

subscribeToCapturedPrivateUsernameInviteFragment((fragment) => {
  if(INVITE_SECRET_PATTERN.test(fragment.slice(1))) {
    inviteSecretFromFragment = fragment.slice(1).toLowerCase();
  } else if(V1_INVITE_PREFIX.test(fragment) && isInviteForActiveServerKind(fragment)) {
    v1InviteFragment = fragment;
    v1InviteFragmentListeners.forEach((listener) => listener(fragment));
  } else if(V1_INVITE_PREFIX.test(fragment) && !fragment.startsWith('#~Z') &&
    getServerSelectionAction() && !getServerSelectionAction().locked) {
    // a link for Teagram's server, opened while another one is in use
    getCapturedPrivateUsernameInvite(true);
    refuseServerLink(getRefusedServerLinkKey(getActiveServerHost()), getActiveServerHost());
  }
});

function isInviteForActiveServerKind(fragment: string) {
  // R is hostless and Z carries a host; exact host matching stays in the deferred decoder/auth flow.
  const inviteHasHost = fragment.startsWith('#~Z');
  const activeServerIsCustom = getRuntimeServerId() !== 'default';
  return inviteHasHost === activeServerIsCustom;
}

export function isPrivateUsernameV1InviteFragment(fragment: string) {
  return V1_INVITE_PREFIX.test(fragment);
}

export function takePrivateUsernameInviteSecretFromFragment() {
  const capturedFromFragment = inviteSecretFromFragment !== undefined;
  let secret = inviteSecretFromFragment;
  inviteSecretFromFragment = undefined;
  if(capturedFromFragment) getCapturedPrivateUsernameInvite(true);

  if(typeof window !== 'undefined') {
    try {
      if(!secret) secret = window.sessionStorage.getItem(INVITE_SECRET_SESSION_KEY) || undefined;
      window.sessionStorage.removeItem(INVITE_SECRET_SESSION_KEY);
    } catch(err) {}
  }
  if(secret) getCapturedPrivateUsernameInvite(true);

  if(secret && !INVITE_SECRET_PATTERN.test(secret)) return;
  return secret;
}

export function storePrivateUsernameInviteSecretForAccountSwitch(secret: string) {
  if(!INVITE_SECRET_PATTERN.test(secret)) return false;

  try {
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
if(typeof window !== 'undefined') capturePrivateUsernameInviteSecretFromFragment();
