import type {MessageAction, PaymentsCheckedGiftCode} from '@layer';
import type {ChatSetPeerOptions} from '@lib/appImManager';
import showFeatureUnavailableToast from '@components/featureUnavailableToast';

export type ShowPremiumPopupOptions = {
  feature?: PremiumPromoFeatureType,
  gift?: MessageAction.messageActionGiftPremium | PaymentsCheckedGiftCode,
  peerId?: PeerId,
  isOut?: boolean,
  stack?: ChatSetPeerOptions['stack'],
  emojiStatusId?: DocId,
  ref?: string
};

// * the server sells no Premium: a link or an old message that still leads to it says so
export default function showPremiumPopup(_options?: ShowPremiumPopupOptions) {
  return showFeatureUnavailableToast();
}
