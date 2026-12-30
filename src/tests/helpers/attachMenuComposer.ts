// a chat's composer with its attach menu, for the menu's tests around the lazy rich editor
import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import {onTestFinished, vi} from 'vitest';
import ChatInput from '@components/chat/input';
import {ChatType} from '@components/chat/chatType';
import I18n from '@lib/langPack';
import {getMiddleware} from '@helpers/middleware';
import rootScope from '@lib/rootScope';
import contextMenuController from '@helpers/contextMenuController';
import {simulateClickEvent as simulateClick} from '@helpers/dom/clickEvent';
import EventListenerBase from '@helpers/eventListenerBase';
import type {APP_TABS} from '@lib/appColumns';

export type Setup = {
  isPreview?: boolean,
  richAvailable?: boolean,
  mapAvailable?: boolean,
  editMsgId?: number
};

export function mountComposer({isPreview = false, richAvailable = true, mapAvailable = true, editMsgId}: Setup = {}) {
  const previousManagers = rootScope.managers;
  const previousPremium = rootScope.premium;
  rootScope.premium = true;
  rootScope.managers = {
    apiManager: {getConfig: async() => ({message_length_max: 4096}), getAppConfig: async() => ({})},
    appAttachMenuBotsManager: {getAttachMenuBots: async(): Promise<unknown[]> => []},
    appSavedMusicManager: {getMyIds: async(): Promise<unknown[]> => []},
    appDraftsManager: {getDraft: async(): Promise<undefined> => undefined},
    appMessagesManager: {
      getRichMessagePostingState: async() => ({mode: richAvailable ? 'enabled' : 'disabled', available: richAvailable, allowed: richAvailable}),
      isRichMessageMapAvailable: async() => mapAvailable
    }
  } as unknown as typeof rootScope.managers;
  const chat = {
    type: ChatType.Chat,
    peerId: 42 as PeerId,
    isPreview,
    appConfig: {},
    container: document.createElement('div'),
    canSend: async() => true,
    canGiftPremium: async() => false,
    isStartButtonNeeded: async() => false,
    bubbles: {getMiddleware: () => () => true, scrollable: {loadedAll: {bottom: false}}},
    destroyMiddlewareHelper: getMiddleware(),
    isTemporaryThread: false
  };
  const input = new ChatInput(chat as unknown as ChatInput['chat'], undefined, rootScope.managers as unknown as ChatInput['managers'], 'chat-input-main');
  const appImManager = new EventListenerBase<{
    chat_changing: (details: {from: unknown, to: unknown}) => void,
    tab_changing: (tabId: APP_TABS) => void,
    peer_changing: (chat: unknown) => void
  }>();
  input.excludeParts = {reply: true, emoticons: true, mentionButton: true, scheduled: true, replyMarkup: true, botCommands: true};
  Object.assign(input, {
    chatInput: document.createElement('div'),
    rowsWrapper: document.createElement('div'),
    inputContainer: document.createElement('div'),
    editMsgId,
    emoticonsDropdown: undefined,
    controlContainer: document.createElement('div'),
    appImManager,
    inputState: {set: vi.fn(), store: {messageCount: 1}},
    onMessageInput: vi.fn(),
    updateSendBtn: vi.fn(),
    autocompleteHelperController: {destroy: vi.fn(), hideOtherHelpers: vi.fn()},
    placeholderParamsMiddlewareHelper: {destroy: vi.fn()}
  });
  input.constructPeerHelpers();
  input.chatInput.append((input as any).rowsWrapper);
  document.body.append(input.chatInput);
  onTestFinished(() => {
    contextMenuController.close();
    input.destroy();
    input.chatInput.remove();
    document.querySelectorAll('.btn-menu').forEach((menu) => menu.remove());
    rootScope.managers = previousManagers;
    rootScope.premium = previousPremium;
  });
  return {input, chat, appImManager};
}

export async function openAttachMenu(input: ChatInput) {
  simulateClick(input.attachMenu);
  const items = await vi.waitFor(() => {
    const items = Array.from(document.querySelectorAll<HTMLElement>('.btn-menu.active .btn-menu-item'));
    expect(items.length).toBeGreaterThan(0);
    return items;
  });
  const find = (key: 'Chat.Input.Attach.Article' | 'AttachLocation') => items.find((item) => item.textContent.includes(I18n.format(key, true)));
  return {article: find('Chat.Input.Attach.Article'), location: find('AttachLocation')};
}
