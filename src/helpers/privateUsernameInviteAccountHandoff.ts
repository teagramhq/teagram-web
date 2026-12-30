import {
  DEFAULT_SERVER_HOST,
  PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_CONTEXT_KEY,
  PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_KEY,
  normalizeServerHost
} from '@config/serverHost';
import {
  capturePrivateUsernameInviteFragment,
  getPrivateUsernameInviteCaptureCount,
  PRIVATE_USERNAME_INVITE_HANDOFF_NAME_PREFIX,
  reserveInviteSlot
} from '@helpers/capturePrivateUsernameInvite';
import {getReservedInviteAccountProfileRejection} from '@lib/reservedInviteAccountProfile';
import type {PrivateUsernameInviteAccountProfileContext} from '@helpers/capturePrivateUsernameInvite';

export {getReservedInviteAccountProfileRejection};
export type {PrivateUsernameInviteAccountProfileContext};

const ACCOUNT_PROFILE_TRANSFER_ID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const runtime = window as any;
const privateInviteHandoffPending = window.name.startsWith(PRIVATE_USERNAME_INVITE_HANDOFF_NAME_PREFIX);
const crossServerProfilePending = new URLSearchParams(location.search).get('__tg_cross_server_profile') === '1';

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

// `openedLink` tells of a link opened in this tab since it started, an invite or any other
export async function startPrivateUsernameInviteHandoff(openedLink?: () => boolean) {
  if(!privateInviteHandoffPending) return false;
  try {
    const {capturePrivateUsernameInviteAccountHandoff} = await import('@helpers/privateUsernameInviteHandoff');
    const activeHost = (runtime as {__TEAGRAM_ACTIVE_SERVER_HOST__?: string}).__TEAGRAM_ACTIVE_SERVER_HOST__;
    // * an accepted invite keeps its slot reserved from here on: the handoff has cleared the window name it came in with
    return await capturePrivateUsernameInviteAccountHandoff((fragment) => {
      reserveInviteSlot();
      // a link opened in this tab while the sender kept this invite is newer, and this one is left. The
      // handover is still acknowledged: a rejected one has the sender close this tab
      if(!getPrivateUsernameInviteCaptureCount() && !openedLink?.()) capturePrivateUsernameInviteFragment(fragment);
    }, window, activeHost);
  } catch(error) {
    console.error('could not start private username invite handoff', error);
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
    console.error('could not reject pending private username invite handoff', error);
    return false;
  }
}

export async function discardPendingPrivateUsernameInviteHandoff() {
  // * the slot stays reserved for the newer link, though the window name that said so goes
  reserveInviteSlot();
  try {
    const {discardPrivateUsernameInviteAccountHandoff} = await import('@helpers/privateUsernameInviteHandoff');
    return discardPrivateUsernameInviteAccountHandoff(window);
  } catch(error) {
    console.error('could not discard the older private username invite handoff', error);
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
      value.transferId !== window.name.slice(PRIVATE_USERNAME_INVITE_HANDOFF_NAME_PREFIX.length)) return;
    return parseAccountProfileContext(value);
  } catch{
    return;
  }
}

export function readPrivateUsernameInviteAccountProfileContext(): PrivateUsernameInviteAccountProfileContext | undefined {
  let stored: string | null;
  try {
    stored = sessionStorage.getItem(PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_CONTEXT_KEY);
  } catch{
    return;
  }
  if(!stored || stored.length > 4096) return;

  try {
    const value: unknown = JSON.parse(stored);
    if(!isRecord(value)) return;
    return parseAccountProfileContext(value);
  } catch{
    return;
  }
}

export function storePrivateUsernameInviteAccountProfileContext(profile: PrivateUsernameInviteAccountProfileContext) {
  const validatedProfile = parseAccountProfileContext(profile);
  if(!validatedProfile) throw new Error('Could not retain the verified invite server for this account tab');
  sessionStorage.setItem(PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_CONTEXT_KEY, JSON.stringify(validatedProfile));
}
