import type {LangPackDifference} from '@layer';
import lang from '@/lang';
import I18n from '@lib/langPack';
import rootScope from '@lib/rootScope';
import commonStateStorage from '@lib/commonStateStorage';
import {BOOT_SHELL_STRINGS} from '@config/bootShell';

// * how many more loads of a chunk fail, as one that does not arrive does
const chunks = vi.hoisted(() => ({countries: 0, english: 0}));

const arrive = <T>(name: keyof typeof chunks, value: T) => {
  if(chunks[name] > 0) {
    --chunks[name];
    throw new Error('chunk failed to load');
  }

  return value;
};

vi.mock('../countries', () => ({get default() { return arrive('countries', [] as never[]); }}));

vi.mock('../lang', async(importOriginal) => {
  const actual = await importOriginal<typeof import('@/lang')>();
  return {get default() { return arrive('english', actual.default); }};
});

// * a pack stored by a release that had no link to another server yet
function storedPack(): LangPackDifference {
  return {
    _: 'langPackDifference',
    lang_code: 'en',
    from_version: 0,
    version: 1,
    strings: [
      {_: 'langPackString', key: 'Teagram.Server.TryAgain', value: 'Cached retry'},
      {_: 'langPackString', key: 'Teagram.Server.Confirm', value: 'Teagram.Server.Confirm'}
    ]
  };
}

describe('server strings missing from a stored language pack', () => {
  beforeEach(() => {
    // * the language change goes to the workers, which a test has none of
    vi.spyOn(rootScope, 'dispatchEvent').mockImplementation(() => {});
    vi.spyOn(commonStateStorage, 'get').mockResolvedValue(storedPack() as any);
  });

  afterEach(() => {
    chunks.countries = chunks.english = 0;
    vi.restoreAllMocks();
  });

  test('are filled from the local pack and stored, keeping what the pack has', async() => {
    const set = vi.spyOn(commonStateStorage, 'set').mockResolvedValue(undefined);

    await I18n.getCacheLangPackAndApply();

    for(const key of ['Teagram.Server.UseAnother', 'Teagram.Server.LinkRefused', 'Teagram.Server.LinkUnopened', 'Teagram.Server.Confirm'] as const) {
      expect(I18n.strings.get(key)).toMatchObject({value: lang[key]});
    }

    expect(I18n.format('Teagram.Server.TryAgain', true)).toBe('Cached retry');

    // * a later language pack difference is applied on top of what is stored
    const [{langPack}] = set.mock.calls[0] as [{langPack: LangPackDifference}];
    expect(langPack.strings.map(({key}) => key)).toContain('Teagram.Server.UseAnother');
  });

  test('leave the stored pack applied when the filled one cannot be stored', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(commonStateStorage, 'set').mockRejectedValue(new Error('quota'));

    await I18n.getCacheLangPackAndApply();

    expect(I18n.format('Teagram.Server.TryAgain', true)).toBe('Cached retry');
  });

  // * the countries are a chunk of their own, which these strings do not need
  test('are filled and stored while the countries do not load', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const set = vi.spyOn(commonStateStorage, 'set').mockResolvedValue(undefined);
    chunks.countries = 2;

    await I18n.getCacheLangPackAndApply();

    expect(I18n.format('Teagram.Server.UseAnother', true)).toBe('Use another server');
    expect(set).toHaveBeenCalledOnce();
  });

  test('are filled when only the first load of the English strings fails', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(commonStateStorage, 'set').mockResolvedValue(undefined);
    chunks.english = 1;

    await I18n.getCacheLangPackAndApply();

    expect(I18n.format('Teagram.Server.UseAnother', true)).toBe('Use another server');
  });

  // * the app starts on the stored pack: without one it has no strings at all
  test('leave the stored pack applied, and unsaved, when the English strings do not load', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const set = vi.spyOn(commonStateStorage, 'set').mockResolvedValue(undefined);
    chunks.english = 2;

    await I18n.getCacheLangPackAndApply();

    expect(I18n.format('Teagram.Server.TryAgain', true)).toBe('Cached retry');
    expect(set).not.toHaveBeenCalled();
  });

  test('are all named by the list that is checked for gaps', () => {
    // * the app words these through `wordString`, which fills them where a stored pack lacks them
    const worded = ['Teagram.Server.FeatureUnavailable', 'Teagram.Server.UsernameReadOnlyHelp'];
    const serverKeys = Object.keys(lang).filter((key) => key.startsWith('Teagram.Server.') && !worded.includes(key));

    expect(BOOT_SHELL_STRINGS).toEqual(expect.arrayContaining(serverKeys));
  });
});
