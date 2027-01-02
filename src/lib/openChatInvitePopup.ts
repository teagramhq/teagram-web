import showJoinChatInvitePopup from '@components/popups/joinChatInvite';
import {createPaymentPopup} from '@components/popups/payment';
import {InternalLink} from '@lib/internalLink';
import type {InternalLinkProcessor} from '@lib/internalLinkProcessor';
import type showAddBotToChatPopup from '@components/popups/addBotToChat';
import getBotAddToChatScope from '@appManagers/utils/bots/getBotAddToChatScope';
import parseBotAdminRights from '@appManagers/utils/bots/parseBotAdminRights';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import rootScope from '@lib/rootScope';
import type {ChatInvite, InputInvoice} from '@layer';

export async function openChatInvitePopup(
  link: InternalLink.InternalLinkJoinChat,
  chatInvite: ChatInvite.chatInvite,
  confirmOnly: boolean | undefined,
  onPaid: () => unknown
): Promise<unknown> {
  if(chatInvite.subscription_pricing && !chatInvite.pFlags.can_refulfill_subscription && !confirmOnly) {
    const inputInvoice: InputInvoice = {
      _: 'inputInvoiceChatInviteSubscription',
      hash: link.invite
    };

    const popup = await createPaymentPopup({
      inputInvoice,
      chatInvite,
      noPaymentForm: true
    });

    popup.addEventListener('finish', (result) => {
      if(result === 'paid') {
        onPaid();
      }
    });

    return popup;
  }

  return showJoinChatInvitePopup(link.invite, chatInvite, confirmOnly);
}

/** A `startgroup` or `startchannel` link: it asks where to add the bot */
export function openBotAddToChatLink(
  link: InternalLink.InternalLinkMessage,
  processor: InternalLinkProcessor,
  // * the caller's, which the app's top level holds already
  showAddBotToChat: typeof showAddBotToChatPopup
) {
  const requestedRights = parseBotAdminRights(link.admin);
  const scope = getBotAddToChatScope(link, requestedRights);
  return bindManagersToSession(rootScope.managers).appUsersManager.resolveUsername(link.domain).then(async(peer) => {
    if(peer._ === 'user' && peer.pFlags.bot) {
      await showAddBotToChat({
        botId: peer.id as BotId,
        scope,
        startParam: link.startgroup,
        requestedRights
      });
      return;
    }

    await hotReloadGuard.appImManager.openUsername({userName: link.domain});
  }, (err: ApiError) => {
    processor.showUsernameResolveError(err);
  });
}
