import {toastNew} from '@components/toast';
import {INTERNAL_LINK_TYPE} from '@lib/internalLink';
import internalLinkProcessor from '@lib/internalLinkProcessor';
import appImManager from '@lib/appImManager';
import {dispatchDefaultServerFragmentLink, encodeBase64Url, resolvePrivateUsernameV1InviteSecret, restorePrivateUsernameV1InviteSecretForRetry, toHex, type FragmentLink} from '@lib/fragmentLink';
import {isPrivateUsernameV1InviteFragment, takePrivateUsernameV1InviteFragment} from '@/pages/privateUsernameInvite';
import {handleSignedInInviteLink, handleSignedInInviteLinks} from '@/pages/privateUsernameInviteFlow';
import appNavigationController from '@components/appNavigationController';
import {toAppMessageId} from '@lib/privatePostLinkIds';

function processFragmentLink(link: FragmentLink) {
  switch(link.type) {
    case 1:
      return appImManager.openUsername({userName: link.username, propagateErrors: true});
    case 2:
      return appImManager.openUsername({
        userName: link.username,
        lastMsgId: toAppMessageId(link.messageId) as number,
        propagateErrors: true
      });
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
      const secret = toHex(link.secret);
      return handleSignedInInviteLink(secret, 'v1')
      .catch(() => {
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
  return dispatchDefaultServerFragmentLink(fragment, processFragmentLink, isDefaultServer);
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
  } catch{
    if(isPrivateUsernameV1InviteFragment(fragment)) {
      if(!resolvePrivateUsernameV1InviteSecret(fragment)) {
        toastNew({langPackKey: 'Teagram.Invite.RetryUnavailable'});
        return;
      }

      handleSignedInInviteLinks()
      .catch(() => toastNew({langPackKey: 'Teagram.Invite.Retry'}));
    } else {
      toastNew({langPackKey: 'Error.AnError'});
    }
  }
}
