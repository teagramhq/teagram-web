import {changeAccount} from '@lib/accounts/changeAccount';
import {getValidatedAccount} from '@lib/accounts/getValidatedAccount';
import sessionStorage from '@lib/sessionStorage';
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

if(import.meta.hot) import.meta.hot.accept();
