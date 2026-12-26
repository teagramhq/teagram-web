import I18n from '@lib/langPack';
import rootScope from '@lib/rootScope';
import type {LangPackString} from '@layer';
import type {LangPackKey} from '@lib/langPack';

const SERVER_LANG_PACK_PREFIX = 'Teagram.Server.';

function needsLocalFallback(string: LangPackString | undefined, key: string) {
  return !string || (string._ === 'langPackString' && (!string.value || string.value === key));
}

export function ensureServerLangPackFallbacks() {
  return ensureLangPackFallbacks((key) => key.startsWith(SERVER_LANG_PACK_PREFIX));
}

/** Words `key` from the bundled pack where the cached one lacks it: false when neither has it */
export async function ensureLangPackString(key: LangPackKey) {
  if(!needsLocalFallback(I18n.strings.get(key), key)) return true;

  try {
    await ensureLangPackFallbacks((wanted) => wanted === key);
  } catch(error) {
    console.error(error);
  }

  return !needsLocalFallback(I18n.strings.get(key), key);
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
