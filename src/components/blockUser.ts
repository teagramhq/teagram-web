import type {PopupPeerCheckboxOptions} from '@components/popups/peer';
import confirmationPopup from '@components/confirmationPopup';
import PeerTitle from '@components/peerTitle';
import {toast, toastNew} from '@components/toast';
import wordString from '@components/popups/wordString';
import rootScope from '@lib/rootScope';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';

/**
 * Blocks a user once the confirmation is accepted, optionally reporting the chat as spam and
 * deleting it as well (the checkboxes the confirmation offers). `onConfirmed` gets the requests.
 * The chat is deleted only once the user is blocked, and a failed step is named in a toast.
 */
export default async function blockUserWithConfirmation(options: {
  peerId: PeerId,
  showReport?: boolean,
  showDelete?: boolean,
  onConfirmed?: (promise: Promise<any>) => void
}) {
  const {peerId, showReport, showDelete, onConfirmed} = options;
  // * the account the user is blocked on, whichever the tab shows once the confirmation is answered
  const managers = bindManagersToSession(rootScope.managers);
  const checkboxes: PopupPeerCheckboxOptions[] = [
    showReport && {
      text: 'DeleteReportSpam',
      checked: true
    },
    showDelete && {
      text: 'DeleteThisChat',
      checked: true
    }
  ];

  const checked = await confirmationPopup({
    peerId,
    titleLangKey: 'BlockUser',
    descriptionLangKey: 'AreYouSureBlockContact2',
    descriptionLangArgs: [new PeerTitle({peerId}).element],
    button: {
      langKey: 'BlockUser',
      isDanger: true
    },
    checkboxes: checkboxes.filter(Boolean)
  });

  // * the answers are those of the checkboxes shown, in their order
  const answers = Array.isArray(checked) ? checked.slice() : [];
  const reportSpam = showReport && answers.shift();
  const deleteChat = showDelete && answers.shift();

  // * worded before anything is sent: what fails a step would likely fail this too
  const notBlocked = await wordString('Teagram.BlockFailed');
  const notDeleted = deleteChat ? await wordString('Teagram.BlockedNotDeleted') : undefined;

  const blockThenDelete = async() => {
    try {
      await managers.appUsersManager.toggleBlock(peerId, true);
    } catch(error) {
      console.error(error);
      if(notBlocked) toast(notBlocked);
      else toastNew({langPackKey: 'Error.AnError'});
      throw error;
    }

    // * only now: a failed block must leave the chat where it is
    if(deleteChat) {
      try {
        // * nothing here asks about the other person's copy, so only our own goes
        await managers.appMessagesManager.flushHistory({peerId, justClear: false, revoke: false});
      } catch(error) {
        console.error(error);
        // * with no words for it the log is all: a general error would read as a failed block
        if(notDeleted) toast(notDeleted);
        return;
      }
    }

    toastNew({langPackKey: 'UserBlocked'});
  };

  const promise = Promise.all([
    reportSpam && managers.appMessagesManager.reportSpam(peerId),
    blockThenDelete()
  ]);

  onConfirmed?.(promise);

  await promise;
}

export function unblockUser(peerId: PeerId) {
  return rootScope.managers.appUsersManager.toggleBlock(peerId, false).then(() => {
    toastNew({langPackKey: 'UserUnblocked'});
  });
}
