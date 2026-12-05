export const INVITE_SECRET_PATTERN = /^[\da-f]{64}$/i;
// Version 1, type 5 (invite), with or without a host: the first two code characters.
export const V1_INVITE_PREFIX = /^#~[RZ][Q-Za-f]/;
export const INVITE_SECRET_SESSION_KEY = 'teagram-invite-secret';
// Must match the transfer name prefix in privateUsernameInviteHandoff, which loads only in a tab opened for a handoff.
const HANDOFF_NAME_PREFIX = 'teagram-v1-invite:';
const HISTORY_CAPTURE_INSTALLED_KEY = '__teagramPrivateUsernameInviteHistoryCaptureInstalled';

async function logHandoffError(message: string, error: unknown) {
  try {
    const {logger} = await import('@lib/logger');
    logger('BOOT').error(message, error);
  } catch(loggerError) {
    console.error(message, error, loggerError);
  }
}

const runtime = window as any;
const historyRuntime = history as any;
let capturedInviteFragment: string | undefined;
const capturedInviteFragmentListeners = new Set<(fragment: string) => void>();

function storeCapturedInviteFragment(fragment: string) {
  if(!V1_INVITE_PREFIX.test(fragment)) return false;

  capturedInviteFragment = fragment;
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

if(hasInviteFragment) {
  history.replaceState(history.state, '', location.href.slice(0, -fragment.length));
  capturedInviteFragment = fragment;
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
      storeCapturedInviteFragment(fragment);
      return;
    }

    nativeMethod(state, unused, destination.href);
    storeCapturedInviteFragment(fragment);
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
    storeCapturedInviteFragment(currentFragment);
  };
  window.addEventListener('hashchange', captureCurrentFragment);
  window.addEventListener('popstate', captureCurrentFragment);
  historyRuntime[HISTORY_CAPTURE_INSTALLED_KEY] = true;
}

const privateInviteHandoffPending = window.name.startsWith(HANDOFF_NAME_PREFIX);
const crossServerProfilePending = new URLSearchParams(location.search).get('__tg_cross_server_profile') === '1';

const receiveHandoffFragment = (fragment: string) => {
    capturedInviteFragment = fragment;
    runtime.__teagramPrivateUsernameInvitePending = true;
    capturedInviteFragmentListeners.forEach((listener) => listener(fragment));
};

export async function startPrivateUsernameInviteHandoff() {
  if(!privateInviteHandoffPending) return false;
  try {
    const {capturePrivateUsernameInviteAccountHandoff} = await import('@helpers/privateUsernameInviteHandoff');
    const activeHost = (runtime as {__TEAGRAM_ACTIVE_SERVER_HOST__?: string}).__TEAGRAM_ACTIVE_SERVER_HOST__;
    return await capturePrivateUsernameInviteAccountHandoff(receiveHandoffFragment, window, activeHost);
  } catch(error) {
    await logHandoffError('could not start private username invite handoff', error);
    return false;
  }
}

export async function rejectPendingPrivateUsernameInviteHandoff(
  reason?: 'server-identity-mismatch' | 'server-identity-unavailable'
) {
  try {
    const {rejectPrivateUsernameInviteAccountHandoff} = await import('@helpers/privateUsernameInviteHandoff');
    return rejectPrivateUsernameInviteAccountHandoff(window, reason);
  } catch(error) {
    await logHandoffError('could not reject pending private username invite handoff', error);
    return false;
  }
}

export function hasDeferredPrivateUsernameInviteAccountHandoff() {
  return privateInviteHandoffPending && !crossServerProfilePending &&
    new URLSearchParams(location.search).has('account');
}

export function clearCapturedPrivateUsernameInvite(fragment: string) {
  if(capturedInviteFragment !== fragment) return false;
  capturedInviteFragment = undefined;
  delete runtime.__teagramPrivateUsernameInvitePending;
  return true;
}

runtime.__TEAGRAM_CLEAR_CAPTURED_PRIVATE_USERNAME_INVITE__ = clearCapturedPrivateUsernameInvite;
runtime.__TEAGRAM_REJECT_PRIVATE_USERNAME_INVITE_HANDOFF__ = (reason?: 'server-identity-mismatch' | 'server-identity-unavailable') =>
  rejectPendingPrivateUsernameInviteHandoff(reason);

export const privateInviteHandoff = privateInviteHandoffPending && !crossServerProfilePending &&
  !new URLSearchParams(location.search).has('account') ?
  startPrivateUsernameInviteHandoff() : Promise.resolve(false);

if(hasInviteFragment || hasStoredInviteSecret || privateInviteHandoffPending) {
  runtime.__teagramPrivateUsernameInvitePending = true;
}

export function subscribeToCapturedPrivateUsernameInviteFragment(listener: (fragment: string) => void) {
  capturedInviteFragmentListeners.add(listener);
  return () => capturedInviteFragmentListeners.delete(listener);
}

export function getCapturedPrivateUsernameInvite(consume = false) {
  const fragment = capturedInviteFragment;
  if(consume) {
    capturedInviteFragment = undefined;
    delete runtime.__teagramPrivateUsernameInvitePending;
  }
  return fragment;
}
