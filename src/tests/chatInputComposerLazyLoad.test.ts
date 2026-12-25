import '@/tests/mocks/chatInputIntegrationUi';
import {onTestFinished, vi} from 'vitest';
import ChatInput from '@components/chat/input';
import {AppDraftsManager} from '@appManagers/appDraftsManager';
import debounce from '@helpers/schedulers/debounce';
import {ChatType} from '@components/chat/chatType';
import deferredPromise from '@helpers/cancellablePromise';
import rootScope from '@lib/rootScope';
import {appSettings, setAppSettingsSilent} from '@stores/appSettings';
import {toastNew} from '@components/toast';

const mocks = vi.hoisted(() => ({richComposerLoaded: vi.fn(), isMobileSafari: false}));

vi.mock('@environment/userAgent', async(importOriginal) => ({
  ...await importOriginal<typeof import('@environment/userAgent')>(),
  get IS_MOBILE_SAFARI() {return mocks.isMobileSafari;}
}));

vi.mock('@components/toast', () => ({toast: vi.fn(), toastNew: vi.fn()}));

vi.mock('@components/richMessageInput', () => {
  mocks.richComposerLoaded();
  return {default: vi.fn()};
});

test('loads the rich composer after input stays focused, not when a peer is opened', async() => {
  const chat = new EventTarget() as EventTarget & {peerId: number};
  chat.peerId = 42;
  const listeners = {
    add(target: EventTarget) {
      return (type: string, callback: EventListener) => target.addEventListener(type, callback);
    },
    removeAll() {}
  };
  const input = Object.assign(Object.create(ChatInput.prototype), {
    chat,
    className: 'chat-input-main',
    chatInput: document.createElement('div'),
    listenerSetter: listeners,
    middlewareHelper: {get: () => () => false}
  }) as ChatInput;

  vi.useFakeTimers();
  try {
    const ensureRichMessageInput = vi.spyOn(input as any, 'ensureRichMessageInput');
    (input as any).mountMessageInput();
    chat.peerId = 43;
    chat.dispatchEvent(new Event('setPeer'));
    expect(mocks.richComposerLoaded).not.toHaveBeenCalled();

    input.messageInput.dispatchEvent(new FocusEvent('focusin'));
    await vi.advanceTimersByTimeAsync(500);
    expect(ensureRichMessageInput).not.toHaveBeenCalled();

    input.messageInput.dispatchEvent(new FocusEvent('focusout'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(ensureRichMessageInput).not.toHaveBeenCalled();

    input.messageInput.dispatchEvent(new FocusEvent('focusin'));
    await vi.advanceTimersByTimeAsync(999);
    expect(ensureRichMessageInput).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(ensureRichMessageInput).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
    await vi.waitFor(() => expect(mocks.richComposerLoaded).toHaveBeenCalledTimes(1));

    input.messageInput.dispatchEvent(new Event('paste'));
    expect(ensureRichMessageInput).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
    listeners.removeAll();
    (input as any).inputField?.destroy();
  }
});

function focusPlainComposer() {
  vi.useFakeTimers();
  const previousManagers = rootScope.managers;
  const previousShortcut = appSettings.sendShortcut;
  setAppSettingsSilent('sendShortcut', 'enter');
  const sendText = vi.fn();
  const readAllHistory = vi.fn();
  rootScope.managers = {
    apiManager: {getConfig: async() => ({message_length_max: 4096})},
    appMessagesManager: {sendText, readAllHistory},
    appDraftsManager: {getDraft: vi.fn().mockResolvedValue(undefined)}
  } as unknown as typeof rootScope.managers;
  const chat = {
    type: ChatType.Chat,
    peerId: 42,
    appConfig: {},
    container: document.createElement('div'),
    bubbles: {
      getMiddleware: () => () => true,
      readAllHistory: (force?: boolean) => readAllHistory(chat.peerId, undefined, force)
    },
    getMessageSendingParams: () => ({peerId: chat.peerId})
  };
  const input = new ChatInput(chat as unknown as ChatInput['chat'], undefined, rootScope.managers as unknown as ChatInput['managers'], 'chat-input-main');
  Object.assign(input, {
    chatInput: document.createElement('div'),
    onMessageInput: vi.fn(),
    updateSendBtn: vi.fn(),
    clearHelper: vi.fn(),
    setEffect: vi.fn(),
    paidMessageInterceptor: {prepareStarsForPayment: vi.fn().mockResolvedValue(undefined)},
    autocompleteHelperController: {destroy: vi.fn()},
    placeholderParamsMiddlewareHelper: {destroy: vi.fn()}
  });
  const slowMode = vi.spyOn(ChatInput, 'showSlowModeTooltipIfNeeded').mockResolvedValue(false);
  const load = vi.spyOn(input as any, 'ensureRichMessageInput').mockResolvedValue(undefined);
  (input as any).mountMessageInput();
  document.body.append(input.newMessageWrapper);
  const field = input.messageInput;
  onTestFinished(() => {
    input.destroy();
    input.newMessageWrapper.remove();
    slowMode.mockRestore();
    rootScope.managers = previousManagers;
    setAppSettingsSilent('sendShortcut', previousShortcut);
    vi.useRealTimers();
  });
  const type = (text: string) => {
    field.textContent = text;
    field.dispatchEvent(new InputEvent('input'));
  };
  field.focus();
  type('hello');
  return {input, field, type, load, sendText, readAllHistory, slowMode, chat};
}

async function sendQuickly() {
  const {input, field, type, load, sendText} = focusPlainComposer();
  await vi.advanceTimersByTimeAsync(500);
  field.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', cancelable: true}));
  await vi.advanceTimersByTimeAsync(0);
  expect(sendText).toHaveBeenCalledWith(expect.objectContaining({text: 'hello'}));
  // Normal chats clear the field on the forced draft update following the send.
  await input.setDraft(undefined, true, true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(field.textContent).toBe('');
  expect(document.activeElement).toBe(field);
  expect(sendText).toHaveBeenCalledTimes(1);
  expect(load).not.toHaveBeenCalled();
  return {field, type, load};
}

test('a quick plain send defers loading until one second after the next edit', async() => {
  const {type, load} = await sendQuickly();
  type('n');
  await vi.advanceTimersByTimeAsync(500);
  type('next');
  await vi.advanceTimersByTimeAsync(499);
  expect(load).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(load).toHaveBeenCalledTimes(1);
});

test('refocusing after a quick send starts a fresh one-second delay', async() => {
  const {field, load} = await sendQuickly();
  field.blur();
  field.focus();
  await vi.advanceTimersByTimeAsync(999);
  expect(load).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(load).toHaveBeenCalledTimes(1);
});

test('a forced clear does not schedule a load for Safari internal refocus', async() => {
  mocks.isMobileSafari = true;
  try {
    const {input, field, load} = focusPlainComposer();
    await vi.advanceTimersByTimeAsync(500);

    await input.clearInput(false, false);
    expect(field.textContent).toBe('');
    expect(document.activeElement).toBe(field);
    await vi.advanceTimersByTimeAsync(1000);
    expect(load).not.toHaveBeenCalled();

    field.blur();
    field.focus();
    await vi.advanceTimersByTimeAsync(999);
    expect(load).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(load).toHaveBeenCalledTimes(1);
  } finally {
    mocks.isMobileSafari = false;
  }
});

test('a rejected send leaves the original focus delay active when the draft stays in the field', async() => {
  const {input, field, load, sendText} = focusPlainComposer();
  await vi.advanceTimersByTimeAsync(500);
  const rejected = Promise.reject(new Error('offline'));
  void rejected.catch(() => {});
  sendText.mockReturnValueOnce(rejected);

  await input.sendMessage();
  expect(field.textContent).toBe('hello');
  await vi.advanceTimersByTimeAsync(500);
  expect(field.textContent).toBe('hello');
  expect(load).toHaveBeenCalledTimes(1);
});

function sendThatFailsLater(sendText: ReturnType<typeof vi.fn>) {
  const pending = deferredPromise<void>();
  sendText.mockReturnValueOnce(pending);
  return async(error: unknown) => {
    pending.reject(error);
    await vi.advanceTimersByTimeAsync(0);
  };
}

test('a send that fails after its message was queued leaves the field empty', async() => {
  const {input, field, sendText} = focusPlainComposer();
  const fail = sendThatFailsLater(sendText);

  await input.sendMessage();
  await fail({type: 'CHAT_WRITE_FORBIDDEN', queued: true});
  expect(field.textContent).toBe('');
});

test('a send that fails before queuing keeps what was typed after it', async() => {
  const {input, field, type, sendText} = focusPlainComposer();
  const fail = sendThatFailsLater(sendText);

  await input.sendMessage();
  type('next');
  await fail(new Error('offline'));
  expect(field.textContent).toBe('next');
});

test('a send that fails before queuing saves the draft of a chat that was left', async() => {
  const {input, field, chat, sendText} = focusPlainComposer();
  const restoreDraft = vi.fn();
  Object.assign(rootScope.managers.appDraftsManager, {restoreDraft});
  const fail = sendThatFailsLater(sendText);

  await input.sendMessage();
  chat.peerId = 43;
  await fail(new Error('offline'));
  expect(field.textContent).toBe('');
  expect(restoreDraft).toHaveBeenCalledExactlyOnceWith(42, undefined, 'hello', [], undefined, rootScope.myId);
});

test('a send that fails before queuing stops waiting for its draft clear', async() => {
  const {input, sendText} = focusPlainComposer();
  const fail = sendThatFailsLater(sendText);

  await input.sendMessage();
  await fail(new Error('offline'));
  expect((input as any).takeOwnDraftUpdate(42, undefined, undefined, false, true)).toBe(false);
});

test('a send that fails in part restores only the unsent text, which the clear of the sent part leaves', async() => {
  const {input, field, sendText} = focusPlainComposer();
  vi.spyOn(rootScope.managers.apiManager, 'getConfig').mockResolvedValue({message_length_max: 3} as any);
  const fail = sendThatFailsLater(sendText);

  await input.sendMessage();
  await fail({type: 'OFFLINE', unsent: {text: 'lo', entities: [], messages: 1}});
  expect(field.textContent).toBe('lo');

  // the draft clear of the sent part is taken, and is the only one still waited for
  expect((input as any).takeOwnDraftUpdate(42, undefined, undefined, false, true)).toBe(true);
  expect((input as any).ownSends).toEqual([]);
});

test.each(['newer text', 'an edit'])('a failed send that finds %s in the field says its text is dropped', async(holding) => {
  const {input, field, type, sendText} = focusPlainComposer();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  onTestFinished(() => warn.mockRestore());
  vi.mocked(toastNew).mockClear();
  const fail = sendThatFailsLater(sendText);

  await input.sendMessage();
  if(holding === 'an edit') (input as any).editMsgId = 1;
  else type('next');
  await fail(new Error('offline'));
  expect(field.textContent).toBe(holding === 'an edit' ? '' : 'next');
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('unsent text dropped'), 42);
  expect(JSON.stringify(warn.mock.calls)).not.toContain('hello');
  expect(toastNew).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Error.AnError'});
});

test('a failed send whose chat was left and keeps no draft only logs the drop', async() => {
  const {input, chat, sendText} = focusPlainComposer();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  onTestFinished(() => warn.mockRestore());
  vi.mocked(toastNew).mockClear();
  chat.type = ChatType.Scheduled;
  const fail = sendThatFailsLater(sendText);

  await input.sendMessage(true);
  chat.peerId = 43;
  await fail(new Error('offline'));
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('unsent text dropped'), 42);
  expect(toastNew).not.toHaveBeenCalled();
});

test('a failed send recovered in another tab leaves what is being typed, which is saved', async() => {
  const {input, field, type} = focusPlainComposer();
  // the tabs share the worker's drafts, which hold none yet: this one saves 2.5 s after the last edit
  const drafts = new AppDraftsManager();
  Object.assign(drafts as any, {
    appStateManager: {storage: {set: vi.fn()}},
    rootScope: {myId: rootScope.myId, dispatchEvent: rootScope.dispatchEventSingle.bind(rootScope)},
    drafts: {}
  });
  const syncDraft = vi.fn();
  Object.assign(rootScope.managers.appDraftsManager, {getDraft: (peerId: PeerId) => drafts.getDraft(peerId), syncDraft});
  Object.assign(input, {appImManager: new EventTarget(), effect: (): undefined => undefined, saveDraftDebounced: debounce(() => input.saveDraft(), 2500, false, true)});
  (input as any).setChatListeners();
  type('typed here');
  (input as any).saveDraftDebounced();

  drafts.restoreDraft(42 as PeerId, undefined, 'unsent', [], undefined, rootScope.myId);
  await vi.advanceTimersByTimeAsync(0);
  expect(field.textContent).toBe('typed here');

  await vi.advanceTimersByTimeAsync(2500);
  expect(syncDraft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    peerId: 42,
    localDraft: expect.objectContaining({message: 'typed here'})
  }));
});

