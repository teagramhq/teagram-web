import {
  DEFAULT_SERVER_HOST,
  PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_CONTEXT_KEY,
  PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_KEY,
  normalizeServerHost
} from '@config/serverHost';

export const INVITE_SECRET_PATTERN = /^[\da-f]{64}$/i;
// Version 1, type 5 (invite), with or without a host: the first two code characters.
export const V1_INVITE_PREFIX = /^#~[RZ][Q-Za-f]/;
export const INVITE_SECRET_SESSION_KEY = 'teagram-invite-secret';
// Must match the transfer name prefix in privateUsernameInviteHandoff, which loads only in a tab opened for a handoff.
const HANDOFF_NAME_PREFIX = 'teagram-v1-invite:';
const HISTORY_CAPTURE_INSTALLED_KEY = '__teagramPrivateUsernameInviteHistoryCaptureInstalled';
const ACCOUNT_PROFILE_TRANSFER_ID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export type PrivateUsernameInviteAccountProfileContext = {
  host: string,
  id: string,
  pin?: {host: string, endpoint: string, dc_id: number, key_fingerprint: string}
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parseAccountProfileContext(value: unknown): PrivateUsernameInviteAccountProfileContext | undefined {
  if(!isRecord(value) || typeof value.host !== 'string' || typeof value.id !== 'string') return;
  let host: string;
  try {
    host = normalizeServerHost(value.host);
  } catch{
    return;
  }
  if(host !== value.host || value.id !== 'default' && !/^custom-[a-f\d]{64}$/i.test(value.id) ||
    value.id !== 'default' && host === DEFAULT_SERVER_HOST) return;

  let pin: PrivateUsernameInviteAccountProfileContext['pin'];
  if(value.pin !== undefined) {
    if(!isRecord(value.pin) || value.pin.host !== host || typeof value.pin.endpoint !== 'string' ||
      value.pin.endpoint.length > 2048 || typeof value.pin.dc_id !== 'number' || !Number.isInteger(value.pin.dc_id) ||
      typeof value.pin.key_fingerprint !== 'string' || !/^[a-f\d]{64}$/i.test(value.pin.key_fingerprint)) return;
    pin = {
      host,
      endpoint: value.pin.endpoint,
      dc_id: value.pin.dc_id,
      key_fingerprint: value.pin.key_fingerprint.toLowerCase()
    };
  }
  if(value.id !== 'default' && !pin) return;

  return {host, id: value.id, ...(pin ? {pin} : {})};
}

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
  reason?: 'server-identity-mismatch' | 'server-identity-unavailable' | 'invite-for-other-server'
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

export function hasPrivateUsernameInviteAccountHandoff() {
  return privateInviteHandoffPending && new URLSearchParams(location.search).has('account');
}

export function takePrivateUsernameInviteAccountProfileContext(): PrivateUsernameInviteAccountProfileContext | undefined {
  if(!hasPrivateUsernameInviteAccountHandoff()) return;

  let stored: string | null;
  try {
    stored = sessionStorage.getItem(PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_KEY);
    sessionStorage.removeItem(PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_KEY);
  } catch{
    return;
  }
  if(!stored || stored.length > 4096) return;

  try {
    const value: unknown = JSON.parse(stored);
    if(!isRecord(value) || typeof value.transferId !== 'string' ||
      !ACCOUNT_PROFILE_TRANSFER_ID_PATTERN.test(value.transferId) ||
      value.transferId !== window.name.slice(HANDOFF_NAME_PREFIX.length)) return;
    return parseAccountProfileContext(value);
  } catch{
    return;
  }
}

export function readPrivateUsernameInviteAccountProfileContext(): PrivateUsernameInviteAccountProfileContext | undefined {
  const account = new URLSearchParams(location.search).get('account');
  if(!account) return;

  let stored: string | null;
  try {
    stored = sessionStorage.getItem(PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_CONTEXT_KEY);
  } catch{
    return;
  }
  if(!stored || stored.length > 4096) return;

  try {
    const value: unknown = JSON.parse(stored);
    if(!isRecord(value) || value.account !== account) return;
    return parseAccountProfileContext(value);
  } catch{
    return;
  }
}

export function storePrivateUsernameInviteAccountProfileContext(profile: PrivateUsernameInviteAccountProfileContext) {
  const account = new URLSearchParams(location.search).get('account');
  const validatedProfile = parseAccountProfileContext(profile);
  if(!account || !validatedProfile) throw new Error('Could not retain the verified invite server for this account tab');
  sessionStorage.setItem(PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_CONTEXT_KEY, JSON.stringify({account, ...validatedProfile}));
}

export function clearCapturedPrivateUsernameInvite(fragment: string) {
  if(capturedInviteFragment !== fragment) return false;
  capturedInviteFragment = undefined;
  delete runtime.__teagramPrivateUsernameInvitePending;
  return true;
}

runtime.__TEAGRAM_CLEAR_CAPTURED_PRIVATE_USERNAME_INVITE__ = clearCapturedPrivateUsernameInvite;
runtime.__TEAGRAM_REJECT_PRIVATE_USERNAME_INVITE_HANDOFF__ = (reason?: 'server-identity-mismatch' | 'server-identity-unavailable' | 'invite-for-other-server') =>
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
