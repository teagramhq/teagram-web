import type {ChatSetPeerOptions} from '@lib/appImManager';
import showFeatureUnavailableToast from '@components/featureUnavailableToast';

// * the server has no gift codes: a link or an old message that offers one says so
export default function showGiftLinkPopup(_slug: string, _stack?: ChatSetPeerOptions['stack']) {
  return showFeatureUnavailableToast();
}
