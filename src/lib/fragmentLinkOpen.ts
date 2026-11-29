import {toastNew} from '@components/toast';
import {INTERNAL_LINK_TYPE} from '@lib/internalLink';
import internalLinkProcessor from '@lib/internalLinkProcessor';
import appImManager from '@lib/appImManager';
import {dispatchDefaultServerFragmentLink, encodeBase64Url, toHex, type FragmentLink} from '@lib/fragmentLink';
import {isPrivateUsernameV1InviteFragment} from '@/pages/privateUsernameInvite';
import appNavigationController from '@components/appNavigationController';
import {resolvePrivateUsernameV1InviteSecret, restorePrivateUsernameV1InviteSecretForRetry} from '@/pages/privateUsernameInviteV1';

function processFragmentLink(link: FragmentLink) {
  switch(link.type) {
    case 1:
      return appImManager.openUsername({userName: link.username, propagateErrors: true});
    case 2:
      return appImManager.openUsername({userName: link.username, lastMsgId: Number(link.messageId), propagateErrors: true});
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
      return import('@/pages/privateUsernameInviteFlow')
      .then(({handleSignedInInviteLink}) => handleSignedInInviteLink(secret, 'v1'))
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
  try {
    await openFragmentLink(fragment, isDefaultServer);
    if(location.hash === fragment) {
      window.history.replaceState(window.history.state, '', `${location.pathname}${location.search}`);
      appNavigationController.overrideHash('');
    }
  } catch{
    if(isPrivateUsernameV1InviteFragment(fragment)) {
      toastNew({langPackKey: resolvePrivateUsernameV1InviteSecret(fragment) ? 'Teagram.Invite.Retry' : 'Teagram.Invite.RetryUnavailable'});
    } else {
      toastNew({langPackKey: 'Error.AnError'});
    }
  }
}
