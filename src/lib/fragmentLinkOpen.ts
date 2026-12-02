import {toastNew} from '@components/toast';
import {logger} from '@lib/logger';
import {INTERNAL_LINK_TYPE} from '@lib/internalLink';
import internalLinkProcessor from '@lib/internalLinkProcessor';
import appImManager from '@lib/appImManager';
import rootScope from '@lib/rootScope';
import {decodeV1InviteSecret, dispatchDefaultServerFragmentLink, encodeBase64Url, resolvePrivateUsernameV1InviteSecret, restorePrivateUsernameV1InviteSecretForRetry, type FragmentLink} from '@lib/fragmentLink';
import {isPrivateUsernameV1InviteFragment, takePrivateUsernameV1InviteFragment} from '@/pages/privateUsernameInvite';
import {handleSignedInInviteLink, handleSignedInInviteLinks} from '@/pages/privateUsernameInviteFlow';
import appNavigationController from '@components/appNavigationController';
import {toAppMessageId} from '@lib/privatePostLinkIds';

const log = logger('FragmentLinkOpen');

// Unlike `appImManager.openUsername`, an unexpected failure reaches the caller so the code stays in the URL for a retry.
async function openUsernameOrThrow(userName: string, lastMsgId?: number) {
  let peer;
  try {
    peer = await rootScope.managers.appUsersManager.resolveUsername(userName);
  } catch(err) {
    const type = (err as {type?: string}).type;
    if(type !== 'USERNAME_NOT_OCCUPIED' && type !== 'USERNAME_INVALID') throw err;
    toastNew({langPackKey: type === 'USERNAME_INVALID' ? 'Alert.UserDoesntExists' : 'NoUsernameFound'});
    return;
  }

  return appImManager.op({peer, lastMsgId});
}

function processFragmentLink(link: FragmentLink, fragment: string) {
  switch(link.type) {
    case 1:
      return openUsernameOrThrow(link.username);
    case 2:
      return openUsernameOrThrow(link.username, toAppMessageId(link.messageId) as number);
    case 3:
      return internalLinkProcessor.processPrivatePostLink({
        _: INTERNAL_LINK_TYPE.PRIVATE_POST,
        channel: link.channelId.toString(),
        post: link.messageId.toString()
      });
    case 4:
      return internalLinkProcessor.processJoinChatLink({
        _: INTERNAL_LINK_TYPE.JOIN_CHAT,
        invite: encodeBase64Url(link.hash)
      }, true);
    case 5: {
      const secret = decodeV1InviteSecret(fragment);
      if(!secret) return;
      return handleSignedInInviteLink(secret, 'v1')
      .catch((error) => {
        log.error('handling v1 invite failed', error);
        toastNew({langPackKey: restorePrivateUsernameV1InviteSecretForRetry(secret) ? 'Teagram.Invite.Retry' : 'Teagram.Invite.RetryUnavailable'});
      });
    }
    case 6:
    case 7:
      return internalLinkProcessor.processStickerSetLink({
        _: link.type === 7 ? INTERNAL_LINK_TYPE.EMOJI_SET : INTERNAL_LINK_TYPE.STICKER_SET,
        set: link.shortName
      });
  }
}

export async function openFragmentLink(fragment: string, isDefaultServer: boolean) {
  return dispatchDefaultServerFragmentLink(fragment, (link) => processFragmentLink(link, fragment), isDefaultServer);
}

// Opens a fragment that arrived through the address bar: a failed target leaves its code in the URL for a retry.
export async function openFragmentHash(fragment: string, isDefaultServer: boolean) {
  // The chunk is loaded, so the held copy of an invite code is no longer needed.
  if(isPrivateUsernameV1InviteFragment(fragment)) takePrivateUsernameV1InviteFragment();
  try {
    await openFragmentLink(fragment, isDefaultServer);
    if(location.hash === fragment) {
      window.history.replaceState(window.history.state, '', `${location.pathname}${location.search}`);
      appNavigationController.overrideHash('');
    }
  } catch(error) {
    log.error('opening fragment link failed', error);
    if(isPrivateUsernameV1InviteFragment(fragment)) {
      if(!resolvePrivateUsernameV1InviteSecret(fragment)) {
        toastNew({langPackKey: 'Teagram.Invite.RetryUnavailable'});
        return;
      }

      handleSignedInInviteLinks()
      .catch((error) => {
        log.error('handling captured v1 invite failed', error);
        toastNew({langPackKey: 'Teagram.Invite.Retry'});
      });
    } else {
      toastNew({langPackKey: 'Error.AnError'});
    }
  }
}
