const INVITE_SECRET_PATTERN = /^[\da-f]{64}$/i;
const V1_INVITE_PREFIX = /^#~[RZ][Q-Za-f]/;
const INVITE_SECRET_SESSION_KEY = 'teagram-invite-secret';

let capturedInviteFragment: string | undefined;

export function capturePrivateUsernameInviteFragment(fragment: string) {
  if(!INVITE_SECRET_PATTERN.test(fragment.slice(1)) && !V1_INVITE_PREFIX.test(fragment)) return false;
  capturedInviteFragment = fragment;
  if(typeof window !== 'undefined') (window as any).__teagramPrivateUsernameInvitePending = true;
  return true;
}

if(typeof window !== 'undefined') {
  const fragment = window.location.hash;
  const hasInviteFragment = INVITE_SECRET_PATTERN.test(fragment.slice(1)) || V1_INVITE_PREFIX.test(fragment);
  let hasStoredInviteSecret = false;
  try {
    hasStoredInviteSecret = INVITE_SECRET_PATTERN.test(window.sessionStorage.getItem(INVITE_SECRET_SESSION_KEY) || '');
  } catch(err) {}

  if(hasInviteFragment) {
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`);
    capturePrivateUsernameInviteFragment(fragment);
  } else if(hasStoredInviteSecret) {
    (window as any).__teagramPrivateUsernameInvitePending = true;
  }
}

export function peekCapturedPrivateUsernameInvite() {
  return capturedInviteFragment;
}

export function consumeCapturedPrivateUsernameInvite() {
  capturedInviteFragment = undefined;
  if(typeof window !== 'undefined') delete (window as any).__teagramPrivateUsernameInvitePending;
}
