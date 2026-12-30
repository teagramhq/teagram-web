import type {LangPackLanguage} from '@layer';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import rootScope from '@lib/rootScope';
import {useAppConfig} from '@stores/appState';

// * the Language screen follows the server: the list shows when it offers a language for the web
// * app, the translation switches when it turns translation on

/** A server with no language pack for the web app refuses the question: that is an empty list. */
export const getWebLanguages = (): Promise<LangPackLanguage[]> => {
  const managers = bindManagersToSession(rootScope.managers);
  return Promise.resolve(managers.apiManager.invokeApiCacheable('langpack.getLanguages', {lang_pack: 'web'}))
  .catch(async(err: {type?: string}): Promise<LangPackLanguage[]> => {
    if(err.type === 'LANG_PACK_INVALID') return [];
    // * the cache keeps a refused request: forget it, so that the next one asks again
    await managers.apiManager.clearCache('langpack.getLanguages');
    throw err;
  });
};

export const isTranslationOn = () => useAppConfig()?.translations_manual_enabled === 'enabled';

/** The switch for translating whole chats, a part of the translation switches */
export const isChatTranslationOn = () => isTranslationOn() && useAppConfig()?.translations_auto_enabled === 'enabled';

/** A list that could not be asked for says nothing about the server, so the entry stays. */
export const hasLanguageScreen = async() => {
  return isTranslationOn() || getWebLanguages().then((languages) => !!languages.length, () => true);
};