test('paste after a quick send requests the editor immediately', async() => {
  const {field, load} = await sendQuickly();
  field.dispatchEvent(new Event('paste'));
  expect(load).toHaveBeenCalledTimes(1);
});

test.each(['cancelled', 'failed'])('a %s send keeps the original focus delay', async(outcome) => {
  const {input, load, slowMode, sendText} = focusPlainComposer();
  await vi.advanceTimersByTimeAsync(500);
  if(outcome === 'failed') {
    slowMode.mockRejectedValueOnce(new Error('offline'));
    await expect(input.sendMessage()).rejects.toThrow('offline');
  } else {
    slowMode.mockResolvedValueOnce(true);
    await input.sendMessage();
  }
  expect(sendText).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(500);
  expect(load).toHaveBeenCalledTimes(1);
});

test.each(['edit', 'refocus'])('a pending send cannot cancel loading after a new %s', async(change) => {
  const {input, field, type, load} = focusPlainComposer();
  await vi.advanceTimersByTimeAsync(500);
  await input.sendMessage();
  if(change === 'edit') {
    type('hello!');
    type('hello');
  } else {
    field.blur();
    field.focus();
  }
  await vi.advanceTimersByTimeAsync(500);
  // the send's own draft clear comes back only now, and is not the next message's
  expect((input as any).takeOwnDraftUpdate(42, undefined, undefined, false, true)).toBe(true);
  await vi.advanceTimersByTimeAsync(500);
  expect(load).toHaveBeenCalledTimes(1);
});

