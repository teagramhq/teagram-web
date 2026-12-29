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

const mocks = vi.hoisted(() => ({editorLoaded: vi.fn(), failLoad: false}));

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
registerHotReloadGuard({});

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
  input.excludeParts = {reply: true, emoticons: true, mentionButton: true, scheduled: true, replyMarkup: true, botCommands: true};
  Object.assign(input, {
    chatInput: document.createElement('div'),
    rowsWrapper: document.createElement('div'),
    editMsgId,
    emoticonsDropdown: undefined,
    controlContainer: document.createElement('div'),
    appImManager: new EventTarget(),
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
  });
  return {input, chat};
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
