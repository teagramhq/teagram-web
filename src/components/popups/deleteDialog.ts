import type {PeerType} from '@appManagers/appPeersManager';
import {FormatterArguments, LangPackKey} from '@lib/langPack';
import rootScope from '@lib/rootScope';
import wrapPeerTitle from '@components/wrappers/peerTitle';
import showPeerPopup, {PopupPeerButtonCallbackCheckboxes, PopupPeerOptions} from '@components/popups/peer';
import {toast, toastNew} from '@components/toast';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';

// * logs a failed request and says so
const failed = (langPackKey: LangPackKey) => (error: unknown) => {
  console.error(error);
  toastNew({langPackKey});
};

// * a cached language pack can be older than the bundle, and then a string added since reads as its key
const wordString = (key: LangPackKey, args?: FormatterArguments) => import('@components/popups/serverLangPackFallback')
.then((fallback) => fallback.wordLangPackString(key, args))
.catch((error): undefined => {
  console.error(error);
});

/**
 * Leaves a group or a channel, and with `flush` clears what is left of it here as well: a basic
 * group stays in the list with its history once we have left it. A channel or a supergroup goes with
 * the leave, and the server cannot clear one: no `flush` for those
 */
export async function leaveChat(peerId: PeerId, flush?: boolean) {
  const managers = bindManagersToSession(rootScope.managers);
  // * worded before the leave is sent: what fails the clearing would likely fail this too
  const words = flush && await wordString('Teagram.LeftNotCleared');
  await managers.appChatsManager.leave(peerId.toChatId());
  if(!flush) return;

  // * we are out by then: a failed clearing is not a refused leave
  await managers.appMessagesManager.flushHistory({peerId}).catch((error) => {
    console.error(error);
    // * with no words for it the log is all: a general error would read as a refused leave
    if(words) toast(words);
  });
}

