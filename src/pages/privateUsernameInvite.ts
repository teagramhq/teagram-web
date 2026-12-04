import {
  getCapturedPrivateUsernameInvite,
  INVITE_SECRET_PATTERN,
  INVITE_SECRET_SESSION_KEY,
  V1_INVITE_PREFIX,
  subscribeToCapturedPrivateUsernameInviteFragment
} from '@helpers/capturePrivateUsernameInvite';
import {getActiveServerHost, getRuntimeServerId} from '@config/serverContext';
import {decodeFragmentLink, FragmentLinkError} from '@lib/fragmentLink';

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
  if(!isInviteForActiveProfile(fragment)) {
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
  if(!isInviteForActiveProfile(fragment)) return false;
  v1InviteFragment = fragment;
  (window as any).__teagramPrivateUsernameInvitePending = true;
  afterRestore?.();
  v1InviteFragmentListeners.forEach((listener) => listener(fragment));
  return true;
}

export function subscribeToPrivateUsernameV1InviteFragment(listener: (fragment: string) => void) {
  v1InviteFragmentListeners.add(listener);
  return () => v1InviteFragmentListeners.delete(listener);
}

subscribeToCapturedPrivateUsernameInviteFragment((fragment) => {
  if(INVITE_SECRET_PATTERN.test(fragment.slice(1))) {
    inviteSecretFromFragment = fragment.slice(1).toLowerCase();
  } else if(V1_INVITE_PREFIX.test(fragment) && isInviteForActiveProfile(fragment)) {
    v1InviteFragment = fragment;
    v1InviteFragmentListeners.forEach((listener) => listener(fragment));
  }
});

function isInviteForActiveProfile(fragment: string) {
  try {
    const invite = decodeFragmentLink(fragment);
    if(invite.type !== 5) return false;
    return invite.host ? invite.host === getActiveServerHost() : getRuntimeServerId() === 'default';
  } catch(error) {
    if(error instanceof FragmentLinkError) return false;
    throw error;
  }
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
