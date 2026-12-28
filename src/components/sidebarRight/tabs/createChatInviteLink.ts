import {createSignal} from 'solid-js';
import {ChatFull} from '@layer';
import confirmationPopup from '@components/confirmationPopup';
import {toastNew} from '@components/toast';
import ListenerSetter from '@helpers/listenerSetter';
import {logger} from '@lib/logger';
import type {AppManagers} from '@lib/managers';
import rootScope from '@lib/rootScope';

const log = logger('INVITE-LINK');

/**
 * The invite link a screen shows, and its revocation.
 */
export default function createChatInviteLink({chatId, managers, listenerSetter}: {
  chatId: ChatId,
  managers: AppManagers,
  listenerSetter: ListenerSetter
}) {
  const [link, setLink] = createSignal<string>();
  const [olderLink, setOlderLink] = createSignal<string>();
  const [revoking, setRevoking] = createSignal(false);
  // * before the server's answer the cache may hold a link it no longer has
  let answered = false;
  // * a public chat gets a link only once its admin has picked Private, see `getChatInviteLink`
  let makingPrivate = false;

  // * both screens can be open, and the one that did not revoke shows the older link too
  listenerSetter.add(rootScope)('chat_invite_link_revoked', (revocation) => {
    if(revocation.chatId === chatId) setOlderLink(revocation.olderLink);
  });

  // * a link the server has just made is its answer, whether or not the request was still waited for
  listenerSetter.add(rootScope)('chat_invite_link_exported', (made) => {
    if(made.chatId !== chatId) return;
    answered = true;
    setLink(made.link);
  });

  listenerSetter.add(rootScope)('chat_full_update', (updatedChatId) => {
    if(updatedChatId !== chatId || !answered) return;

    managers.appProfileManager.getCachedFullChat(chatId).then((chatFull) => {
      // * nothing cached means unknown, not that the chat has no link
      if(!chatFull) return;
      const invite = (chatFull as ChatFull.channelFull).exported_invite;
      setLink(invite?._ === 'chatInviteExported' ? invite.link : undefined);
    }).catch((error: ApiError) => {
      // * the type or name only, here and below: no invite link is logged
      log.error('invite link not followed', error?.type ?? error?.name);
    });
  });

  const load = () => {
    managers.appProfileManager.getChatInviteLink(chatId, makingPrivate).then((newLink) => {
      answered = true;
      setLink(newLink);
    }, (error: ApiError) => {
      log.error('invite link not loaded', error?.type ?? error?.name);
      toastNew({langPackKey: 'Error.AnError'});
    });
  };

  const revoke = async() => {
    const shown = link();
    if(!shown) return;

    try {
      await confirmationPopup({
        titleLangKey: 'RevokeLink',
        descriptionLangKey: 'RevokeAlert',
        button: {
          langKey: 'RevokeButton',
          isDanger: true
        }
      });
    } catch{
      return;
    }

    setRevoking(true);
    const result = await managers.appProfileManager.revokeChatInviteLink(chatId, shown, makingPrivate)
    .catch((error: ApiError): undefined => {
      log.error('invite link not revoked', error?.type ?? error?.name);
    });
    setRevoking(false);

    switch(result?.kind) {
      case 'existing':
        rootScope.dispatchEventSingle('chat_invite_link_revoked', {chatId, olderLink: result.link});
        setLink(result.link);
        break;
      case 'created':
      case 'none':
        rootScope.dispatchEventSingle('chat_invite_link_revoked', {chatId, olderLink: undefined});
        setLink(result.kind === 'created' ? result.link : undefined);
        break;
      case 'failed':
        setLink(undefined);
        toastNew({langPackKey: 'Teagram.InviteLink.RevokedNoNew'});
        break;
      default:
        toastNew({langPackKey: 'Error.AnError'});
    }
  };

  return {
    link,
    // * a link from before, that the last revocation brought up
    isOlder: () => !!link() && link() === olderLink(),
    revoking,
    // * whether or not a link shows: a revocation then replaces it on a chat still read as public
    pickPrivate: () => {
      makingPrivate = true;
    },
    load,
    revoke
  };
}
