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
  .catch(async(err: {type?: string} | undefined): Promise<LangPackLanguage[]> => {
    if(err?.type === 'LANG_PACK_INVALID') return [];
    // * the tab switched accounts meanwhile: nothing was learnt
    if(err?.type === 'MIDDLEWARE') throw err;
    console.error('the language list could not be asked for', err);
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

/** Translating single messages */
export const isTranslationOn = (appConfig = useAppConfig()) => appConfig?.translations_manual_enabled === 'enabled';

/** Translating whole chats, which the server turns on by itself */
export const isChatTranslationOn = (appConfig = useAppConfig()) => appConfig?.translations_auto_enabled === 'enabled';

/** Whether the screen has a part about translation at all */
export const isAnyTranslationOn = (appConfig = useAppConfig()) => isTranslationOn(appConfig) || isChatTranslationOn(appConfig);

// * a map, as the key can be whatever a link says
const TRANSLATION_CONTROLS = new Map<string, (appConfig: ReturnType<typeof useAppConfig>) => boolean>([
  ['TranslateMessages', isAnyTranslationOn],
  ['ShowTranslateButton', isTranslationOn],
  ['DoNotTranslate', isAnyTranslationOn],
  ['ShowTranslateChatButton', isChatTranslationOn]
]);

/** Whether `key` names a translation control of the screen that the server leaves out */
export const isTranslationControlMissing = (key: string, appConfig = useAppConfig()) => {
  const isOn = TRANSLATION_CONTROLS.get(key);
  return !!isOn && !isOn(appConfig);
};

// * the store is empty until a config has been kept: nothing is known about translation till then
export const isAppConfigKept = () => !!Object.keys(useAppConfig() ?? {}).length;

/** Asks for the app config where none is kept, so that the screen can report a failure */
export const loadMissingAppConfig = async() => {
  if(isAppConfigKept()) return;
  await bindManagersToSession(rootScope.managers).apiManager.getAppConfig();
};

/** For the views that lead to the screen: whether to show the way there, asked as they are set up */
export const useLanguageScreenOffered = () => {
  // * what a failure means for the views is in the signal already, and the screen itself reports it
  getWebLanguages().catch(noop);
  return () => isAnyTranslationOn() || hasWebLanguages();
};

/**
 * Runs `then` with whether the screen has what a way to it leads to: `control`, where it names one of
 * the translation controls, or else anything at all. The app config is waited for, as a link can come
 * before it is in. Nothing runs once the tab has left the account that asked.
 */
export const withLanguageScreen = async(control: string, then: (offered: boolean) => unknown) => {
  const session = getAccountSession();
  const managers = bindManagersToSession(rootScope.managers);
  let appConfig: ReturnType<typeof useAppConfig>;
  let isUnknown = false;
  try {
    appConfig = await managers.apiManager.getAppConfig();
  } catch(err) {
    // * MIDDLEWARE is the switch of account below
    if((err as ApiError | undefined)?.type !== 'MIDDLEWARE') console.error('no app config for the Language screen', err);
    appConfig = useAppConfig();
    isUnknown = !isAppConfigKept();
  }

  // * before the languages are asked for: that would go to the account shown now
  if(isSessionLeaving(session)) return;

  // * with nothing known the screen is opened: it says that it could not load, and offers a retry
  const offered = isUnknown || (TRANSLATION_CONTROLS.has(control) ?
    !isTranslationControlMissing(control, appConfig) :
    isAnyTranslationOn(appConfig) || await getWebLanguages().then((languages) => !!languages.length, () => true));
  return isSessionLeaving(session) ? undefined : then(offered);
};
