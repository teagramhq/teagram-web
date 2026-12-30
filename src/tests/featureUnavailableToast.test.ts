import {afterEach, expect, it, vi} from 'vitest';
import I18n from '@lib/langPack';
import showFeatureUnavailableToast from '@components/featureUnavailableToast';

// * a tab that outlives a deploy can fail to load the chunk the wording comes from
const chunk = vi.hoisted(() => ({lost: false}));
vi.mock('@components/popups/serverLangPackFallback', async(importOriginal) => {
  const original = await importOriginal<typeof import('@components/popups/serverLangPackFallback')>();
  return {
    ...original,
    wordLangPackString: (...args: Parameters<typeof original.wordLangPackString>) => {
      return chunk.lost ? Promise.reject(new Error('chunk not loaded')) : original.wordLangPackString(...args);
    }
  };
});

afterEach(() => {
  chunk.lost = false;
  I18n.strings.delete('Teagram.Server.FeatureUnavailable');
  vi.restoreAllMocks();
});

it('says it in words where the cached language pack is older than the string', async() => {
  const olderPack = {_: 'langPackDifference' as const, lang_code: 'en', from_version: 1, version: 1, strings: [] as any[]};
  vi.spyOn(I18n, 'getCacheLangPack').mockResolvedValue(olderPack);
  vi.spyOn(I18n, 'saveLangPack').mockResolvedValue(olderPack);

  await showFeatureUnavailableToast();

  expect(document.querySelector('.toast').textContent).toBe('This feature isn\'t available on this server.');
});

it('still says it in words when the wording cannot be loaded', async() => {
  chunk.lost = true;
  vi.spyOn(console, 'error').mockImplementation((): void => undefined);

  await showFeatureUnavailableToast();

  expect(document.querySelector('.toast').textContent).toBe('This feature isn\'t available on this server.');
});
