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

it('a reached limit offers no higher one', async() => {
  await showLimitPopup('folders');

  expect(mocks.popups[0].buttons.map((button: any) => button.langKey)).toEqual(['LimitReached.Ok']);
  expect(mocks.popups[0].descriptionLangKey).toBe('LimitReachedFoldersLocked');
});

it('the account limit offers no higher one', () => {
  dispose = render(() => <AccountsLimitPopupContent onCancel={() => {}} />, document.body);

  expect(document.body.textContent).not.toContain('LimitPremium');
  expect(document.body.textContent).not.toContain('IncreaseLimit');
  expect(document.body.querySelectorAll('button')).toHaveLength(1);
  expect(lang['MultiAccount.AccountsLimitDescription']).not.toContain('Premium');
});
