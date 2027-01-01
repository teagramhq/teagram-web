import {CURRENT_ACCOUNT_QUERY_PARAM} from '@lib/accounts/constants';

export const INVITE_SECRET_PATTERN = /^[\da-f]{64}$/i;
// Version 1, type 5 (invite), with or without a host: the first two code characters.
export const V1_INVITE_PREFIX = /^#~[RZ][Q-Za-f]/;
export const INVITE_SECRET_SESSION_KEY = 'teagram-invite-secret';
export const PRIVATE_USERNAME_INVITE_HANDOFF_NAME_PREFIX = 'teagram-v1-invite:';
export const HANDOFF_TRANSFER_ID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
// How long the sender of an invite keeps it for a tab that can offer "Try again". The tab closes after that
export const RETRYABLE_INVITE_HANDOFF_TIMEOUT_MS = 300_000;

// * a slot reserved for an invite the tab carries: a stored invite of the account switch from the start, a handoff
// * once accepted (its window name is cleared on the way, so the name alone no longer says it)
let inviteSlotReserved = false;

export function reserveInviteSlot() {
  inviteSlotReserved = true;
}

/**
 * Whether this tab carries a private username invite for a slot the URL names, the first one included: the
 * slot is reserved for that sign-in, so the empty first slot does not send the tab on to the accounts after it.
 */
export function isInviteReservedSlot(href = window.location.href, name = window.name) {
  return (inviteSlotReserved || name.startsWith(PRIVATE_USERNAME_INVITE_HANDOFF_NAME_PREFIX)) &&
    new URL(href).searchParams.has(CURRENT_ACCOUNT_QUERY_PARAM);
}

// Answers the sender of the invite handed to this tab, and takes the transfer name off the window, so
// that no later start of it asks that sender again
export function answerPrivateUsernameInviteHandoff(
  targetWindow: Window,
  answer: {type: 'invite-secret-rejected' | 'invite-secret-superseded', reason?: string}
) {
  const transferName = targetWindow.name;
  if(!transferName.startsWith(PRIVATE_USERNAME_INVITE_HANDOFF_NAME_PREFIX)) return false;
  const transferId = transferName.slice(PRIVATE_USERNAME_INVITE_HANDOFF_NAME_PREFIX.length);
  const opener = targetWindow.opener;
  targetWindow.name = '';
  if(!HANDOFF_TRANSFER_ID_PATTERN.test(transferId) || !opener) return false;
  try {
    opener.postMessage({...answer, transferId}, targetWindow.location.origin);
  } catch(error) {
    console.error('Could not answer the invite handoff', error);
    return false;
  }
  return true;
}

// The invite the sender still holds is older than a link opened in this tab: the sender drops it. At
// once, with no chunk to wait for, as a reload may come next
export function discardPrivateUsernameInviteHandoff() {
  // none left to drop, as after a rejection: a slot kept for it would stand empty
  if(!window.name.startsWith(PRIVATE_USERNAME_INVITE_HANDOFF_NAME_PREFIX)) return false;
  // the slot stays reserved for the newer link, though the window name that said so goes
  reserveInviteSlot();
  return answerPrivateUsernameInviteHandoff(window, {type: 'invite-secret-superseded'});
}

const HISTORY_CAPTURE_INSTALLED_KEY = '__teagramPrivateUsernameInviteHistoryCaptureInstalled';

export type PrivateUsernameInviteAccountProfileContext = {
  host: string,
  id: string,
  pin?: {host: string, endpoint: string, dc_id: number, key_fingerprint: string}
};

const runtime = window as any;
const historyRuntime = history as any;
let capturedInviteFragment: string | undefined;
// tells one capture from another without keeping its code
let captureCount = 0;
// the capture on its way to another server: still held for that, and not for the app that loads here
let elsewhereCapture: number;
// the capture whose server is still being read from it: no app takes it until that is known
let reservation: {capture: number};
const releasedInviteListeners = new Set<(fragment: string) => void>();
const capturedInviteFragmentListeners = new Set<(fragment: string) => void>();

export function capturePrivateUsernameInviteFragment(fragment: string) {
  if(!V1_INVITE_PREFIX.test(fragment)) return false;

  capturedInviteFragment = fragment;
  captureCount++;
  runtime.__teagramPrivateUsernameInvitePending = true;
  capturedInviteFragmentListeners.forEach((listener) => listener(fragment));
  return true;
}

const fragment = location.hash;
const hasInviteFragment = INVITE_SECRET_PATTERN.test(fragment.slice(1)) || V1_INVITE_PREFIX.test(fragment);
let hasStoredInviteSecret = false;
try {
  hasStoredInviteSecret = INVITE_SECRET_PATTERN.test(sessionStorage.getItem(INVITE_SECRET_SESSION_KEY) as string);
} catch(err) {}
inviteSlotReserved = hasStoredInviteSecret;

if(hasInviteFragment) {
  history.replaceState(history.state, '', location.href.slice(0, -fragment.length));
  capturedInviteFragment = fragment;
  captureCount++;
}

