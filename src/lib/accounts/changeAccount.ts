import appNavigationController from '@components/appNavigationController';

import {CURRENT_ACCOUNT_QUERY_PARAM} from '@lib/accounts/constants';
import {ActiveAccountNumber} from '@lib/accounts/types';
import type {PrivateUsernameInviteAccountHandoff} from '@helpers/privateUsernameInviteHandoff';

function getAccountURL(accountNumber: ActiveAccountNumber, preserveHash?: boolean, hash?: string) {
  const url = new URL(location.href);

  if(accountNumber === 1) url.searchParams.delete(CURRENT_ACCOUNT_QUERY_PARAM);
  else url.searchParams.set(CURRENT_ACCOUNT_QUERY_PARAM, accountNumber + '');

  if(hash !== undefined) url.hash = hash;
  else if(!preserveHash) url.hash = '';

  return url;
}

export function changeAccount(
  accountNumber: ActiveAccountNumber,
  newTab = false,
  preserveHash?: boolean,
  hash?: string,
  // * the first slot is named too, as an invite's slot is kept reserved by the URL (see isInviteReservedSlot)
  namesSlot = false
) {
  const url = getAccountURL(accountNumber, preserveHash, hash);
  if(namesSlot) url.searchParams.set(CURRENT_ACCOUNT_QUERY_PARAM, accountNumber + '');

  if(newTab) {
    window.open(url, '_blank');
  } else {
    appNavigationController.reload(url);
  }
}

export function changeAccountWithPrivateInviteHandoff(
  accountNumber: ActiveAccountNumber,
  handoff: PrivateUsernameInviteAccountHandoff
) {
  const url = getAccountURL(accountNumber);
  // * the first slot is named too: the bootstrap takes a handoff from the URL's slot, and the slot stays reserved
  // * for the invite (see isInviteReservedSlot)
  url.searchParams.set(CURRENT_ACCOUNT_QUERY_PARAM, accountNumber + '');
  return handoff.transferTo(url);
}
