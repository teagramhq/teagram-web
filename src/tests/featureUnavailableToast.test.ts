import {expect, it, vi} from 'vitest';
import I18n from '@lib/langPack';
import showFeatureUnavailableToast from '@components/featureUnavailableToast';

it('says it in words where the cached language pack is older than the string', async() => {
  const olderPack = {_: 'langPackDifference' as const, lang_code: 'en', from_version: 1, version: 1, strings: [] as any[]};
  vi.spyOn(I18n, 'getCacheLangPack').mockResolvedValue(olderPack);
  vi.spyOn(I18n, 'saveLangPack').mockResolvedValue(olderPack);

  await showFeatureUnavailableToast();

  expect(document.querySelector('.toast').textContent).toBe('This feature isn\'t available on this server.');
});
