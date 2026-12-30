import '@/tests/mocks/chatInputIntegrationUi';
import {onTestFinished, vi} from 'vitest';
import ChatInput from '@components/chat/input';
import {ChatType} from '@components/chat/chatType';
import I18n from '@lib/langPack';
import {getMiddleware} from '@helpers/middleware';
import rootScope from '@lib/rootScope';
import {toastNew} from '@components/toast';
import {registerHotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import contextMenuController from '@helpers/contextMenuController';
import showRichMessageLocationPicker from '@components/popups/richMessageLocation';
import {simulateClickEvent as simulateClick} from '@helpers/dom/clickEvent';
import EventListenerBase from '@helpers/eventListenerBase';
import deferredPromise from '@helpers/cancellablePromise';
import makeError from '@helpers/makeError';
import verifyMenuItem from '@helpers/verifyMenuItem';
import mediaSizes, {ScreenSize} from '@helpers/mediaSizes';
import {APP_TABS} from '@lib/appColumns';

const mocks = vi.hoisted(() => ({editorLoaded: vi.fn(), showPremiumPopup: vi.fn(), failLoad: false}));

vi.mock('@components/toast', () => ({toast: vi.fn(), toastNew: vi.fn()}));

vi.mock('@components/popups/richMessageLocation', () => ({
  default: vi.fn(async() => ({latitude: 51.5, longitude: -0.12, zoom: 13, width: 400, height: 200}))
}));

vi.mock('@components/richMessageInput', async(importOriginal) => {
  mocks.editorLoaded();
  const actual = await importOriginal<typeof import('@components/richMessageInput')>();
  return {
    ...actual,
    default: (...args: Parameters<typeof actual.default>) => {
      if(mocks.failLoad) throw new Error('offline');
      return actual.default(...args);
    }
  };
});

// the editor's first import is transformed as it is asked for, which outlasts the default waits
const LOAD = {timeout: 30_000};
vi.setConfig({testTimeout: 60_000});

// the editor mounts under the app's top level, which holds nothing it needs here
registerHotReloadGuard({showPremiumPopup: mocks.showPremiumPopup});

type Setup = {
  isPreview?: boolean,
  richAvailable?: boolean,
  mapAvailable?: boolean,
  editMsgId?: number
};

function mountComposer({isPreview = false, richAvailable = true, mapAvailable = true, editMsgId}: Setup = {}) {
  const previousManagers = rootScope.managers;
  const previousPremium = rootScope.premium;
  rootScope.premium = true;
  rootScope.managers = {
    apiManager: {getConfig: async() => ({message_length_max: 4096}), getAppConfig: async() => ({})},
    appAttachMenuBotsManager: {getAttachMenuBots: async(): Promise<unknown[]> => []},
    appSavedMusicManager: {getMyIds: async(): Promise<unknown[]> => []},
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
    mocks.failLoad = false;
    vi.mocked(toastNew).mockClear();
    vi.mocked(showRichMessageLocationPicker).mockClear();
    mocks.showPremiumPopup.mockClear();
  });
  return {input, chat, appImManager};
}

const editorOf = (input: ChatInput) => (input as any).richMessageInput;