if(!historyRuntime[HISTORY_CAPTURE_INSTALLED_KEY]) {
  type HistoryStateMethod = (state: unknown, unused: string, url?: string | URL | null) => void;
  const nativePushState = history.pushState.bind(history) as HistoryStateMethod;
  const nativeReplaceState = history.replaceState.bind(history) as HistoryStateMethod;

  const updateHistory = (
    nativeMethod: HistoryStateMethod,
    state: unknown,
    unused: string,
    url?: string | URL | null
  ) => {
    const destination = new URL(url == null ? location.href : url.toString(), location.href);
    const fragment = destination.hash;
    if(!V1_INVITE_PREFIX.test(fragment)) {
      nativeMethod(state, unused, url);
      return;
    }

    destination.hash = '';
    if(url == null) {
      nativeMethod(state, unused, url);
      nativeReplaceState(history.state, '', destination.href);
      capturePrivateUsernameInviteFragment(fragment);
      return;
    }

    nativeMethod(state, unused, destination.href);
    capturePrivateUsernameInviteFragment(fragment);
  };

  history.pushState = ((state: unknown, unused: string, url?: string | URL | null) =>
    updateHistory(nativePushState, state, unused, url)) as History['pushState'];
  history.replaceState = ((state: unknown, unused: string, url?: string | URL | null) =>
    updateHistory(nativeReplaceState, state, unused, url)) as History['replaceState'];

  const captureCurrentFragment = () => {
    const currentFragment = location.hash;
    if(!V1_INVITE_PREFIX.test(currentFragment)) return;

    const url = new URL(location.href);
    url.hash = '';
    nativeReplaceState(history.state, '', url.href);
    capturePrivateUsernameInviteFragment(currentFragment);
  };
  window.addEventListener('hashchange', captureCurrentFragment);
  window.addEventListener('popstate', captureCurrentFragment);
  historyRuntime[HISTORY_CAPTURE_INSTALLED_KEY] = true;
}

const privateInviteHandoffPending = window.name.startsWith(PRIVATE_USERNAME_INVITE_HANDOFF_NAME_PREFIX);
const crossServerProfilePending = new URLSearchParams(location.search).get('__tg_cross_server_profile') === '1';

export function clearCapturedPrivateUsernameInvite(fragment: string) {
  if(capturedInviteFragment !== fragment) return false;
  capturedInviteFragment = undefined;
  delete runtime.__teagramPrivateUsernameInvitePending;
  return true;
}

// both copies of an invite: this one, and the one the app's invite module holds once it has loaded
export function dropPrivateUsernameInvite(fragment: string) {
  clearCapturedPrivateUsernameInvite(fragment);
  runtime.__TEAGRAM_CLEAR_PRIVATE_USERNAME_INVITE__?.(fragment);
}

runtime.__TEAGRAM_CLEAR_CAPTURED_PRIVATE_USERNAME_INVITE__ = clearCapturedPrivateUsernameInvite;
runtime.__TEAGRAM_REJECT_PRIVATE_USERNAME_INVITE_HANDOFF__ = (reason?: 'server-identity-mismatch' | 'server-identity-unavailable' | 'invite-for-other-server') =>
  import('@helpers/privateUsernameInviteAccountHandoff')
  .then(({rejectPendingPrivateUsernameInviteHandoff}) => rejectPendingPrivateUsernameInviteHandoff(reason))
  .catch((error) => {
    console.error('could not load private username invite handoff rejection', error);
    return false;
  });

export const privateInviteHandoff = privateInviteHandoffPending && !crossServerProfilePending &&
  !new URLSearchParams(location.search).has('account') ?
  import('@helpers/privateUsernameInviteAccountHandoff')
  .then(({startPrivateUsernameInviteHandoff}) => startPrivateUsernameInviteHandoff())
  .catch((error) => {
    console.error('could not load private username invite handoff', error);
    return false;
  }) : Promise.resolve(false);

if(hasInviteFragment || hasStoredInviteSecret || privateInviteHandoffPending) {
  runtime.__teagramPrivateUsernameInvitePending = true;
}

export function subscribeToCapturedPrivateUsernameInviteFragment(listener: (fragment: string) => void) {
  capturedInviteFragmentListeners.add(listener);
  return () => capturedInviteFragmentListeners.delete(listener);
}

export const getPrivateUsernameInviteCaptureCount = () => captureCount;

export function markPrivateUsernameInviteForElsewhere(fragment: string) {
  if(capturedInviteFragment === fragment) elsewhereCapture = captureCount;
}

export const isPrivateUsernameInviteForElsewhere = (fragment: string) =>
  capturedInviteFragment === fragment && elsewhereCapture === captureCount;

// Answers the release. Only the latest reservation of a capture holds it, so an older read of the
// same one, which was given up, releases nothing. One that a newer link `superseded` goes to no app
export function reservePrivateUsernameInvite(fragment: string) {
  const own = {capture: captureCount};
  if(capturedInviteFragment === fragment) reservation = own;
  return (superseded?: boolean) => {
    if(reservation !== own) return;
    reservation = undefined;
    if(capturedInviteFragment !== fragment || captureCount !== own.capture) return;
    if(!superseded) releasedInviteListeners.forEach((listener) => listener(fragment));
    // one on its way to another server is not the app's either way
    else if(elsewhereCapture !== captureCount) dropPrivateUsernameInvite(fragment);
  };
}

export const isPrivateUsernameInviteReserved = (fragment: string) =>
  capturedInviteFragment === fragment && reservation?.capture === captureCount;

export function subscribeToReleasedPrivateUsernameInvite(listener: (fragment: string) => void) {
  releasedInviteListeners.add(listener);
  return () => releasedInviteListeners.delete(listener);
}

export function getCapturedPrivateUsernameInvite(consume = false) {
  const fragment = capturedInviteFragment;
  if(consume) {
    capturedInviteFragment = undefined;
    delete runtime.__teagramPrivateUsernameInvitePending;
  }
  return fragment;
}
