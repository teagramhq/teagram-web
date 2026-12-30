import type {FormatterArguments, LangPackKey} from '@lib/langPack';

// * a cached language pack can be older than the bundle, and then a string added since reads as its key
export default function wordString(key: LangPackKey, args?: FormatterArguments) {
  return import('@components/popups/serverLangPackFallback')
  .then((fallback) => fallback.wordLangPackString(key, args))
  .catch((error): undefined => {
    console.error(error);
  });
}
