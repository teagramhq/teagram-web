import {createFragmentLink, decodeFragmentLink, encodeFragmentLink, fromHex, type InviteSecret} from '@/lib/fragmentLink';
import {
  CROSS_SERVER_PROFILE_CONTEXT_KEY,
  DEFAULT_SERVER_HOST,
  PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_KEY
} from '@config/serverHost';

const INVITE_SECRET_PATTERN = /^[\da-f]{64}$/i;
const TRANSFER_NAME_PREFIX = 'teagram-v1-invite:';
const TRANSFER_ID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const TRANSFER_TIMEOUT_MS = 15_000;

type InviteHandoffMessage = {
  type: 'invite-secret-ready' | 'invite-secret' | 'invite-secret-received' | 'invite-secret-rejected' | 'invite-secret-superseded',
  transferId: string,
  reason?: 'server-identity-mismatch' | 'server-identity-unavailable' | 'invite-for-other-server',
  fragment?: string
};

export type PrivateUsernameInviteAccountHandoff = {
  transferTo: (url: URL) => Promise<boolean>,
  cancel: () => void
};

export type PrivateUsernameInviteAccountProfile = {
  host: string,
  id: string,
  pin?: {host: string, endpoint: string, dc_id: number, key_fingerprint: string}
};

type PrivateUsernameInviteAccountHandoffOptions = {
  targetWindow?: WindowProxy,
  targetHost?: string,
  accountProfile?: PrivateUsernameInviteAccountProfile,
  timeoutMs?: number,
  onIdentityMismatch?: () => void,
  onInviteForOtherServer?: () => void,
  onTargetUnavailable?: () => void
};

export function preparePrivateUsernameInviteAccountHandoff(
  inviteSecret: InviteSecret,
  sourceWindow: Window = window,
  options: PrivateUsernameInviteAccountHandoffOptions = {}
): PrivateUsernameInviteAccountHandoff | undefined {
  if(!INVITE_SECRET_PATTERN.test(inviteSecret)) return;

  const transferId = crypto.randomUUID();
  const transferName = `${TRANSFER_NAME_PREFIX}${transferId}`;
  const targetOrigin = sourceWindow.location.origin;
  let targetWindow: WindowProxy | null = options.targetWindow || null;
  let fragment: string | undefined = encodeFragmentLink(createFragmentLink({
    type: 5,
    ...(options.targetHost ? {host: options.targetHost} : {}),
    secret: fromHex(inviteSecret.toLowerCase())
  }));
  let secretSent = false;
  let completed = false;
  let timeoutId: number | undefined;
  let resolveTransfer: (transferred: boolean) => void;
  const transferPromise = new Promise<boolean>((resolve) => {
    resolveTransfer = resolve;
  });

  const finish = (transferred: boolean) => {
    if(completed) return;
    completed = true;
    sourceWindow.removeEventListener('message', onMessage);
    if(timeoutId !== undefined) sourceWindow.clearTimeout(timeoutId);
    fragment = undefined;
    resolveTransfer(transferred);
  };

  const onMessage = (event: MessageEvent<InviteHandoffMessage>) => {
    if(event.origin !== targetOrigin || event.source !== targetWindow || event.data?.transferId !== transferId) return;

    if(event.data.type === 'invite-secret-ready' && !secretSent && fragment) {
      try {
        targetWindow.postMessage({type: 'invite-secret', transferId, fragment} satisfies InviteHandoffMessage, targetOrigin);
        fragment = undefined;
        secretSent = true;
      } catch{
        finish(false);
      }
      return;
    }

    if(event.data.type === 'invite-secret-received' && secretSent) finish(true);
    // a newer link took its place in the target: it is done with here, and that tab stays open
    if(event.data.type === 'invite-secret-superseded') finish(true);
    if(event.data.type === 'invite-secret-rejected') {
      try {
        if(event.data.reason === 'server-identity-mismatch') options.onIdentityMismatch?.();
        if(event.data.reason === 'invite-for-other-server') options.onInviteForOtherServer?.();
        if(event.data.reason === 'server-identity-unavailable') options.onTargetUnavailable?.();
      } finally {
        finish(false);
      }
    }
  };

  sourceWindow.addEventListener('message', onMessage);
  try {
    targetWindow = targetWindow || sourceWindow.open('about:blank', transferName);
    if(targetWindow) targetWindow.name = transferName;
  } catch{
    finish(false);
    return;
  }
  if(!targetWindow) {
    finish(false);
    return;
  }

  return {
    transferTo(url) {
      if(completed || !targetWindow) return Promise.resolve(false);
      if(url.origin !== targetOrigin) {
        finish(false);
        return Promise.resolve(false);
      }
      timeoutId = sourceWindow.setTimeout(() => finish(false), options.timeoutMs ?? TRANSFER_TIMEOUT_MS);
      try {
        if(url.searchParams.has('account') && options.accountProfile) {
          targetWindow.sessionStorage.removeItem(CROSS_SERVER_PROFILE_CONTEXT_KEY);
          targetWindow.sessionStorage.setItem(PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_KEY, JSON.stringify({
            transferId,
            ...options.accountProfile
          }));
        }
        targetWindow.location.replace(url.href);
      } catch(error) {
        console.error('could not carry the confirmed server profile into the account tab', error);
        try {
          targetWindow.close();
        } catch(closeError) {
          console.error('could not close the account tab after profile handoff failed', closeError);
        }
        finish(false);
      }
      return transferPromise;
    },
    cancel() {
      try {
        targetWindow?.close();
      } catch{}
      finish(false);
    }
  };
}

