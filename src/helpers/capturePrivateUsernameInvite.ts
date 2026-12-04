export const INVITE_SECRET_PATTERN = /^[\da-f]{64}$/i;
// Version 1, type 5 (invite), with or without a host: the first two code characters.
export const V1_INVITE_PREFIX = /^#~[RZ][Q-Za-f]/;
export const INVITE_SECRET_SESSION_KEY = 'teagram-invite-secret';
// Must match the transfer name prefix in privateUsernameInviteHandoff, which loads only in a tab opened for a handoff.
const HANDOFF_NAME_PREFIX = 'teagram-v1-invite:';
const CAPTURED_INVITE_KEY = '__teagramCapturedPrivateUsernameInvite';
const CAPTURE_INVITE_HANDLER_KEY = '__teagramCapturePrivateUsernameInviteFragment';
const HISTORY_CAPTURE_INSTALLED_KEY = '__teagramPrivateUsernameInviteHistoryCaptureInstalled';

const runtime = window as any;
const historyRuntime = history as any;
let capturedInviteFragment: string | undefined = runtime[CAPTURED_INVITE_KEY];
const capturedInviteFragmentListeners = new Set<(fragment: string) => void>();

function storeCapturedInviteFragment(fragment: string) {
  if(!V1_INVITE_PREFIX.test(fragment)) return false;

  capturedInviteFragment = fragment;
  runtime[CAPTURED_INVITE_KEY] = fragment;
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
  runtime[CAPTURED_INVITE_KEY] = fragment;
}

runtime[CAPTURE_INVITE_HANDLER_KEY] = storeCapturedInviteFragment;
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
      runtime[CAPTURE_INVITE_HANDLER_KEY]?.(fragment);
      return;
    }

    nativeMethod(state, unused, destination.href);
    runtime[CAPTURE_INVITE_HANDLER_KEY]?.(fragment);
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
    runtime[CAPTURE_INVITE_HANDLER_KEY]?.(currentFragment);
  };
  window.addEventListener('hashchange', captureCurrentFragment);
  window.addEventListener('popstate', captureCurrentFragment);
  historyRuntime[HISTORY_CAPTURE_INSTALLED_KEY] = true;
}

const privateInviteHandoffPending = window.name.startsWith(HANDOFF_NAME_PREFIX);
export const privateInviteHandoff = privateInviteHandoffPending ?
  import('@helpers/privateUsernameInviteHandoff')
  .then(({capturePrivateUsernameInviteAccountHandoff}) => capturePrivateUsernameInviteAccountHandoff((fragment) => {
    capturedInviteFragment = fragment;
    runtime[CAPTURED_INVITE_KEY] = fragment;
    runtime.__teagramPrivateUsernameInvitePending = true;
    capturedInviteFragmentListeners.forEach((listener) => listener(fragment));
  }))
  .catch(() => false) :
  Promise.resolve(false);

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
    runtime[CAPTURED_INVITE_KEY] = undefined;
    delete runtime.__teagramPrivateUsernameInvitePending;
  }
  return fragment;
}
