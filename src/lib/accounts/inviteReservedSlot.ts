import {CURRENT_ACCOUNT_QUERY_PARAM} from '@lib/accounts/constants';
import {PRIVATE_USERNAME_INVITE_HANDOFF_NAME_PREFIX} from '@helpers/capturePrivateUsernameInvite';

/**
 * Whether this tab was handed a private username invite on a slot the URL names, the first one included: the
 * slot is reserved for that sign-in, so the empty first slot does not send the tab on to the accounts after it.
 */
export function isInviteReservedSlot(href = window.location.href, name = window.name) {
  return name.startsWith(PRIVATE_USERNAME_INVITE_HANDOFF_NAME_PREFIX) &&
    new URL(href).searchParams.has(CURRENT_ACCOUNT_QUERY_PARAM);
}
