import PopupElement from '@components/popups';
import PopupJoinChatInvite from '@components/popups/joinChatInvite';
import PopupPayment from '@components/popups/payment';
import {InternalLink} from '@lib/internalLink';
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

    const popup = await PopupPayment.create({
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

  return PopupElement.createPopup(PopupJoinChatInvite, link.invite, chatInvite, confirmOnly);
}
