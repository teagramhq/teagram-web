import type {LangPackDifference} from '@layer';
import lang from '@/lang';
import I18n from '@lib/langPack';
import rootScope from '@lib/rootScope';
import commonStateStorage from '@lib/commonStateStorage';
import {BOOT_SHELL_STRINGS} from '@config/bootShell';

// * how many more loads of the local pack fail, as a chunk that does not arrive does
const local = vi.hoisted(() => ({failures: 0}));

vi.mock('../countries', () => ({
  get default() {
    if(local.failures > 0) {
      --local.failures;
      throw new Error('chunk failed to load');
    }

    return [] as never[];
  }
}));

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
    local.failures = 0;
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

  test('are filled when only the first load of the local pack fails', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(commonStateStorage, 'set').mockResolvedValue(undefined);
    local.failures = 1;

    await I18n.getCacheLangPackAndApply();

    expect(I18n.format('Teagram.Server.UseAnother', true)).toBe(lang['Teagram.Server.UseAnother']);
  });

  // * the app starts on the stored pack: without one it has no strings at all
  test('leave the stored pack applied, and unsaved, when the local pack does not load', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const set = vi.spyOn(commonStateStorage, 'set').mockResolvedValue(undefined);
    local.failures = 2;

    await I18n.getCacheLangPackAndApply();

    expect(I18n.format('Teagram.Server.TryAgain', true)).toBe('Cached retry');
    expect(set).not.toHaveBeenCalled();
  });

  test('are all named by the list that is checked for gaps', () => {
    const serverKeys = Object.keys(lang).filter((key) => key.startsWith('Teagram.Server.'));

    expect(BOOT_SHELL_STRINGS).toEqual(expect.arrayContaining(serverKeys));
  });
});
