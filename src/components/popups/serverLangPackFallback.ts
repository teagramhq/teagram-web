import I18n from '@lib/langPack';
import rootScope from '@lib/rootScope';
import type {LangPackString} from '@layer';
import type {FormatterArguments, LangPackKey} from '@lib/langPack';

const SERVER_LANG_PACK_PREFIX = 'Teagram.Server.';

function needsLocalFallback(string: LangPackString | undefined, key: string) {
  if(!string || string._ === 'langPackStringDeleted') return true;
  return string._ === 'langPackString' && (!string.value?.trim() || string.value === key);
}

const loading: Map<LangPackKey, Promise<void>> = new Map();

export function ensureServerLangPackFallbacks() {
  return ensureLangPackFallbacks((key) => key.startsWith(SERVER_LANG_PACK_PREFIX));
}

/**
 * `key` worded as it reads now, from the bundled pack where the cached one lacks it: nothing when neither
 * has it. The words themselves, so that a later language update cannot take them away
 */
export async function wordLangPackString(key: LangPackKey, args?: FormatterArguments) {
  if(needsLocalFallback(I18n.strings.get(key), key)) {
    let load = loading.get(key);
    if(!load) {
      // * callers that overlap share one read of the whole bundle
      load = ensureLangPackFallbacks((wanted) => wanted === key)
      .catch((error) => console.error(error))
      .finally(() => loading.delete(key));
      loading.set(key, load);
    }

    await load;
  }

  if(needsLocalFallback(I18n.strings.get(key), key)) return;

  const words = document.createDocumentFragment();
  // * a number among them is appended as its digits
  words.append(...I18n.format(key, false, args) as (string | Node)[]);
  return words;
}

async function ensureLangPackFallbacks(isWanted: (key: string) => boolean) {
  const cachedPack = await I18n.getCacheLangPack(true);
  const localPack = await I18n.loadLocalLangPack();
  const cachedStrings = new Map(cachedPack?.strings.map((string) => [string.key, string]));
  const wantedStrings = localPack.strings.filter(({key}) => isWanted(key));
  const localStrings = new Map(wantedStrings.map((string) => [string.key, string]));

  for(const {key} of wantedStrings) {
    const cachedString = cachedStrings.get(key);
    const activeString = I18n.strings.get(key as LangPackKey);
    if(needsLocalFallback(activeString, key)) {
      I18n.strings.set(key as LangPackKey, needsLocalFallback(cachedString, key) ? localStrings.get(key)! : cachedString!);
    }
  }

  if(!cachedPack) return;
  const fallbackStrings = wantedStrings.filter(({key}) => needsLocalFallback(cachedStrings.get(key), key));
  if(!fallbackStrings.length) return;

  const fallbackKeys = new Set(fallbackStrings.map(({key}) => key));
  await I18n.saveLangPack({
    ...cachedPack,
    strings: [...fallbackStrings, ...cachedPack.strings.filter(({key}) => !fallbackKeys.has(key))]
  }, true);
}

rootScope.addEventListener('language_apply', () => {
  ensureServerLangPackFallbacks().catch((error) => {
    console.error('Could not restore server confirmation language fallbacks', error);
  });
});
