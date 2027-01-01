import {toast, toastNew} from '@components/toast';
import {MAX_ACCOUNTS_FREE, MAX_ACCOUNTS_PREMIUM} from '@lib/accounts/constants';
import AccountController from '@lib/accounts/accountController';
import apiManagerProxy from '@lib/apiManagerProxy';
import {DEFAULT_SERVER_HOST, opensHostlessInvite} from '@config/serverHost';
import {getActiveServerHost, getActiveServerPin, getRuntimeServerId} from '@config/serverContext';
import {resolvePrivateUsernameV1InviteSecret, restorePrivateUsernameV1InviteSecretForRetry, takePrivateUsernameV1InviteFromFragment, takePrivateUsernameV1InviteSecretFromFragment, type InviteSecret} from '@lib/fragmentLink';
import {preparePrivateUsernameInviteAccountHandoff, type PrivateUsernameInviteAccountHandoff} from '@helpers/privateUsernameInviteHandoff';
import {RETRYABLE_INVITE_HANDOFF_TIMEOUT_MS} from '@helpers/capturePrivateUsernameInvite';

import {
  restorePrivateUsernameInviteSecretForRetry,
  restorePrivateUsernameV1InviteFragment,
  takePrivateUsernameInviteSecretFromFragment,
  takePrivateUsernameV1InviteFragment,
  storePrivateUsernameInviteSecretForAccountSwitch
} from '@/pages/privateUsernameInvite';

type InviteSource = 'legacy' | 'v1';

function logInviteError(message: string, error: unknown) {
  console.error(message, error);
}

function isInviteForThisServer(inviteHost: string) {
  if(inviteHost) return inviteHost === getActiveServerHost();
  return getRuntimeServerId() === 'default' || opensHostlessInvite(inviteHost, getActiveServerHost());
}

export function handleSignedInInviteLink(inviteSecret: InviteSecret, source: 'v1', inviteHost?: string): Promise<void>;
export function handleSignedInInviteLink(inviteSecret: string, source?: 'legacy'): Promise<void>;
export async function handleSignedInInviteLink(inviteSecret: string, source: InviteSource = 'legacy', inviteHost?: string) {
  if(source === 'v1' && !isInviteForThisServer(inviteHost)) return;

  const [totalAccounts, hasSomeonePremium] = await Promise.all([
    AccountController.getTotalAccounts(),
    apiManagerProxy.hasSomeonePremium()
  ]);

  const restoreInviteForRetry = () => source === 'v1' ?
    restorePrivateUsernameV1InviteSecretForRetry(inviteSecret as InviteSecret, inviteHost) :
    restorePrivateUsernameInviteSecretForRetry(inviteSecret);
  let handoffRejection: 'server-identity-mismatch' | 'server-identity-unavailable' | 'invite-for-other-server' | undefined;
  const createInviteHandoff = () => {
    const pin = getActiveServerPin();
    return preparePrivateUsernameInviteAccountHandoff(inviteSecret as InviteSecret, window, {
      ...(inviteHost ? {targetHost: inviteHost} : {}),
      timeoutMs: RETRYABLE_INVITE_HANDOFF_TIMEOUT_MS,
      accountProfile: {
        host: getActiveServerHost() || DEFAULT_SERVER_HOST,
        id: getRuntimeServerId(),
        ...(pin ? {pin} : {})
      },
      onIdentityMismatch: () => { handoffRejection = 'server-identity-mismatch'; },
      onInviteForOtherServer: () => { handoffRejection = 'invite-for-other-server'; },
      onTargetUnavailable: () => { handoffRejection = 'server-identity-unavailable'; }
    });
  };
  const showInviteRetryMessage = () => {
    toastNew({langPackKey: restoreInviteForRetry() ? 'Teagram.Invite.Retry' : 'Teagram.Invite.RetryUnavailable'});
  };

  if(
    totalAccounts >= MAX_ACCOUNTS_PREMIUM ||
    (totalAccounts === MAX_ACCOUNTS_FREE && !hasSomeonePremium)
  ) {
    if(!restoreInviteForRetry()) toastNew({langPackKey: 'Teagram.Invite.RetryUnavailable'});
    const {default: showAccountsLimitPopup} = await import('@components/sidebarLeft/accountsLimitPopup');
    showAccountsLimitPopup();
    return;
  }

  const {default: confirmationPopup} = await import('@components/confirmationPopup');
  let inviteHandoff: PrivateUsernameInviteAccountHandoff | undefined;
  try {
    await confirmationPopup({
      titleLangKey: 'Teagram.Invite.AddTitle',
      descriptionLangKey: 'Teagram.Invite.AddText',
      descriptionLangArgs: [getActiveServerHost()],
      button: {langKey: 'Teagram.Invite.AddAccount'},
      onConfirmClick: source === 'v1' ? () => {
        inviteHandoff = createInviteHandoff();
      } : undefined
    });
    while(source === 'v1' && !inviteHandoff) {
      await confirmationPopup({
        titleLangKey: 'Teagram.Invite.AddTitle',
        descriptionLangKey: 'Teagram.Invite.PopupBlocked',
        descriptionLangArgs: [getActiveServerHost()],
        button: {langKey: 'Teagram.Invite.AddAccount'},
        onConfirmClick: () => {
          inviteHandoff = createInviteHandoff();
        }
      });
    }
  } catch(error) {
    logInviteError('confirming private username invite failed', error);
    inviteHandoff?.cancel();
    if(!restoreInviteForRetry()) toastNew({langPackKey: 'Teagram.Invite.RetryUnavailable'});
    return;
  }

  if(source === 'v1' && !inviteHandoff) {
    showInviteRetryMessage();
    return;
  }
  if(source === 'legacy' && !storePrivateUsernameInviteSecretForAccountSwitch(inviteSecret)) {
    showInviteRetryMessage();
    return;
  }

  let result: 'added' | 'limit' | 'max' | 'handoff-failed' | 'failed';
  try {
    const {default: appSidebarLeft} = await import('@components/sidebarLeft');
    result = await appSidebarLeft.addAccount(undefined, source === 'legacy', undefined, inviteHandoff);
  } catch(error) {
    inviteHandoff?.cancel();
    throw error;
  }
  if(result !== 'added') {
    if(source === 'v1') {
      if(handoffRejection === 'server-identity-mismatch') {
        toast('The server identity changed. The invite was discarded for your safety.');
      } else if(handoffRejection === 'server-identity-unavailable') {
        toastNew({langPackKey: 'Teagram.Registration.InviteHostMismatch', langPackArguments: [inviteHost || DEFAULT_SERVER_HOST]});
      } else if(handoffRejection === 'invite-for-other-server') {
        toastNew({langPackKey: 'Teagram.Registration.InviteHostMismatch', langPackArguments: [inviteHost || DEFAULT_SERVER_HOST]});
      } else {
        const retryStored = restorePrivateUsernameV1InviteSecretForRetry(inviteSecret as InviteSecret, inviteHost);
        toastNew({langPackKey: retryStored ? 'Teagram.Invite.Retry' : 'Teagram.Invite.RetryUnavailable'});
      }
    } else if(result === 'max') {
      const retryStored = restoreInviteForRetry();
      toastNew({langPackKey: retryStored ? 'Error.AnError' : 'Teagram.Invite.RetryUnavailable'});
    } else {
      showInviteRetryMessage();
    }
  }
}

