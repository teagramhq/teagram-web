import {createSignal} from 'solid-js';
import {ChatFull} from '@layer';
import confirmationPopup from '@components/confirmationPopup';
import {toastNew} from '@components/toast';
import ListenerSetter from '@helpers/listenerSetter';
import noop from '@helpers/noop';
import type {AppManagers} from '@lib/managers';
import rootScope from '@lib/rootScope';

/**
 * The invite link a screen shows, and its revocation.
 * `makingPrivate`: see `appProfileManager.getChatInviteLink`
 */
export default function createChatInviteLink({chatId, managers, listenerSetter, makingPrivate}: {
  chatId: ChatId,
  managers: AppManagers,
  listenerSetter: ListenerSetter,
  makingPrivate?: boolean
}) {
  const [link, setLink] = createSignal<string>();
  const [olderLink, setOlderLink] = createSignal<string>();
  const [revoking, setRevoking] = createSignal(false);
  // * before the server's answer the cache may hold a link it no longer has
  let answered = false;

  listenerSetter.add(rootScope)('chat_full_update', (updatedChatId) => {
    if(updatedChatId !== chatId || !answered) return;

    managers.appProfileManager.getCachedFullChat(chatId).then((chatFull) => {
      // * nothing cached means unknown, not that the chat has no link
      if(!chatFull) return;
      const invite = (chatFull as ChatFull.channelFull).exported_invite;
      setLink(invite?._ === 'chatInviteExported' ? invite.link : undefined);
    });
  });

  const load = () => {
    managers.appProfileManager.getChatInviteLink(chatId, makingPrivate).then((newLink) => {
      answered = true;
      setLink(newLink);
    }, noop);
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
    .catch((): undefined => undefined);
    setRevoking(false);

    if(result) {
      setOlderLink(result.created === false ? result.link : undefined);
      setLink(result.link);
    }

    if(!result || result.failed) {
      toastNew({langPackKey: 'Error.AnError'});
    }
  };

  return {
    link,
    // * a link from before, that the last revocation brought up
    isOlder: () => !!link() && link() === olderLink(),
    revoking,
    load,
    revoke
  };
}