export function capturePrivateUsernameInviteAccountHandoff(
  receiveFragment: (fragment: string) => void,
  targetWindow: Window = window,
  expectedHost?: string
) {
  const transferName = targetWindow.name;
  if(!transferName.startsWith(TRANSFER_NAME_PREFIX)) return Promise.resolve(false);

  const transferId = transferName.slice(TRANSFER_NAME_PREFIX.length);
  targetWindow.name = '';
  const opener = targetWindow.opener;
  if(!TRANSFER_ID_PATTERN.test(transferId) || !opener) return Promise.resolve(false);

  const targetOrigin = targetWindow.location.origin;
  let complete: (received: boolean) => void;
  const transferPromise = new Promise<boolean>((resolve) => {
    complete = resolve;
  });

  const finish = (received: boolean) => {
    targetWindow.removeEventListener('message', onMessage);
    targetWindow.clearTimeout(timeoutId);
    complete(received);
  };

  const onMessage = (event: MessageEvent<InviteHandoffMessage>) => {
    const fragment = event.data?.fragment;
    if(
      event.origin !== targetOrigin ||
      event.source !== opener ||
      event.data?.type !== 'invite-secret' ||
      event.data.transferId !== transferId ||
      !fragment
    ) return;

    let invite;
    try {
      invite = decodeFragmentLink(fragment);
    } catch{
      return;
    }
    if(invite.type !== 5) return;
    if(expectedHost && (invite.host ?? DEFAULT_SERVER_HOST) !== expectedHost) {
      try {
        opener.postMessage({
          type: 'invite-secret-rejected',
          reason: 'invite-for-other-server',
          transferId
        } satisfies InviteHandoffMessage, targetOrigin);
      } catch(error) {
        console.error('could not reject an invite from a different server', error);
      } finally {
        targetWindow.name = '';
        finish(false);
      }
      return;
    }

    targetWindow.removeEventListener('message', onMessage);
    targetWindow.clearTimeout(timeoutId);
    receiveFragment(fragment);
    try {
      opener.postMessage({type: 'invite-secret-received', transferId} satisfies InviteHandoffMessage, targetOrigin);
    } finally {
      complete(true);
    }
  };

  const timeoutId = targetWindow.setTimeout(() => finish(false), TRANSFER_TIMEOUT_MS);
  targetWindow.addEventListener('message', onMessage);
  try {
    opener.postMessage({type: 'invite-secret-ready', transferId} satisfies InviteHandoffMessage, targetOrigin);
  } catch{
    finish(false);
  }
  return transferPromise;
}

export function isPrivateUsernameInviteAccountHandoffPending(targetWindow: Window = window) {
  return targetWindow.name.startsWith(TRANSFER_NAME_PREFIX);
}

// takes the transfer name off the window, so that no later start of it asks the sender again
function answerPendingHandoff(targetWindow: Window, answer: Omit<InviteHandoffMessage, 'transferId'>) {
  const transferName = targetWindow.name;
  if(!transferName.startsWith(TRANSFER_NAME_PREFIX)) return false;
  const transferId = transferName.slice(TRANSFER_NAME_PREFIX.length);
  const opener = targetWindow.opener;
  targetWindow.name = '';
  if(!TRANSFER_ID_PATTERN.test(transferId) || !opener) return false;
  try {
    opener.postMessage({...answer, transferId} satisfies InviteHandoffMessage, targetWindow.location.origin);
  } catch{
    return false;
  }
  return true;
}

export function rejectPrivateUsernameInviteAccountHandoff(
  targetWindow: Window = window,
  reason?: 'server-identity-mismatch' | 'server-identity-unavailable' | 'invite-for-other-server'
) {
  return answerPendingHandoff(targetWindow, {type: 'invite-secret-rejected', ...(reason ? {reason} : {})});
}

// The invite the sender still holds is older than a link opened in this tab: the sender drops it
export function discardPrivateUsernameInviteAccountHandoff(targetWindow: Window = window) {
  return answerPendingHandoff(targetWindow, {type: 'invite-secret-superseded'});
}
