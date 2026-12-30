import type {LangPackLanguage} from '@layer';
import noop from '@helpers/noop';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {getAccountSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import rootScope from '@lib/rootScope';
import {useAppConfig} from '@stores/appState';
import {createRoot, createSignal} from 'solid-js';

// * the Language screen follows the server: the list shows when it offers a language for the web
// * app, the translation switches when it turns translation on

// * the latest answer about the list, one for every view that leads to the screen: what a retry on the
// * screen learns has to reach Settings and its search
const [hasWebLanguages, setHasWebLanguages] = createRoot(() => createSignal(false));

/** A server with no language pack for the web app refuses the question: that is an empty list. */
export const getWebLanguages = (): Promise<LangPackLanguage[]> => {
  const managers = bindManagersToSession(rootScope.managers);
  return Promise.resolve(managers.apiManager.invokeApiCacheable('langpack.getLanguages', {lang_pack: 'web'}))
  .catch(async(err: {type?: string}): Promise<LangPackLanguage[]> => {
    if(err.type === 'LANG_PACK_INVALID') return [];
    // * the tab switched accounts meanwhile: nothing was learnt
    if(err.type === 'MIDDLEWARE') throw err;
    // * a list that could not be asked for says nothing about the server, so the entry stays
    setHasWebLanguages(true);
    // * the cache keeps a refused request: forget it, so that the next one asks again
    await managers.apiManager.clearCache('langpack.getLanguages');
    throw err;
  })
  .then((languages) => {
    setHasWebLanguages(!!languages.length);
    return languages;
  });
};

export const isTranslationOn = () => useAppConfig()?.translations_manual_enabled === 'enabled';

/** The switch for translating whole chats, a part of the translation switches */
export const isChatTranslationOn = () => isTranslationOn() && useAppConfig()?.translations_auto_enabled === 'enabled';

/** Whether `key` names a translation control of the screen that the server leaves out */
export const isTranslationControlMissing = (key: string) => {
  if(key === 'ShowTranslateChatButton') return !isChatTranslationOn();
  return ['TranslateMessages', 'ShowTranslateButton', 'DoNotTranslate'].includes(key) && !isTranslationOn();
};

/** For the views that lead to the screen: whether to show the way there, asked as they are set up */
export const useLanguageScreenOffered = () => {
  // * what a failure means for the views is in the signal already, and the screen itself reports it
  getWebLanguages().catch(noop);
  return () => isTranslationOn() || hasWebLanguages();
};

/**
 * Runs `then` with whether the screen has anything to show, for a way to it that has to ask first.
 * Nothing runs once the tab has left the account that asked.
 */
export const withLanguageScreen = (then: (offered: boolean) => unknown) => {
  const session = getAccountSession();
  const offered = isTranslationOn() ?
    Promise.resolve(true) :
    getWebLanguages().then((languages) => !!languages.length, () => true);
  return offered.then((offered) => isSessionLeaving(session) ? undefined : then(offered));
};
