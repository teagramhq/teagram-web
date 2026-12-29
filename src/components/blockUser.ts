import type {PopupPeerCheckboxOptions} from '@components/popups/peer';
import confirmationPopup from '@components/confirmationPopup';
import PeerTitle from '@components/peerTitle';
import {toast, toastNew} from '@components/toast';
import wordString from '@components/popups/wordString';
import rootScope from '@lib/rootScope';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {getManagersSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';

/**
 * Blocks a user once the confirmation is accepted, optionally deleting the chat as well (the
 * checkbox the confirmation offers). `onConfirmed` gets the request.
 * The chat is deleted only once the user is blocked, and a failed step is named in a toast - unless
 * the tab has switched to another account by then, where nothing is said of it.
 */
export default async function blockUserWithConfirmation(options: {
  peerId: PeerId,
  showDelete?: boolean,
  onConfirmed?: (promise: Promise<any>) => void
}) {
  const {peerId, showDelete, onConfirmed} = options;
  // * the account the user is blocked on, whichever the tab shows once the confirmation is answered
  const managers = bindManagersToSession(rootScope.managers);
  const session = getManagersSession(managers);
  const checkboxes: PopupPeerCheckboxOptions[] = showDelete ? [{
    text: 'DeleteThisChat',
    checked: true
  }] : [];

  const checked = await confirmationPopup({
    peerId,
    titleLangKey: 'BlockUser',
    descriptionLangKey: 'AreYouSureBlockContact2',
    descriptionLangArgs: [new PeerTitle({peerId}).element],
    button: {
      langKey: 'BlockUser',
      isDanger: true
    },
    checkboxes
  });

  const deleteChat = Array.isArray(checked) && checked[0];

  // * worded before anything is sent: what fails a step would likely fail this too
  const notBlocked = await wordString('Teagram.BlockFailed');
  // * spelled out too: with no wording loaded nothing else would tell that the chat is still there
  const notDeleted = deleteChat ?
    await wordString('Teagram.BlockedNotDeleted') ?? 'You blocked this user, but the chat wasn\'t deleted.' :
    undefined;

  const blockThenDelete = async() => {
    try {
      await managers.appUsersManager.toggleBlock(peerId, true);
    } catch(error) {
      console.error(error);
      // * a switch of account drops the request's result, which is no failure to report there
      if(!isSessionLeaving(session)) {
        if(notBlocked) toast(notBlocked);
        else toastNew({langPackKey: 'Error.AnError'});
      }
      throw error;
    }

    // * only now: a failed block must leave the chat where it is
    if(deleteChat) {
      try {
        // * nothing here asks about the other person's copy, so only our own goes
        await managers.appMessagesManager.flushHistory({peerId, justClear: false, revoke: false});
      } catch(error) {
        console.error(error);
        if(!isSessionLeaving(session)) toast(notDeleted);
        return;
      }
    }

    if(!isSessionLeaving(session)) toastNew({langPackKey: 'UserBlocked'});
  };

  const promise = blockThenDelete();

  onConfirmed?.(promise);

  await promise;
}

export function unblockUser(peerId: PeerId) {
  return rootScope.managers.appUsersManager.toggleBlock(peerId, false).then(() => {
    toastNew({langPackKey: 'UserUnblocked'});
  });
}
