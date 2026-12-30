import type {LangPackLanguage} from '@layer';
import rootScope from '@lib/rootScope';
import {useAppConfig} from '@stores/appState';

// * the Language screen follows the server: the list shows when it offers a language for the web
// * app, the translation switches when it turns translation on

/** A server with no language pack for the web app refuses the question: that is an empty list. */
export const getWebLanguages = (): Promise<LangPackLanguage[]> => {
  return Promise.resolve(rootScope.managers.apiManager.invokeApiCacheable('langpack.getLanguages', {lang_pack: 'web'}))
  .catch((err: {type?: string}): LangPackLanguage[] => {
    if(err.type === 'LANG_PACK_INVALID') return [];
    throw err;
  });
};

export const isTranslationOn = () => useAppConfig()?.translations_manual_enabled === 'enabled';

/** A list that could not be asked for says nothing about the server, so the entry stays. */
export const hasLanguageScreen = async() => {
  return isTranslationOn() || getWebLanguages().then((languages) => !!languages.length, () => true);
};
