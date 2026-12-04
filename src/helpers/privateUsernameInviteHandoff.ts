import {createFragmentLink, decodeFragmentLink, encodeFragmentLink, fromHex, type InviteSecret} from '@/lib/fragmentLink';

const INVITE_SECRET_PATTERN = /^[\da-f]{64}$/i;
const TRANSFER_NAME_PREFIX = 'teagram-v1-invite:';
const TRANSFER_ID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const TRANSFER_TIMEOUT_MS = 15_000;

type InviteHandoffMessage = {
  type: 'invite-secret-ready' | 'invite-secret' | 'invite-secret-received',
  transferId: string,
  fragment?: string
};

export type PrivateUsernameInviteAccountHandoff = {
  transferTo: (url: URL) => Promise<boolean>,
  cancel: () => void
};

export function preparePrivateUsernameInviteAccountHandoff(
  inviteSecret: InviteSecret,
  sourceWindow: Window = window
): PrivateUsernameInviteAccountHandoff | undefined {
  if(!INVITE_SECRET_PATTERN.test(inviteSecret)) return;

  const transferId = crypto.randomUUID();
  const transferName = `${TRANSFER_NAME_PREFIX}${transferId}`;
  const targetOrigin = sourceWindow.location.origin;
  let targetWindow: WindowProxy | null = null;
  let fragment: string | undefined = encodeFragmentLink(createFragmentLink({type: 5, secret: fromHex(inviteSecret.toLowerCase())}));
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
  };

  sourceWindow.addEventListener('message', onMessage);
  try {
    targetWindow = sourceWindow.open('about:blank', transferName);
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
      timeoutId = sourceWindow.setTimeout(() => finish(false), TRANSFER_TIMEOUT_MS);
      try {
        targetWindow.location.replace(url.href);
      } catch{
        try {
          targetWindow.close();
        } catch{}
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
  targetWindow: Window = window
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
