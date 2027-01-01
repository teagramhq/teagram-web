import {afterEach, expect, it, vi} from 'vitest';

// * a settings link goes no further once the tab has left the account it was opened on

vi.mock('@lib/settingsSearch/link', () => ({findSettingsLink: () => ({path: 'devices', sectionId: 'AppActiveSessionsTab'})}));
vi.mock('@lib/settingsSearch/openers', () => ({openSectionTab: vi.fn()}));
vi.mock('@lib/settingsSearch/registry', () => ({ROOT_SECTION_ID: 'AppSettingsTab'}));
vi.mock('@lib/settingsSearch/highlight', () => ({highlightMenuControl: vi.fn(), highlightSettingsEntry: vi.fn()}));
vi.mock('@lib/solidjs/hotReloadGuardProvider', () => ({hotReloadGuard: {tabs: {}}}));

import {openSettingsDeepLink} from '@lib/settingsSearch/navigate';
import {openSectionTab} from '@lib/settingsSearch/openers';
import {setCurrentAccount} from '@lib/accounts/getCurrentAccount';

const makeSlider = () => {
  const settingsTab = {
    open: vi.fn(async(): Promise<void> => {}),
    slider: undefined as any,
    middlewareHelper: {get: () => () => true}
  };
  const slider = {
    getTab: vi.fn((): typeof settingsTab => undefined),
    createTab: vi.fn(() => settingsTab),
    closeTabsUntilTab: vi.fn(async() => true)
  };
  settingsTab.slider = slider;
  return {slider, settingsTab};
};

afterEach(() => {
  setCurrentAccount(1);
  vi.mocked(openSectionTab).mockClear();
});

it('opens the section on the account the link was opened on', async() => {
  const {slider} = makeSlider();

  await openSettingsDeepLink('devices', undefined, slider as any);

  expect(openSectionTab).toHaveBeenCalled();
});

it('opens no section after a switch of account while Settings opens', async() => {
  const {slider, settingsTab} = makeSlider();
  settingsTab.open.mockImplementation(async() => setCurrentAccount(2));

  await expect(openSettingsDeepLink('devices', undefined, slider as any)).resolves.toBe(true);

  expect(openSectionTab).not.toHaveBeenCalled();
});

it('opens no Settings after a switch of account while the tabs over it close', async() => {
  const {slider, settingsTab} = makeSlider();
  slider.getTab.mockReturnValue(settingsTab);
  slider.closeTabsUntilTab.mockImplementation(async() => {
    setCurrentAccount(2);
    return true;
  });

  await expect(openSettingsDeepLink('devices', undefined, slider as any)).resolves.toBe(true);

  expect(settingsTab.open).not.toHaveBeenCalled();
  expect(openSectionTab).not.toHaveBeenCalled();
});
