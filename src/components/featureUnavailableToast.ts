import {toastNew} from '@components/toast';
import wordString from '@components/popups/wordString';

/** What a link or an old message that leads to something the server does not do shows instead */
export default async function showFeatureUnavailableToast() {
  // * loaded first: a cached language pack older than this string would show its key
  await wordString('Teagram.Server.FeatureUnavailable');
  toastNew({langPackKey: 'Teagram.Server.FeatureUnavailable'});
}
