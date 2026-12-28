import {toastNew} from '@components/toast';

/** What a link or an old message that leads to something the server does not do shows instead */
export default function showFeatureUnavailableToast() {
  toastNew({langPackKey: 'Teagram.Server.FeatureUnavailable'});
}
