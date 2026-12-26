import type {AppTheme} from '@config/state';
import {changeAccount} from '@lib/accounts/changeAccount';
import {getValidatedAccount} from '@lib/accounts/getValidatedAccount';
import commonStateStorage from '@lib/commonStateStorage';
import sessionStorage from '@lib/sessionStorage';
import {useAppSettings, setAppSettingsSilent} from '@stores/appSettings';
import {unwrap} from 'solid-js/store';
import type {AuthFlowHost} from '@/pages/mountAuthFlow';

/**
 * The back button of a sign-in page on a slot of its own: it goes back to the account the page was opened from.
 * The first slot has no account to return to, so it gets none.
 */
export function backToPreviousAccount(accountNumber: number): ((host: AuthFlowHost) => Promise<void>) | undefined {
  return accountNumber !== 1 ? async(host) => {
    await sessionStorage.set({should_animate_main: 1});
    const previousAccount = getValidatedAccount(await sessionStorage.get('previous_account'));
    await sessionStorage.delete('previous_account');
    await host.leave();
    changeAccount(previousAccount);
  } : undefined;
}

/**
 * Keeps a theme picked on the card shown before a server is chosen. The account worker is not running yet, so it goes
 * straight to common state, and stays with the tab for the server it goes to next, over the theme saved there. \
 * `cardTheme` is `<when> <name>`, which the lock screen controller reads and the worker takes once
 */
export async function persistSignInTheme(name: AppTheme['name']) {
  const [settings] = useAppSettings();
  setAppSettingsSilent('theme', name);
  if(name === 'night' || name === 'tinted') {
    setAppSettingsSilent('lastThemeNames', 'dark', name);
  } else if(name === 'day' || name === 'light') {
    setAppSettingsSilent('lastThemeNames', 'light', name);
  }
  try {
    window.sessionStorage.setItem('cardTheme', `${Date.now()} ${name}`);
  } catch(error) {
    console.error('failed to keep the theme of the sign-in card for the server', error); // * it is saved below all the same
  }
  await commonStateStorage.set({settings: unwrap(settings)});
}

if(import.meta.hot) import.meta.hot.accept();
