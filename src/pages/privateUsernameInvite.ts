import {
  consumeCapturedPrivateUsernameInvite,
  peekCapturedPrivateUsernameInvite
} from '@helpers/capturePrivateUsernameInvite';

const INVITE_SECRET_PATTERN = /^[\da-f]{64}$/i;
const INVITE_SECRET_SESSION_KEY = 'teagram-invite-secret';
// Version 1, type 5 (invite), with or without a host: the first two code characters.
const V1_INVITE_PREFIX = /^#~[RZ][Q-Za-f]/;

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

export function parsePrivateUsernameInviteSecret(value: string): string | undefined {
  const trimmed = value.trim();
  const fragmentIndex = trimmed.lastIndexOf('#');
  const candidate = fragmentIndex === -1 ? trimmed : trimmed.slice(fragmentIndex + 1);
  if(!INVITE_SECRET_PATTERN.test(candidate)) return;
  return candidate.toLowerCase();
}

export function capturePrivateUsernameInviteSecretFromFragment() {
  const pendingFragment = peekCapturedPrivateUsernameInvite();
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
  v1InviteFragment = fragment;
}

export function takePrivateUsernameV1InviteFragment() {
  const fragment = v1InviteFragment;
  v1InviteFragment = undefined;
  if(fragment) consumeCapturedPrivateUsernameInvite();
  return fragment;
}

export function restorePrivateUsernameV1InviteFragment(fragment: string) {
  if(!V1_INVITE_PREFIX.test(fragment)) return false;
  v1InviteFragment = fragment;
  (window as any).__teagramPrivateUsernameInvitePending = true;
  return true;
}

export function subscribeToPrivateUsernameV1InviteFragment(listener: (fragment: string) => void) {
  v1InviteFragmentListeners.add(listener);
  return () => v1InviteFragmentListeners.delete(listener);
}

export function notifyPrivateUsernameV1InviteFragment(fragment: string) {
  if(!V1_INVITE_PREFIX.test(fragment)) return;
  v1InviteFragmentListeners.forEach((listener) => listener(fragment));
}

export function isPrivateUsernameV1InviteFragment(fragment: string) {
  return V1_INVITE_PREFIX.test(fragment);
}

export function takePrivateUsernameInviteSecretFromFragment() {
  const capturedFromFragment = inviteSecretFromFragment !== undefined;
  let secret = inviteSecretFromFragment;
  inviteSecretFromFragment = undefined;
  if(capturedFromFragment) consumeCapturedPrivateUsernameInvite();

  if(typeof window !== 'undefined') {
    try {
      if(!secret) secret = window.sessionStorage.getItem(INVITE_SECRET_SESSION_KEY) || undefined;
      window.sessionStorage.removeItem(INVITE_SECRET_SESSION_KEY);
    } catch(err) {}
  }
  if(secret) consumeCapturedPrivateUsernameInvite();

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