test('a send completing after a peer switch still runs the existing completion handler', async() => {
  const {input, slowMode, chat, readAllHistory} = focusPlainComposer();
  const pending = deferredPromise<boolean>();
  slowMode.mockReturnValueOnce(pending);
  const sending = input.sendMessage();
  await vi.advanceTimersByTimeAsync(500);
  chat.peerId = 43;
  pending.resolve(false);
  await sending;
  expect(readAllHistory).toHaveBeenCalledWith(43, undefined, true);
});

test('destroying a focused composer cancels its pending load', async() => {
  const {input, load} = focusPlainComposer();
  input.destroy();
  await vi.advanceTimersByTimeAsync(1000);
  expect(load).not.toHaveBeenCalled();
});

test('keeps chat input accessories mounted before the rich composer loads', () => {
  const row = document.createElement('div');
  const content = document.createElement('div');
  const before = document.createElement('button');
  const after = document.createElement('button');
  row.append(content);
  const input = Object.assign(Object.create(ChatInput.prototype), {
    newMessageWrapper: row,
    messageInputAccessoriesBefore: [before],
    messageInputAccessoriesAfter: [after]
  }) as ChatInput;

  expect(typeof (input as any).mountMessageInputAccessories).toBe('function');
  (input as any).mountMessageInputAccessories();

  expect([...row.children]).toEqual([before, content, after]);
});