export default async function showDeleteDialogPopup(
  peerId: PeerId,
  // actionType: 'leave' | 'delete',
  peerType?: PeerType,
  onSelect?: (promise: Promise<any>) => void,
  threadId?: number,
  monoforumParentPeerId?: number
) {
  const managers = bindManagersToSession(rootScope.managers);
  const isSavedDialog = await managers.appPeersManager.isSavedDialog(peerId, threadId);
  // if(isSavedDialog) {
  //   peerId = threadId;
  // }

  const peerTitleElement = await wrapPeerTitle({
    peerId: isSavedDialog ? threadId : peerId,
    threadId: isSavedDialog ? undefined : threadId,
    meAsNotes: isSavedDialog
  });

  if(peerType === undefined) {
    peerType = await managers.appPeersManager.getDialogType(monoforumParentPeerId || peerId, monoforumParentPeerId ? peerId : threadId);
  }

  /* const callbackFlush = (checked: PopupPeerButtonCallbackCheckboxes) => {
    const promise = appMessagesManager.flushHistory(peerId, checkboxes ? !checked[checkboxes[0].text] : undefined);
    onSelect && onSelect(promise);
  }; */

  // * a refusal is told here: most callers wait for nothing
  const onChatRequest = (promise: Promise<any>) => {
    promise.catch(failed('Error.AnError'));
    onSelect?.(promise);
  };

  const callbackLeave = (e: MouseEvent, checked: PopupPeerButtonCallbackCheckboxes, flush = checkboxes && !!checked.size) => {
    // * leaves whether or not anyone wants the request: `onSelect?.(leaveChat())` skipped it without one
    onChatRequest(leaveChat(peerId, flush));
  };

  const callbackDeleteForAll = () => {
    onChatRequest(managers.appChatsManager.delete(peerId.toChatId()));
  };

  const callbackDelete = (e: MouseEvent, checked: PopupPeerButtonCallbackCheckboxes) => {
    let promise: Promise<any>;

    if(monoforumParentPeerId) {
      promise = managers.appMessagesManager.flushHistory({peerId: monoforumParentPeerId, justClear: false, revoke: true, monoforumThreadId: peerId});
    } else if(isSavedDialog) {
      promise = managers.appMessagesManager.flushHistory({peerId, justClear: false, revoke: true, threadOrSavedId: threadId});
    } else if(threadId) {
      promise = managers.appMessagesManager.flushHistory({peerId, justClear: false, revoke: true, threadOrSavedId: threadId});
    } else if(peerId.isUser()) {
      promise = managers.appMessagesManager.flushHistory({peerId, justClear: false, revoke: checkboxes ? !!checked.size : undefined});
    } else {
      return checked.size ? callbackDeleteForAll() : callbackLeave(e, checked);
    }

    onSelect?.(promise);
  };

  let title: LangPackKey,
    titleArgs: FormatterArguments,
    description: LangPackKey,
    descriptionArgs: FormatterArguments,
    warning: DocumentFragment,
    buttons: PopupPeerOptions['buttons'],
    checkboxes: PopupPeerOptions['checkboxes'];
  switch(peerType) {
    case 'channel': {
      if(/* actionType === 'delete' &&  */await managers.appChatsManager.hasRights(peerId.toChatId(), 'delete_chat')) {
        title = 'ChannelDeleteMenu';
        description = 'AreYouSureDeleteAndExitChannel';
        buttons = [{
          langKey: 'ChannelDeleteMenu',
          isDanger: true,
          callback: callbackDelete
        }];

        checkboxes = [{
          text: 'DeleteChannelForAll'
        }];
      } else {
        title = 'LeaveChannelMenu';
        description = 'ChannelLeaveAlertWithName';
        descriptionArgs = [peerTitleElement];
        buttons = [{
          langKey: 'LeaveChannel',
          isDanger: true,
          callback: callbackLeave
        }];
      }

      break;
    }

    case 'monoforum': {
      title = 'LeaveMonoforum';
      description = 'MonoforumLeaveAlertWithName';
      descriptionArgs = [peerTitleElement];
      buttons = [{
        langKey: 'LeaveMonoforum',
        isDanger: true,
        callback: callbackLeave
      }];
      break;
    }

    /* case 'megagroup': {
      title = 'Leave Group?';
      description = `Are you sure you want to leave this group?`;
      buttons = [{
        text: 'LEAVE ' + peerTitleElement,
        isDanger: true,
        callback: callbackLeave
      }];

      break;
    } */

    case 'monoforum_thread': {
      title = 'DeleteChatUser';
      description = 'AreYouSureDeleteThisChatWithUser';
      descriptionArgs = [peerTitleElement];

      buttons = [{
        langKey: 'DeleteChatUser',
        isDanger: true,
        callback: callbackDelete
      }];
      break;
    }
    case 'chat': {
      title = 'DeleteChatUser';
      description = 'AreYouSureDeleteThisChatWithUser';
      descriptionArgs = [peerTitleElement];

      buttons = [{
        langKey: 'DeleteChatUser',
        isDanger: true,
        callback: callbackDelete
      }];

      checkboxes = [{
        text: 'DeleteMessagesOptionAlso',
        textArgs: [
          await wrapPeerTitle({peerId})
        ]
      }];

      break;
    }

    case 'saved': {
      title = 'DeleteChatUser';
      description = 'AreYouSureDeleteThisChatSavedMessages';
      buttons = [{
        langKey: 'DeleteChatUser',
        isDanger: true,
        callback: callbackDelete
      }];

      break;
    }

    case 'savedDialog': {
      title = 'DeleteChatUser';
      description = 'DeleteSavedDialogDescription';
      descriptionArgs = [peerTitleElement];
      buttons = [{
        langKey: 'DeleteChatUser',
        isDanger: true,
        callback: callbackDelete
      }];

      break;
    }

    case 'megagroup':
    case 'group':
    case 'botforum_thread': {
      if(threadId) {
        title = 'DeleteTopics';
        titleArgs = [1];
        description = 'DeleteSelectedTopic';
        descriptionArgs = [peerTitleElement];
        buttons = [{
          langKey: 'Delete',
          isDanger: true,
          callback: callbackDelete
        }];
      } else if(/* actionType === 'delete' &&  */await managers.appChatsManager.hasRights(peerId.toChatId(), 'delete_chat')) {
        title = 'DeleteMegaMenu';
        // * the server does not let the creator of a basic group leave it: deleting it is all there is
        const isBasicGroup = peerType === 'group';
        if(isBasicGroup) {
          // * worded here and now: no language update can take the warning off the open dialog
          warning = await wordString('Teagram.DeleteGroupForEveryone', [peerTitleElement]);
          // * never offered without the words that say the group goes for everyone
          if(!warning) return failed('Error.AnError')('no warning');
        } else {
          description = 'AreYouSureDeleteAndExit';
          checkboxes = [{
            text: 'DeleteChat.DeleteGroupForAll'
          }];
        }

        buttons = [{
          langKey: 'DeleteMegaMenu',
          isDanger: true,
          callback: isBasicGroup ? callbackDeleteForAll : callbackDelete
        }];
      } else {
        title = 'LeaveMegaMenu';
        description = 'AreYouSureDeleteAndExitName';
        descriptionArgs = [peerTitleElement];
        buttons = [{
          langKey: 'DeleteChatUser',
          isDanger: true,
          callback: (e, checkboxes) => callbackLeave(e, checkboxes, peerType === 'group')
        }];
      }

      break;
    }
  }

  showPeerPopup('popup-delete-chat', {
    peerId,
    threadId,
    titleLangKey: title,
    titleLangArgs: titleArgs,
    descriptionLangKey: description,
    descriptionLangArgs: descriptionArgs,
    description: warning,
    buttons,
    checkboxes
  });
}
