export const INVITE_SECRET_PATTERN = /^[\da-f]{64}$/i;
// Version 1, type 5 (invite), with or without a host: the first two code characters.
export const V1_INVITE_PREFIX = /^#~[RZ][Q-Za-f]/;
export const INVITE_SECRET_SESSION_KEY = 'teagram-invite-secret';
// Must match the transfer name prefix in privateUsernameInviteHandoff, which loads only in a tab opened for a handoff.
const HANDOFF_NAME_PREFIX = 'teagram-v1-invite:';

let capturedInviteFragment: string | undefined;

const fragment = location.hash;
const hasInviteFragment = INVITE_SECRET_PATTERN.test(fragment.slice(1)) || V1_INVITE_PREFIX.test(fragment);
let hasStoredInviteSecret = false;
try {
  hasStoredInviteSecret = INVITE_SECRET_PATTERN.test(sessionStorage.getItem(INVITE_SECRET_SESSION_KEY) as string);
} catch(err) {}

if(hasInviteFragment) {
  history.replaceState(history.state, '', location.href.slice(0, -fragment.length));
  capturedInviteFragment = fragment;
}

const privateInviteHandoffPending = window.name.startsWith(HANDOFF_NAME_PREFIX);
const privateInviteHandoff = privateInviteHandoffPending ?
  import('@helpers/privateUsernameInviteHandoff')
  .then(({capturePrivateUsernameInviteAccountHandoff}) => capturePrivateUsernameInviteAccountHandoff((secret) => {
    capturedInviteFragment = `#${secret}`;
    (window as any).__teagramPrivateUsernameInvitePending = true;
  }))
  .catch(() => false) :
  Promise.resolve(false);

if(hasInviteFragment || hasStoredInviteSecret || privateInviteHandoffPending) {
  (window as any).__teagramPrivateUsernameInvitePending = true;
}

export function waitForPrivateUsernameInviteAccountHandoff() {
  return privateInviteHandoff;
}

export function getCapturedPrivateUsernameInvite(consume = false) {
  const fragment = capturedInviteFragment;
  if(consume) {
    capturedInviteFragment = undefined;
    delete (window as any).__teagramPrivateUsernameInvitePending;
  }
  return fragment;
}
