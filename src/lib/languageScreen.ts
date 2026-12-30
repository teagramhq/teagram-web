import rootScope from '@lib/rootScope';
import {useAppConfig} from '@stores/appState';

// * the Language screen follows the server: the list shows when it offers a language for the web
// * app, the translation switches when it turns translation on

export const getWebLanguages = () => rootScope.managers.apiManager.invokeApiCacheable('langpack.getLanguages', {lang_pack: 'web'});

export const isTranslationOn = () => useAppConfig()?.translations_manual_enabled === 'enabled';

/** A list that could not be asked for says nothing about the server, so the entry stays. */
export const hasLanguageScreen = async() => {
  return isTranslationOn() || getWebLanguages().then((languages) => !!languages.length, () => true);
};
