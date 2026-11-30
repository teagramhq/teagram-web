import {capturePrivateUsernameInviteAccountHandoff, isPrivateUsernameInviteAccountHandoffPending} from '@helpers/privateUsernameInviteHandoff';

const INVITE_SECRET_PATTERN = /^[\da-f]{64}$/i;
const V1_INVITE_PREFIX = /^#~[RZ][Q-Za-f]/;
const INVITE_SECRET_SESSION_KEY = 'teagram-invite-secret';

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

const privateInviteHandoffPending = isPrivateUsernameInviteAccountHandoffPending();
const privateInviteHandoff = privateInviteHandoffPending ? capturePrivateUsernameInviteAccountHandoff((secret) => {
  capturedInviteFragment = `#${secret}`;
  (window as any).__teagramPrivateUsernameInvitePending = true;
}) : Promise.resolve(false);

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
