const INVITE_SECRET_PATTERN = /^[\da-f]{64}$/i;
const V1_INVITE_PREFIX = /^#~[RZ][Q-Za-f]/;

let capturedInviteFragment: string | undefined;

if(typeof window !== 'undefined') {
  const fragment = window.location.hash;
  if(INVITE_SECRET_PATTERN.test(fragment.slice(1)) || V1_INVITE_PREFIX.test(fragment)) {
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`);
    capturedInviteFragment = fragment;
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