/** Past the editor's load and whatever a choice waiting for it does next. */
async function editorSettled(input: ChatInput) {
  await vi.waitFor(() => expect(editorOf(input)).toBeDefined(), LOAD);
  await editorOf(input).richReady;
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Holds back the posting state, so that the editor mounts and its `richReady` waits. */
function deferPostingState() {
  const state = deferredPromise<{mode: 'enabled', available: boolean, allowed: boolean}>();
  rootScope.managers.appMessagesManager.getRichMessagePostingState = () => state;
  return (available = true) => state.resolve({mode: 'enabled', available, allowed: available});
}

async function openAttachMenu(input: ChatInput) {
  simulateClick(input.attachMenu);
  const items = await vi.waitFor(() => {
    const items = Array.from(document.querySelectorAll<HTMLElement>('.btn-menu.active .btn-menu-item'));
    expect(items.length).toBeGreaterThan(0);
    return items;
  });
  const find = (key: 'Chat.Input.Attach.Article' | 'AttachLocation') => items.find((item) => item.textContent.includes(I18n.format(key, true)));
  return {article: find('Chat.Input.Attach.Article'), location: find('AttachLocation')};
}

// * the editor's module stays in the registry once imported, so what may not load it goes first
describe('the attach menu around the lazy rich editor', () => {
  test('lists Article and Location without loading the editor', async() => {
    const {input} = mountComposer();
    const {article, location} = await openAttachMenu(input);
    expect(article).toBeDefined();
    expect(location).toBeDefined();
    expect(mocks.editorLoaded).not.toHaveBeenCalled();
  });

  test.each<[string, Setup, boolean, boolean]>([
    ['a preview chat', {isPreview: true}, false, false],
    ['a message being edited', {editMsgId: 1}, true, false],
    ['rich posting is unavailable', {richAvailable: false}, false, false],
    ['maps are unavailable', {mapAvailable: false}, true, false]
  ])('where %s, offers only what the loaded editor would', async(_name, setup, hasArticle, hasLocation) => {
    const {input} = mountComposer(setup);
    const {article, location} = await openAttachMenu(input);
    expect(!!article).toBe(hasArticle);
    expect(!!location).toBe(hasLocation);
    expect(mocks.editorLoaded).not.toHaveBeenCalled();
  });

  test('lists both entries and logs why when the posting state cannot be read', async() => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    const stateError = new Error('offline');
    const {input} = mountComposer();
    rootScope.managers.appMessagesManager.getRichMessagePostingState = async() => {throw stateError;};
    const {article, location} = await openAttachMenu(input);
    expect(article).toBeDefined();
    expect(location).toBeDefined();
    expect(error).toHaveBeenCalledWith('Failed to read the rich message posting state', stateError);
  });

  test('choosing Article loads the editor and opens it expanded with the caret in it, keeping the text', async() => {
    const {input} = mountComposer();
    input.messageInput.textContent = 'kept';
    const {article} = await openAttachMenu(input);
    simulateClick(article);

    await vi.waitFor(() => expect(input.isRichMessageEditorExpanded()).toBe(true), LOAD);
    expect(mocks.editorLoaded).toHaveBeenCalled();
    await vi.waitFor(() => expect(document.activeElement).toBe(input.messageInput), LOAD);
    expect(input.messageInput.textContent).toBe('kept');
  });

  test.each<[string, Setup, boolean, boolean]>([
    ['a normal chat', {}, true, true],
    ['a preview chat', {isPreview: true}, false, false],
    ['rich posting is unavailable', {richAvailable: false}, false, false],
    ['maps are unavailable', {mapAvailable: false}, true, false]
  ])('once the editor has loaded, lists what it offers where %s', async(_name, setup, hasArticle, hasLocation) => {
    const {input} = mountComposer(setup);
    input.messageInput.focus();
    await vi.waitFor(() => expect((input as any).richMessageInput).toBeDefined(), LOAD);
    await (input as any).richMessageInput.richReady;

    const {article, location} = await openAttachMenu(input);
    expect(!!article).toBe(hasArticle);
    expect(!!location).toBe(hasLocation);
  });

  test('choosing Location opens the map picker and inserts the place after the text', async() => {
    const {input} = mountComposer();
    input.messageInput.textContent = 'kept';
    const {location} = await openAttachMenu(input);
    simulateClick(location);

    const editor = () => (input as any).messageInputEditor;
    await vi.waitFor(() => expect(editor()?.getRichMessage({draft: true}).input.blocks.map((block: {_: string}) => block._)).toContain('inputPageBlockMap'), LOAD);
    expect(showRichMessageLocationPicker).toHaveBeenCalledTimes(1);
    const blocks = editor().getRichMessage({draft: true}).input.blocks;
    expect(blocks[0]).toMatchObject({_: 'pageBlockParagraph', text: {text: 'kept'}});
    expect(blocks[1]._).toBe('inputPageBlockMap');
  });

  test.each(['Chat.Input.Attach.Article', 'AttachLocation'] as const)('keeps the plain field usable and says so when %s cannot load the editor', async(key) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    mocks.failLoad = true;
    const {input} = mountComposer();
    input.messageInput.textContent = 'kept';
    const items = await openAttachMenu(input);
    simulateClick(key === 'AttachLocation' ? items.location : items.article);

    await vi.waitFor(() => expect(toastNew).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Error.AnError'}), LOAD);
    expect(input.messageInput.textContent).toBe('kept');
    expect(input.messageInput.isContentEditable || input.messageInput.contentEditable === 'true').toBe(true);
    expect(showRichMessageLocationPicker).not.toHaveBeenCalled();
  });

  test('opens one map picker for a choice repeated while the editor loads', async() => {
    const {input} = mountComposer();
    const {location} = await openAttachMenu(input);
    simulateClick(location);
    simulateClick(location);

    await vi.waitFor(() => expect(showRichMessageLocationPicker).toHaveBeenCalled(), LOAD);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(showRichMessageLocationPicker).toHaveBeenCalledTimes(1);
  });

  test('lets a flow the tab has left stop the menu, unlike an unreadable posting state', async() => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    const {input} = mountComposer({editMsgId: 1});
    const gone = makeError('MIDDLEWARE');
    rootScope.managers.appMessagesManager.getRichMessagePostingState = async() => {throw gone;};
    const article = (input as any).attachMenuButtons.find((button: {richMessageAction: string}) => button.richMessageAction === 'article');

    await expect(verifyMenuItem(article)).rejects.toBe(gone);
    expect(error).not.toHaveBeenCalled();
  });

  test.each(['article', 'location'] as const)('says so when the %s entry, listed for want of an answer, is off in the loaded editor', async(entry) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    const {input} = mountComposer();
    const messages = rootScope.managers.appMessagesManager;
    const readState = messages.getRichMessagePostingState;
    messages.getRichMessagePostingState = async() => {throw new Error('offline');};
    const items = await openAttachMenu(input);
    messages.getRichMessagePostingState = async() => ({...await readState(), available: false, allowed: false});
    simulateClick(items[entry]);

    await editorSettled(input);
    expect(toastNew).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Error.AnError'});
    expect(input.isRichMessageEditorExpanded()).toBe(false);
    expect(showRichMessageLocationPicker).not.toHaveBeenCalled();
  });

  test('drops a Location choice for an Article chosen before the editor is ready', async() => {
    const {input} = mountComposer();
    const {location} = await openAttachMenu(input);
    const ready = deferPostingState();
    simulateClick(location);
    await vi.waitFor(() => expect(editorOf(input)).toBeDefined(), LOAD);
    simulateClick((await openAttachMenu(input)).article);
    ready();

    await editorSettled(input);
    expect(input.isRichMessageEditorExpanded()).toBe(true);
    expect(showRichMessageLocationPicker).not.toHaveBeenCalled();
    expect(toastNew).not.toHaveBeenCalled();
  });

  test('drops an Article choice for a Location chosen before the editor is ready', async() => {
    const {input} = mountComposer();
    const {article} = await openAttachMenu(input);
    const ready = deferPostingState();
    simulateClick(article);
    await vi.waitFor(() => expect(editorOf(input)).toBeDefined(), LOAD);
    simulateClick((await openAttachMenu(input)).location);
    ready();

    await editorSettled(input);
    await vi.waitFor(() => expect(showRichMessageLocationPicker).toHaveBeenCalledTimes(1), LOAD);
    expect(input.isRichMessageEditorExpanded()).toBe(false);
  });

  test('drops a choice for another entry chosen while the editor loads', async() => {
    const {input, chat} = mountComposer();
    const giftPremium = vi.fn();
    Object.assign(chat, {appImManager: {giftPremium}});
    const {location} = await openAttachMenu(input);
    simulateClick(location);
    (input as any).attachMenuButtons.find((button: {richMessageAction: string}) => button.richMessageAction === 'giftPremium').onClick();
    expect(giftPremium).toHaveBeenCalledWith(42);

    await editorSettled(input);
    expect(showRichMessageLocationPicker).not.toHaveBeenCalled();
  });

  // another screen goes over the chat, which stays mounted with the same peer
  test.each<[string, (mounted: ReturnType<typeof mountComposer>) => void]>([
    ['another chat opens over it', ({input, appImManager}) => {
      appImManager.dispatchEvent('chat_changing', {from: input.chat, to: {}});
    }],
    ['a phone goes back to the chat list', ({appImManager}) => {
      const {activeScreen} = mediaSizes;
      onTestFinished(() => {mediaSizes.activeScreen = activeScreen;});
      mediaSizes.activeScreen = ScreenSize.mobile;
      appImManager.dispatchEvent('tab_changing', APP_TABS.CHATLIST);
    }],
    ['another direct messages thread of the channel opens', ({input, chat, appImManager}) => {
      // only the thread's peer differs: `peerId` and `threadId` stay, and so does the field's own context
      input.saveDraft = vi.fn();
      appImManager.dispatchEvent('peer_changing', chat);
      Object.assign(chat, {monoforumThreadId: 43});
    }]
  ])('drops a choice when %s while the editor loads', async(_name, leave) => {
    const mounted = mountComposer();
    const {location} = await openAttachMenu(mounted.input);
    simulateClick(location);
    leave(mounted);

    await editorSettled(mounted.input);
    expect(showRichMessageLocationPicker).not.toHaveBeenCalled();
    expect(toastNew).not.toHaveBeenCalled();
  });

  test.each<[string, boolean, (check: ReturnType<typeof deferredPromise<boolean>>) => void]>([
    ['map picker', true, (check) => check.resolve(true)],
    ['Premium popup', false, (check) => check.resolve(true)],
    ['notice of missing maps', true, (check) => check.resolve(false)],
    ['notice of a failed check', true, (check) => check.reject(new Error('offline'))]
  ])('shows no %s over a screen opened while the map check is pending', async(_name, premium, settle) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    const {input, appImManager} = mountComposer();
    const {location} = await openAttachMenu(input);
    rootScope.premium = premium;
    const available = deferredPromise<boolean>();
    const check = vi.fn(() => available);
    rootScope.managers.appMessagesManager.isRichMessageMapAvailable = check;
    simulateClick(location);
    await vi.waitFor(() => expect(check).toHaveBeenCalled(), LOAD);
    appImManager.dispatchEvent('chat_changing', {from: input.chat, to: {}});
    settle(available);

    await editorSettled(input);
    expect(showRichMessageLocationPicker).not.toHaveBeenCalled();
    expect(mocks.showPremiumPopup).not.toHaveBeenCalled();
    expect(toastNew).not.toHaveBeenCalled();
  });

  test('says so when maps turn out to be gone once the editor has loaded', async() => {
    const {input} = mountComposer();
    const {location} = await openAttachMenu(input);
    rootScope.managers.appMessagesManager.isRichMessageMapAvailable = async() => false;
    simulateClick(location);

    await editorSettled(input);
    expect(toastNew).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Error.AnError'});
    expect(showRichMessageLocationPicker).not.toHaveBeenCalled();
  });

  test('says so and logs why when the map check fails once the editor has loaded', async() => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    const checkError = new Error('offline');
    const {input} = mountComposer();
    const {location} = await openAttachMenu(input);
    rootScope.managers.appMessagesManager.isRichMessageMapAvailable = async() => {throw checkError;};
    simulateClick(location);

    await editorSettled(input);
    expect(toastNew).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Error.AnError'});
    expect(error).toHaveBeenCalledWith('Failed to check whether a map can be inserted', checkError);
    expect(showRichMessageLocationPicker).not.toHaveBeenCalled();
  });

  test('stays quiet when the map check belongs to a flow the tab has left', async() => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    const {input} = mountComposer();
    const {location} = await openAttachMenu(input);
    const check = vi.fn(async(): Promise<boolean> => {throw makeError('MIDDLEWARE');});
    rootScope.managers.appMessagesManager.isRichMessageMapAvailable = check;
    simulateClick(location);

    await editorSettled(input);
    expect(check).toHaveBeenCalled();
    expect(toastNew).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  test.each(['article', 'location'] as const)('drops %s when a recording starts before the editor is ready', async(entry) => {
    const {input} = mountComposer();
    const startActive = vi.fn();
    Object.assign(input, {recordingController: {
      active: false,
      consumeLongPressSuppression: () => false,
      hasAnyRecorder: () => true,
      startActive,
      destroy: vi.fn()
    }});
    const items = await openAttachMenu(input);
    const ready = deferPostingState();
    simulateClick(items[entry]);
    await vi.waitFor(() => expect(editorOf(input)).toBeDefined(), LOAD);
    await (input as any).onBtnSendClick(new MouseEvent('click'));
    expect(startActive).toHaveBeenCalledTimes(1);
    ready();

    await editorSettled(input);
    expect(input.isRichMessageEditorExpanded()).toBe(false);
    expect(showRichMessageLocationPicker).not.toHaveBeenCalled();
    expect(toastNew).not.toHaveBeenCalled();
  });

  test.each(['article', 'location'] as const)('mounts no editor in a composer destroyed while %s loads it', async(entry) => {
    const {input} = mountComposer();
    const items = await openAttachMenu(input);
    simulateClick(items[entry]);
    const load: Promise<void> = (input as any).richMessageInputLoad;
    expect(load).toBeDefined();
    input.destroy();

    await load;
    expect(editorOf(input)).toBeUndefined();
    expect(showRichMessageLocationPicker).not.toHaveBeenCalled();
  });

  test('says so when Article, chosen before the editor is ready, turns out to be off', async() => {
    const {input} = mountComposer();
    const {location} = await openAttachMenu(input);
    const ready = deferPostingState();
    simulateClick(location);
    await vi.waitFor(() => expect(editorOf(input)).toBeDefined(), LOAD);
    simulateClick((await openAttachMenu(input)).article);
    ready(false);

    await editorSettled(input);
    expect(toastNew).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Error.AnError'});
    expect(input.isRichMessageEditorExpanded()).toBe(false);
    expect(showRichMessageLocationPicker).not.toHaveBeenCalled();
  });

  test.each(['article', 'location'] as const)('keeps a read-only field locked when %s loads the editor', async(entry) => {
    const {input} = mountComposer();
    const items = await openAttachMenu(input);
    // as `updateMessageInput` does where `send_plain` is not granted
    (input as any).setMessageInputEditable(false);
    simulateClick(items[entry]);

    await editorSettled(input);
    expect(input.messageInput.getAttribute('contenteditable')).toBe('false');
  });

  test('says why a read-only field of the loaded editor takes no text', async() => {
    const {input, chat} = mountComposer();
    input.messageInput.focus();
    await editorSettled(input);
    chat.isTemporaryThread = true;
    input.messageInput.contentEditable = 'false';
    simulateClick(input.messageInput);
    expect(toastNew).toHaveBeenCalledExactlyOnceWith({langPackKey: 'WaitForTopicCreation'});
  });

  test('does nothing in the chat moved to while the editor was loading', async() => {
    const {input, chat} = mountComposer();
    const {location} = await openAttachMenu(input);
    simulateClick(location);
    chat.peerId = 43 as PeerId;

    await vi.waitFor(() => expect((input as any).messageInputEditor).toBeDefined(), LOAD);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(showRichMessageLocationPicker).not.toHaveBeenCalled();
    expect(toastNew).not.toHaveBeenCalled();
  });
});
