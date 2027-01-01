import type ChatInput from '@components/chat/input';
import type {RichMessageInputOptions} from '@components/richMessageInput';
import {toastNew} from '@components/toast';
import getFileMimeType from '@helpers/files/getFileMimeType';
import {getRichMessageMediaRequiredRight} from '@helpers/files/richMessageMediaInsertPolicy';
import type {LangPackKey} from '@lib/langPack';
import rootScope from '@lib/rootScope';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import type {ChatRights} from '@appManagers/appChatsManager';

export type ChatServices = Required<Pick<RichMessageInputOptions, 'media' | 'canInsertMap' | 'getPremiumRequired' | 'canWriteRich' | 'canSendRich' | 'subscribeCapabilities' | 'isAiHidden' | 'onReadOnlyClick' | 'captureContext' | 'ai' | 'onExpandedChange'>>;

/** What of the chat's composer those services read. */
type ChatServicesHost = Pick<ChatInput, 'chat' | 'managers' | 'inputState' | 'getAiEditorContext' | 'emoticonsDropdown' | 'autocompleteHelperController'> & {attachChoice: Pick<ChatInput['attachChoice'], 'get'>};

// the composer loads this for its editor: what only the editor needs stays out of the app's startup
export {default} from '@components/richMessageInput';

/** What the editor of a chat's composer asks the chat and the server for. */
export function createChatServices(
  input: ChatServicesHost,
  captureContext: () => () => boolean,
  deniedLangKeys: {[action in ChatRights]?: LangPackKey}
): ChatServices {
  const {chat, managers} = input;
  return {
    captureContext,
    ai: input.getAiEditorContext(),
    isAiHidden: () => input.inputState.store.messageCount !== 1,
    onExpandedChange: (expanded) => {
      if(!expanded) return;
      input.emoticonsDropdown?.toggle(false);
      input.autocompleteHelperController?.hideOtherHelpers();
    },
    onReadOnlyClick: () => toastNew({langPackKey: chat.isTemporaryThread ? 'WaitForTopicCreation' : deniedLangKeys.send_plain}),
    media: {
      capture: () => {
        const {peerId} = chat;
        const isCurrent = captureContext();
        return {
          isCurrent,
          authorize: async(files, asFile) => {
            const rights = [...new Set(files.map(file => getRichMessageMediaRequiredRight(getFileMimeType(file), file.name, asFile)))];
            const allowed = await Promise.all(rights.map(right => chat.canSend(right)));
            if(!isCurrent()) return false;
            const denied = rights.find((_right, index) => !allowed[index]);
            if(denied) toastNew({langPackKey: deniedLangKeys[denied]});
            return !denied;
          },
          prepare: (sendFileDetails, uploadingFileName, asFile) => managers.appMessagesManager.prepareRichMessageMedia({sendFileDetails, uploadingFileName, asFile}),
          upload: (sendFileDetails, uploadingFileName, asFile) => managers.appMessagesManager.uploadRichMessageMedia({peerId, sendFileDetails, uploadingFileName, asFile}),
          cancel: (fileName) => {void managers.appMessagesManager.cancelRichMessageMedia(fileName);}
        };
      },
      subscribeProgress: (listener) => {
        rootScope.addEventListener('download_progress', listener);
        return () => rootScope.removeEventListener('download_progress', listener);
      }
    },
    canInsertMap: async() => {
      const isLatest = input.attachChoice.get();
      let available = false;
      try {
        available = await managers.appMessagesManager.isRichMessageMapAvailable();
      } catch(error) {
        // the tab has left this flow
        if((error as ApiError)?.type === 'MIDDLEWARE') return false;
        console.error('Failed to check whether a map can be inserted', error);
      }

      // what opened over the chat meanwhile gets no picker, popup or notice
      if(!isLatest()) return false;
      if(!available) {
        toastNew({langPackKey: 'Error.AnError'});
        return false;
      }

      if(rootScope.premium) return true;
      hotReloadGuard.showPremiumPopup();
      return false;
    },
    getPremiumRequired: async() => {
      const state = await managers.appMessagesManager.getRichMessagePostingState();
      return state.mode === 'premium' && !state.allowed;
    },
    // as Android has it: where the server turned rich messages off, the field is a plain one
    canWriteRich: async() => (await managers.appMessagesManager.getRichMessagePostingState()).available,
    // without Premium the folded field is a plain one: no lists from `1. `, no Premium formatting
    canSendRich: async() => (await managers.appMessagesManager.getRichMessagePostingState()).allowed,
    subscribeCapabilities: (update) => {
      rootScope.addEventListener('premium_toggle', update);
      rootScope.addEventListener('app_config', update);
      return () => {
        rootScope.removeEventListener('premium_toggle', update);
        rootScope.removeEventListener('app_config', update);
      };
    }
  };
}
