import {toast} from '@components/toast';
import wordString from '@components/popups/wordString';

/** What a link or an old message that leads to something the server does not do shows instead */
export default async function showFeatureUnavailableToast() {
  // * from the bundled pack where the cached one is older than this string, and spelled out too: with
  // * no wording loaded the toast would show the key
  toast(await wordString('Teagram.Server.FeatureUnavailable') ?? 'This feature isn\'t available on this server.');
}
