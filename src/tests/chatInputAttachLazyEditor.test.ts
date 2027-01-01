import {mountComposer, openAttachMenu, type Setup} from '@/tests/helpers/attachMenuComposer';
import {afterEach, onTestFinished, vi} from 'vitest';
import type ChatInput from '@components/chat/input';
import rootScope from '@lib/rootScope';
import {toastNew} from '@components/toast';
import {registerHotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import contextMenuController from '@helpers/contextMenuController';
import showRichMessageLocationPicker from '@components/popups/richMessageLocation';
import {simulateClickEvent as simulateClick} from '@helpers/dom/clickEvent';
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

afterEach(() => {
  mocks.failLoad = false;
  mocks.showPremiumPopup.mockClear();
  vi.mocked(toastNew).mockClear();
  vi.mocked(showRichMessageLocationPicker).mockClear();
});

// the editor mounts under the app's top level, which holds nothing it needs here
registerHotReloadGuard({showPremiumPopup: mocks.showPremiumPopup});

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

describe('the attach menu around the lazy rich editor', () => {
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

  test('leaves Location out and logs why when the map availability cannot be read', async() => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    const mapError = new Error('offline');
    const {input} = mountComposer();
    rootScope.managers.appMessagesManager.isRichMessageMapAvailable = async() => {throw mapError;};
    const {article, location} = await openAttachMenu(input);
    expect(article).toBeDefined();
    expect(location).toBeUndefined();
    expect(error).toHaveBeenCalledWith('Failed to read the map availability', mapError);
  });

  test('choosing Article loads the editor and opens it expanded with the caret in it, keeping the text', async() => {
    const {input} = mountComposer();
    input.messageInput.textContent = 'kept';
    const {article} = await openAttachMenu(input);
    const toggle = vi.fn();
    input.emoticonsDropdown = {toggle} as any;
    const hideOtherHelpers = vi.fn();
    input.autocompleteHelperController.hideOtherHelpers = hideOtherHelpers;
    simulateClick(article);

    await vi.waitFor(() => expect(input.isRichMessageEditorExpanded()).toBe(true), LOAD);
    // the expanded editor covers what was open around the plain field
    expect(toggle).toHaveBeenCalledWith(false);
    expect(hideOtherHelpers).toHaveBeenCalled();
    input.emoticonsDropdown = undefined;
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
    const {input} = mountComposer();
    const onAttachClick = vi.spyOn(input as any, 'onAttachClick').mockImplementation(() => {});
    const {location} = await openAttachMenu(input);
    simulateClick(location);
    (input as any).attachMenuButtons.find((button: {richMessageAction: string}) => button.richMessageAction === 'document').onClick();
    expect(onAttachClick).toHaveBeenCalledWith(true);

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
      Object.assign(chat, {monoforumThreadId: 43});
      appImManager.dispatchEvent('peer_changing', chat);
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

  test('shows no menu over a screen opened while its own map check is pending', async() => {
    const {input, appImManager} = mountComposer();
    const available = deferredPromise<boolean>();
    const check = vi.fn(() => available);
    rootScope.managers.appMessagesManager.isRichMessageMapAvailable = check;
    simulateClick(input.attachMenu);
    await vi.waitFor(() => expect(check).toHaveBeenCalled());
    appImManager.dispatchEvent('chat_changing', {from: input.chat, to: {}});
    available.resolve(true);

    // past the frames the menu waits for before it shows
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(document.querySelector('.btn-menu.active')).toBeNull();
  });

  // through the real edit path, whose target is what a choice from the menu would write into
  async function startEditing(input: ChatInput, chat: ReturnType<typeof mountComposer>['chat']) {
    Object.assign(chat, {
      getMessage: () => ({_: 'message', mid: 1, peerId: chat.peerId, message: 'edited', pFlags: {}})
    });
    // the harness mounts no placeholder and no plate above the field
    (input as any).getPlaceholderParams = async(): Promise<undefined> => undefined;
    input.setTopInfo = vi.fn();
    await input.initMessageEditing(1);
    expect(input.editMsgId).toBe(1);
  }

  test('shows no menu where an edit starts while its map check is pending', async() => {
    const {input, chat} = mountComposer();
    const available = deferredPromise<boolean>();
    const check = vi.fn(() => available);
    rootScope.managers.appMessagesManager.isRichMessageMapAvailable = check;
    simulateClick(input.attachMenu);
    await vi.waitFor(() => expect(check).toHaveBeenCalled());
    await startEditing(input, chat);
    available.resolve(true);

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(document.querySelector('.btn-menu.active')).toBeNull();
  });

  test('closes the open menu when an edit starts, and inserts no place from it', async() => {
    const {input, chat} = mountComposer();
    const {location} = await openAttachMenu(input);
    await startEditing(input, chat);
    expect(document.querySelector('.btn-menu.active')).toBeNull();
    // the closed menu stays in the page while it fades out
    const load = vi.spyOn(input as any, 'ensureRichMessageInput');
    simulateClick(location);

    expect(load).not.toHaveBeenCalled();
    expect(showRichMessageLocationPicker).not.toHaveBeenCalled();
    expect(toastNew).not.toHaveBeenCalled();
  });

  test('rebuilds a menu reopened right after an edit closed it, without Location', async() => {
    const {input, chat} = mountComposer();
    await openAttachMenu(input);
    await startEditing(input, chat);
    // sooner than a closed menu is thrown away
    const {article, location} = await openAttachMenu(input);
    expect(article).toBeDefined();
    expect(location).toBeUndefined();
    expect(document.querySelectorAll('.btn-menu')).toHaveLength(1);
  });

  test('keeps a just closed menu shut over a screen opened while it reopens', async() => {
    const {input, appImManager} = mountComposer();
    await openAttachMenu(input);
    contextMenuController.close();
    const bots = deferredPromise<unknown[]>();
    const read = vi.fn(() => bots);
    rootScope.managers.appAttachMenuBotsManager.getAttachMenuBots = read as any;
    simulateClick(input.attachMenu);
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    appImManager.dispatchEvent('chat_changing', {from: input.chat, to: {}});
    bots.resolve([]);

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(document.querySelector('.btn-menu.active')).toBeNull();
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

  /** A draft of this chat saved elsewhere, as the server reports it. */
  const receiveDraft = () => rootScope.dispatchEventSingle('draft_updated', {
    peerId: 42 as PeerId,
    threadId: undefined,
    monoforumThreadId: undefined,
    draft: {_: 'draftMessage', pFlags: {}, message: 'from elsewhere', date: 1},
    force: false
  });
  const replaceField: [string, (input: ChatInput) => void, string][] = [
    ['a draft update arrives', () => receiveDraft(), 'from elsewhere'],
    ['a sent message clears the field', (input) => (input as any).clearInput(), '']
  ];

  test.each(replaceField)('still opens Article where %s while the editor loads', async(_name, replace, text) => {
    const {input} = mountComposer();
    const {article} = await openAttachMenu(input);
    simulateClick(article);
    replace(input);

    await editorSettled(input);
    await vi.waitFor(() => expect(input.isRichMessageEditorExpanded()).toBe(true), LOAD);
    await vi.waitFor(() => expect(input.messageInput.textContent).toBe(text), LOAD);
    expect(toastNew).not.toHaveBeenCalled();
  });

  test.each(replaceField)('still inserts the place where %s while the editor loads', async(_name, replace, text) => {
    const {input} = mountComposer();
    const {location} = await openAttachMenu(input);
    // the worker answers the map check a while later
    rootScope.managers.appMessagesManager.isRichMessageMapAvailable = () => new Promise((resolve) => setTimeout(resolve, 50, true));
    simulateClick(location);
    replace(input);

    await editorSettled(input);
    const editor = () => (input as any).messageInputEditor;
    await vi.waitFor(() => expect(editor().getRichMessage({draft: true}).input.blocks.map((block: {_: string}) => block._)).toContain('inputPageBlockMap'), LOAD);
    expect(showRichMessageLocationPicker).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(input.messageInput.textContent).toContain(text), LOAD);
    expect(toastNew).not.toHaveBeenCalled();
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

  test('logs why when the loading editor cannot read the posting state', async() => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => error.mockRestore());
    const stateError = new Error('offline');
    const {input} = mountComposer();
    const {article} = await openAttachMenu(input);
    rootScope.managers.appMessagesManager.getRichMessagePostingState = async() => {throw stateError;};
    simulateClick(article);

    await editorSettled(input);
    expect(error).toHaveBeenCalledWith('Failed to read the rich message posting state', stateError);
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