export async function handleSignedInInviteLinks(legacySecret?: string, v1Fragment?: string) {
  if(v1Fragment) resolvePrivateUsernameV1InviteSecret(v1Fragment);
  let invite = takePrivateUsernameV1InviteFromFragment();
  if(!invite) {
    const secret = takePrivateUsernameV1InviteSecretFromFragment();
    if(secret) invite = {secret};
  }
  if(invite) {
    if(!isInviteForThisServer(invite.host)) return;
    await handleSignedInInviteLink(invite.secret, 'v1', invite.host).catch((error) => {
      logInviteError('handling signed-in invite link failed', error);
      toastNew({langPackKey: restorePrivateUsernameV1InviteSecretForRetry(invite!.secret, invite!.host) ? 'Teagram.Invite.Retry' : 'Teagram.Invite.RetryUnavailable'});
    });
  } else if(legacySecret) {
    await handleSignedInInviteLink(legacySecret).catch((error) => {
      logInviteError('handling signed-in invite link failed', error);
      toastNew({langPackKey: restorePrivateUsernameInviteSecretForRetry(legacySecret) ? 'Teagram.Invite.Retry' : 'Teagram.Invite.RetryUnavailable'});
    });
  }
}

export async function handleCapturedSignedInInviteLinks(capturedV1InviteFragment?: string) {
  const v1InviteFragment = capturedV1InviteFragment || takePrivateUsernameV1InviteFragment();
  const inviteSecret = takePrivateUsernameInviteSecretFromFragment();

  try {
    await handleSignedInInviteLinks(inviteSecret, v1InviteFragment);
  } catch(error) {
    logInviteError('handling captured private username invite failed', error);
    if(v1InviteFragment) {
      restorePrivateUsernameV1InviteFragment(v1InviteFragment);
      toastNew({langPackKey: 'Teagram.Invite.Retry'});
    } else if(inviteSecret) {
      toastNew({langPackKey: restorePrivateUsernameInviteSecretForRetry(inviteSecret) ? 'Teagram.Invite.Retry' : 'Teagram.Invite.RetryUnavailable'});
    } else {
      toastNew({langPackKey: 'Error.AnError'});
    }
  }
}
