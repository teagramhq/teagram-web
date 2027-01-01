import {afterEach, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import '@helpers/peerIdPolyfill';

// * the server sells no Premium: what led to it is gone, or says the feature isn't available

const mocks = vi.hoisted(() => {
  vi.stubGlobal('Worker', class Worker {});
  return {featureUnavailable: vi.fn(), popups: [] as any[], appConfig: {} as any};
});

vi.mock('@components/featureUnavailableToast', () => ({default: mocks.featureUnavailable}));
vi.mock('@components/popups/peer', () => ({
  default: (_: string, options: any) => {
    mocks.popups.push(options);
    return {show: vi.fn(), hide: vi.fn()};
  }
}));
vi.mock('@lib/rootScope', () => ({
  default: {
    premium: false,
    addEventListener: vi.fn(),
    managers: {apiManager: {getAppConfig: async() => mocks.appConfig, getLimit: async(_: string, premium: boolean) => premium ? 10 : 5}}
  }
}));
vi.mock('@components/limit', () => ({
  default: class {
    container = document.createElement('div');
    setProgress() {}
    _setHintActive() {}
  }
}));

import showPremiumPopup from '@components/popups/premium';
import showLimitPopup from '@components/popups/limit';
import AccountsLimitPopupContent from '@components/sidebarLeft/accountsLimitPopupContent';
import I18n from '@lib/langPack';
import lang from '../lang';

let dispose: VoidFunction;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  mocks.popups.length = 0;
});

it('what still leads to Premium says the server does not have it', () => {
  showPremiumPopup({feature: 'double_limits'});

  expect(mocks.featureUnavailable).toHaveBeenCalled();
});

it.each(['pin', 'savedPin', 'folders', 'folderPeers', 'chatlistInvites', 'channels'] as const)('a reached %s limit states the current one and offers or promises no higher one', async(type) => {
  await showLimitPopup(type);

  const {buttons, descriptionLangKey, descriptionLangArgs} = mocks.popups[0];
  expect(buttons.map((button: any) => button.langKey)).toEqual(['LimitReached.Ok']);

  const wording = (lang as Record<string, any>)[descriptionLangKey] as string;
  I18n.strings.set(descriptionLangKey, {_: 'langPackString', key: descriptionLangKey, value: wording});
  const shown = I18n.format(descriptionLangKey, true, descriptionLangArgs);
  expect(shown).toContain('5');
  expect(shown).not.toContain('10');
  expect(shown).not.toMatch(/premium|future|increase|double/i);
});

it('the account limit offers no higher one, over a pack kept from before', async() => {
  // * the previous pack still sells Premium under the old key
  const previousPack = {_: 'langPackDifference' as const, lang_code: 'en', from_version: 0, version: 1, strings: [{
    _: 'langPackString' as const,
    key: 'MultiAccount.AccountsLimitDescription',
    value: 'You have reached the limit of **3** connected accounts. You can add more by subscribing to **Telegram Premium**.'
  }]};
  I18n.strings.set('MultiAccount.AccountsLimitDescription' as any, previousPack.strings[0]);
  vi.spyOn(I18n, 'getCacheLangPack').mockResolvedValue(previousPack);
  vi.spyOn(I18n, 'saveLangPack').mockResolvedValue(previousPack);

  dispose = render(() => <AccountsLimitPopupContent onCancel={() => {}} />, document.body);

  await vi.waitFor(() => expect(document.body.textContent).toContain('You have reached the limit of 3 connected accounts.'));
  expect(document.body.textContent).not.toContain('Premium');
  expect(document.body.textContent).not.toContain('Teagram.');
  expect(document.body.querySelectorAll('button')).toHaveLength(1);
});
