import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import ChatInput from '@components/chat/input';
import {ChatType} from '@components/chat/chatType';
import {registerChatInputEditor} from '@components/chat/inputEditor/registry';
import type {ChatInputEditor} from '@components/chat/inputEditor/types';
import rootScope from '@lib/rootScope';
import deferredPromise from '@helpers/cancellablePromise';
import {PAYMENT_REJECTED} from '@components/chat/paidMessagesInterceptor';
import type {DraftMessage, Message, MessageEntity, RichMessage} from '@layer';
import type {AppManagers} from '@lib/managers';
import apiManagerProxy from '@lib/apiManagerProxy';
import {createProxiedManagersForAccount} from '@lib/getProxiedManagers';
import confirmReactionQueued from '@components/stories/confirmReactionQueued';

vi.mock('@lib/appImManager', () => ({AppImManager: class {}, APP_TABS: {}, default: {}}));

const mocks = vi.hoisted(() => ({reply: vi.fn(), toast: vi.fn(), makeFocused: vi.fn(), frames: [] as Array<() => void>}));
vi.mock('@helpers/schedulers', async(importOriginal) => ({
  ...await importOriginal<typeof import('@helpers/schedulers')>(),
  fastRaf: (callback: () => void) => mocks.frames.push(callback)
}));
vi.mock('@components/wrappers/messageForReply', () => ({default: mocks.reply}));
vi.mock('@lib/richTextProcessor/wrapDraftText', () => ({default: () => document.createDocumentFragment()}));
vi.mock('@components/toast', () => ({toast: mocks.toast, toastNew: mocks.toast}));
vi.mock('@helpers/dom/richInputHandler', () => ({default: {getInstance: () => ({makeFocused: mocks.makeFocused})}}));

const completeRichMessage: RichMessage = {
  _: 'richMessage', pFlags: {}, photos: [], documents: [],
  blocks: [{_: 'pageBlockParagraph', text: {_: 'textPlain', text: 'Rich'}}]
};

beforeEach(() => {
  mocks.reply.mockReset().mockResolvedValue(document.createDocumentFragment());
  mocks.toast.mockReset();
  mocks.makeFocused.mockReset();
  mocks.frames.length = 0;
});

function setup(partial = false) {
  const message = {
    message: 'Message', peerId: 42, mid: 1,
    rich_message: partial ? {...completeRichMessage, pFlags: {part: true}} : undefined
  } as unknown as Message.message;
  let current = true;
  const host = {
    messageEditingGeneration: 0,
    inputValueGeneration: 0,
    chat: {peerId: 42, threadId: 1, getMessage: vi.fn((_mid: number) => message)},
    managers: {appMessagesManager: {getRichMessage: vi.fn(async() => completeRichMessage)}},
    getMiddleware: () => () => current,
    messageInput: {isContentEditable: true, innerHTML: ''},
    inputField: undefined as any,
    richMessageInput: undefined as any,
    ensureRichMessageInput: vi.fn(async() => {}),
    getPlaceholderParams: vi.fn(async(_editing: boolean) => ({key: 'Message' as const})),
    setMessageInputEditable: vi.fn((editable: boolean) => {}),
    updateMessageInputPlaceholder: vi.fn(() => ({oldKey: 'Message', oldArgs: []})),
    editMsgId: undefined as number,
    editMessage: undefined as Message.message,
    restoreInputLock: undefined as (() => void),
    setTopInfo: vi.fn(),
    setReplyTo: vi.fn(),
    btnSuggestPost: document.createElement('button'),
    canShowSuggestPostButton: () => false,
    inputState: {set: vi.fn()},
    setCurrentHover: vi.fn(),
    saveDraftDebounced: vi.fn(),
    clearInput: vi.fn(),
    attachChoice: {clean: vi.fn()}
  };
  const input = host as unknown as ChatInput;
  Object.defineProperty(host, 'messageInputEditor', {get: () => host.richMessageInput?.editor});
  host.setMessageInputEditable.mockImplementation(editable => host.messageInput.isContentEditable = editable);
  host.setTopInfo.mockImplementation(() => ChatInput.prototype.clearHelper.call(input, 'edit', true));
  return {
    host,
    message,
    edit: (mid = 1) => ChatInput.prototype.initMessageEditing.call(input, mid),
    cancel: () => ChatInput.prototype.clearHelper.call(input),
    destroy: () => current = false
  };
}

for(const stage of ['rich', 'reply', 'placeholder'] as const) for(const interruption of ['peer', 'thread', 'cancel', 'destroy', 'typed', 'new-value'] as const) {
  test(`ignores ${stage} completion after ${interruption}`, async() => {
    const pending = deferredPromise<any>();
    const {host, edit, cancel, destroy} = setup(stage === 'rich');
    const operation = stage === 'rich' ? host.managers.appMessagesManager.getRichMessage :
      stage === 'reply' ? mocks.reply : host.getPlaceholderParams;
    operation.mockReturnValueOnce(pending);
    if(stage === 'placeholder') host.messageInput.isContentEditable = false;
    const task = edit();
    await vi.waitFor(() => expect(operation).toHaveBeenCalled());
    if(interruption === 'peer') host.chat.peerId = 43;
    if(interruption === 'thread') host.chat.threadId = 2;
    if(interruption === 'cancel') cancel();
    if(interruption === 'destroy') destroy();
    if(interruption === 'typed') host.messageInput.innerHTML = 'Typed while loading';
    if(interruption === 'new-value') ++host.inputValueGeneration;
    pending.resolve(stage === 'rich' ? completeRichMessage : stage === 'reply' ? document.createDocumentFragment() : {key: 'Message'});
    await task;
    expect(host.setTopInfo).not.toHaveBeenCalled();
    expect(host.setMessageInputEditable).not.toHaveBeenCalled();
    expect(host.editMsgId).toBeUndefined();
    expect(mocks.toast).not.toHaveBeenCalled();
  });
}

test('only opens the newest requested message', async() => {
  const pending = deferredPromise<RichMessage>();
  const {host, message, edit} = setup(true);
  host.managers.appMessagesManager.getRichMessage.mockReturnValueOnce(pending);
  const first = edit();
  const secondMessage: Message.message = {...message, mid: 2, rich_message: undefined};
  host.chat.getMessage.mockReturnValueOnce(secondMessage);
  await edit(2);
  pending.resolve(completeRichMessage);
  await first;
  expect(host.setTopInfo).toHaveBeenCalledTimes(1);
  expect(host.setTopInfo.mock.calls[0][0].message).toBe(secondMessage);
  expect(host.editMsgId).toBe(2);
});

test('uses the full rich message for preview and editing after fetch', async() => {
  const {host, message, edit} = setup(true);
  await edit();
  expect(mocks.reply.mock.calls[0][0].message.rich_message).toBe(completeRichMessage);
  expect(host.setTopInfo).toHaveBeenCalledTimes(1);
  expect(host.setTopInfo.mock.calls[0][0].richMessage).toBe(completeRichMessage);
  expect(message.rich_message).toBe(completeRichMessage);
  expect(host.editMsgId).toBe(1);
});

test('does not open a rich edit when the composer load resolves without an editor', async() => {
  const {host, edit} = setup(true);
  host.inputField = {input: host.messageInput} as any;
  const ensureRichMessageInput = host.ensureRichMessageInput;
  ensureRichMessageInput.mockResolvedValue(undefined);

  try {
    await edit();
    expect(ensureRichMessageInput).toHaveBeenCalledOnce();
    expect(host.setTopInfo).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
  } finally {
    ensureRichMessageInput.mockReset();
  }
});

test('stops restoring a rich message when the composer load resolves without an editor', async() => {
  const messageInput = document.createElement('div');
  const ensureRichMessageInput = vi.fn().mockResolvedValue(undefined);
  const host: any = {
    appliedInputDraft: undefined,
    getMiddleware: () => () => true,
    inputField: {input: messageInput},
    inputValueGeneration: 0,
    messageInput,
    richMessageInput: undefined,
    setInputValue: vi.fn(),
    ensureRichMessageInput
  };

  expect(ChatInput.prototype.setInputValue.call(host as any, '', true, false, undefined, completeRichMessage)).toBe(true);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(ensureRichMessageInput).toHaveBeenCalledOnce();
  expect(mocks.toast).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
  expect(host.setInputValue).not.toHaveBeenCalled();
});

test('does not insert an emoji into a different peer after the composer loads', async() => {
  const pending = deferredPromise<void>();
  const messageInput = document.createElement('div');
  const replaceSelection = vi.fn();
  const editor = {
    getRichValue: () => ({value: '', entities: [] as MessageEntity[], caretPos: -1}),
    replaceSelection,
    replaceTextRange: vi.fn()
  };
  const host: any = {
    canSendPlain: () => true,
    chat: {peerId: 42},
    ensureRichMessageInput: vi.fn(() => pending),
    getMiddleware: () => () => true,
    inputField: {input: messageInput},
    inputValueGeneration: 0,
    messageInput,
    richMessageInput: undefined
  };
  Object.defineProperty(host, 'messageInputEditor', {get: () => host.richMessageInput?.editor});
  (host as any).insertAtCaret = (...args: Parameters<ChatInput['insertAtCaret']>) =>
    ChatInput.prototype.insertAtCaret.apply(host as unknown as ChatInput, args);

  ChatInput.prototype.insertAtCaret.call(host as any, '🙂');
  host.chat.peerId = 43;
  host.richMessageInput = {editor} as any;
  pending.resolve();
  await pending;
  await new Promise(resolve => setTimeout(resolve, 0));

  expect(replaceSelection).not.toHaveBeenCalled();
});

test('inserts into text typed while the composer loads', async() => {
  const pending = deferredPromise<void>();
  const messageInput = document.createElement('div');
  const editor = {
    getRichValue: () => ({value: messageInput.textContent || '', entities: [] as MessageEntity[], caretPos: -1}),
    replaceSelection: vi.fn((text: string) => {messageInput.textContent += text;})
  };
  const unregister = registerChatInputEditor(messageInput, editor as unknown as ChatInputEditor);
  const host: any = {
    canSendPlain: () => true,
    chat: {peerId: 42, threadId: 1},
    ensureRichMessageInput: vi.fn(() => pending),
    getMiddleware: () => () => true,
    inputField: {input: messageInput},
    inputValueGeneration: 0,
    messageInput,
    richMessageInput: undefined
  };
  Object.defineProperty(host, 'messageInputEditor', {get: () => host.richMessageInput?.editor});
  host.insertAtCaret = (...args: Parameters<ChatInput['insertAtCaret']>) =>
    ChatInput.prototype.insertAtCaret.apply(host as ChatInput, args);

  try {
    ChatInput.prototype.insertAtCaret.call(host, '🙂');
    messageInput.textContent = 'Typed while loading';
    host.richMessageInput = {editor, richReady: Promise.resolve()};
    pending.resolve();
    await pending;
    await vi.waitFor(() => expect(editor.replaceSelection).toHaveBeenCalledWith('🙂', undefined));
    expect(messageInput.textContent).toBe('Typed while loading🙂');
  } finally {
    unregister();
  }
});

test('reports when a queued insert load resolves without an editor', async() => {
  const messageInput = document.createElement('div');
  const ensureRichMessageInput = vi.fn().mockResolvedValue(undefined);
  const host: any = {
    canSendPlain: () => true,
    chat: {peerId: 42, threadId: 1},
    ensureRichMessageInput,
    getMiddleware: () => () => true,
    inputField: {input: messageInput},
    inputValueGeneration: 0,
    messageInput,
    richMessageInput: undefined,
    insertAtCaret: vi.fn()
  };
  Object.defineProperty(host, 'messageInputEditor', {get: () => host.richMessageInput?.editor});

  ChatInput.prototype.insertAtCaret.call(host, '🙂');
  await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledWith({langPackKey: 'Error.AnError'}));
  expect(ensureRichMessageInput).toHaveBeenCalledOnce();
  expect(host.richMessageInput).toBeUndefined();
  expect(host.insertAtCaret).not.toHaveBeenCalled();
});

test('logs and reports a queued insert error after the editor loads', async() => {
  const pending = deferredPromise<void>();
  const messageInput = document.createElement('div');
  const error = new Error('INSERT_FAILED');
  const logError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const host: any = {
    canSendPlain: () => true,
    chat: {peerId: 42, threadId: 1},
    ensureRichMessageInput: vi.fn(() => pending),
    getMiddleware: () => () => true,
    inputField: {input: messageInput},
    inputValueGeneration: 0,
    messageInput,
    richMessageInput: undefined,
    insertAtCaret: vi.fn(() => {throw error;})
  };
  Object.defineProperty(host, 'messageInputEditor', {get: () => host.richMessageInput?.editor});

  ChatInput.prototype.insertAtCaret.call(host, '🙂');
  host.richMessageInput = {editor: {}, richReady: Promise.resolve()};
  pending.resolve();

  await vi.waitFor(() => expect(logError).toHaveBeenCalledWith('Failed to insert into the rich message composer', error));
  expect(mocks.toast).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
  expect(host.insertAtCaret).toHaveBeenCalledWith('🙂', undefined, true, undefined);
  logError.mockRestore();
});

test('logs and reports a rich-message restore error after the editor loads', async() => {
  const pending = deferredPromise<void>();
  const messageInput = document.createElement('div');
  const error = new Error('RESTORE_FAILED');
  const logError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const editor = {
    getRichValue: () => ({value: '', entities: [] as MessageEntity[]}),
    setRichMessage: vi.fn(() => {throw error;})
  };
  const host: any = {
    appliedInputDraft: undefined,
    getMiddleware: () => () => true,
    inputField: {input: messageInput},
    inputValueGeneration: 0,
    messageInput,
    richMessageInput: undefined,
    ensureRichMessageInput: vi.fn(() => pending)
  };
  Object.defineProperty(host, 'messageInputEditor', {get: () => host.richMessageInput?.editor});
  host.setInputValue = (...args: Parameters<ChatInput['setInputValue']>) =>
    ChatInput.prototype.setInputValue.apply(host, args);

  ChatInput.prototype.setInputValue.call(host, '', true, false, undefined, completeRichMessage);
  host.richMessageInput = {editor, richReady: Promise.resolve(), prepareForRichMessage: vi.fn()};
  pending.resolve();

  await vi.waitFor(() => expect(logError).toHaveBeenCalledWith('Failed to restore rich message in the composer', error));
  expect(mocks.toast).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
  expect(editor.setRichMessage).toHaveBeenCalledWith(completeRichMessage);
  logError.mockRestore();
});

test.each([false, true])('reports only a current fetch error (stale=%s)', async(stale) => {
  const pending = deferredPromise<RichMessage>();
  const {host, edit, cancel} = setup(true);
  host.managers.appMessagesManager.getRichMessage.mockReturnValueOnce(pending);
  const task = edit();
  if(stale) cancel();
  pending.reject(new Error('FETCH_FAILED'));
  await task;
  expect(mocks.toast).toHaveBeenCalledTimes(stale ? 0 : 1);
  expect(host.setTopInfo).not.toHaveBeenCalled();
});

test('keeps the next edit writable when replacing an edit that temporarily unlocked the input', async() => {
  const {host, edit} = setup();
  host.restoreInputLock = () => host.messageInput.isContentEditable = false;
  await edit();
  expect(host.getPlaceholderParams).toHaveBeenCalledWith(true);
  expect(host.messageInput.isContentEditable).toBe(true);
  expect(host.restoreInputLock).toBeDefined();
  host.restoreInputLock();
  expect(host.messageInput.isContentEditable).toBe(false);
});


for(const interruption of ['peer', 'new-value', 'typed'] as const) test(`does not apply a stale draft frame after ${interruption}`, () => {
  let current = true;
  const host = {
    inputValueGeneration: 0,
    getMiddleware: () => () => current,
    messageInput: document.createElement('div'),
    clearInput: vi.fn(),
    setEffect: vi.fn(),
    getCurrentInputAsDraft: (): undefined => undefined,
    onMessageInput: vi.fn()
  };
  const input = host as unknown as ChatInput;
  const draft = {_: 'draftMessage', pFlags: {}, message: 'Old', date: 0, effect: '1'} as DraftMessage.draftMessage;
  expect(ChatInput.prototype.setInputValue.call(input, 'Old', true, false, draft)).toBe(true);
  const oldFrame = mocks.frames[mocks.frames.length - 1];
  if(interruption === 'peer') current = false;
  else if(interruption === 'typed') host.messageInput.textContent = 'Typed';
  else ChatInput.prototype.setInputValue.call(input, 'New', true, false, {...draft, effect: '2'});
  oldFrame();
  expect(host.setEffect).not.toHaveBeenCalled();
  expect(host.onMessageInput).not.toHaveBeenCalled();
  if(interruption === 'new-value') {
    mocks.frames[mocks.frames.length - 1]();
    expect(host.setEffect).toHaveBeenCalledWith('2');
    expect(host.onMessageInput).toHaveBeenCalledTimes(1);
  }
});


for(const interruption of ['peer', 'typed', 'new-value'] as const) test(`does not replace input with a fetched draft after ${interruption}`, async() => {
  let current = true;
  const pending = deferredPromise<DraftMessage.draftMessage>();
  const host = {
    inputValueGeneration: 0,
    getMiddleware: () => () => current,
    chat: {type: ChatType.Chat, peerId: 42, threadId: 1},
    messageInput: document.createElement('div'),
    managers: {appDraftsManager: {getDraft: () => pending}},
    getCurrentInputAsDraft: (): DraftMessage.draftMessage | undefined => undefined,
    setInputValue: vi.fn(() => true)
  };
  const task = ChatInput.prototype.setDraft.call(host as unknown as ChatInput, undefined, false);
  if(interruption === 'peer') current = false;
  if(interruption === 'typed') host.messageInput.textContent = 'Typed while loading';
  if(interruption === 'new-value') ++host.inputValueGeneration;
  pending.resolve({_: 'draftMessage', pFlags: {}, message: 'Old draft', date: 0});
  await task;
  expect(host.setInputValue).not.toHaveBeenCalled();
});


function setupSending() {
  const previousManagers = rootScope.managers;
  const sendText = vi.fn();
  const forwardMessages = vi.fn(async(_options: {mids: number[]}): Promise<undefined> => undefined);
  const getConfig = vi.fn(async() => ({message_length_max: 4096}));
  const pay = vi.fn(async(): Promise<undefined> => undefined);
  const managers = {
    appMessagesManager: {
      sendText, forwardMessages,
      getMessageByPeer: vi.fn(async() => ({pFlags: {}})),
      getRichMessagePostingState: async() => ({allowed: true}),
      validateRichMessage: async() => ({valid: true})
    },
    apiManager: {getConfig}
  };
  rootScope.managers = managers as unknown as typeof rootScope.managers;
  const slowMode = vi.spyOn(ChatInput, 'showSlowModeTooltipIfNeeded').mockResolvedValue(false);
  const options: Parameters<typeof ChatInput.sendMessageWithForward>[0] = {
    sendingParams: {peerId: 42 as PeerId},
    chatType: ChatType.Chat,
    slowModeParams: {peerId: 42 as PeerId, managers: managers as unknown as AppManagers, element: document.createElement('div')},
    paidMessageInterceptor: {prepareStarsForPayment: pay} as unknown as Parameters<typeof ChatInput.sendMessageWithForward>[0]['paidMessageInterceptor']
  };
  return {
    options, sendText, forwardMessages, getConfig, pay, slowMode,
    restore() {slowMode.mockRestore(); rootScope.managers = previousManagers;}
  };
}

test('sends plain text typed before the rich editor attaches', async() => {
  const input = document.createElement('div');
  input.textContent = 'Typed before editor load';
  const sending = setupSending();
  try {
    const result = await ChatInput.sendMessageWithForward({
      ...sending.options,
      inputField: {input} as unknown as Parameters<typeof ChatInput.sendMessageWithForward>[0]['inputField']
    });
    expect(result && result.value).toBe('Typed before editor load');
    expect(sending.sendText).toHaveBeenCalledTimes(1);
    expect(sending.sendText.mock.calls[0][0].text).toBe('Typed before editor load');
  } finally {
    sending.restore();
  }
});

test.each([false, true])('does not read a changed rich document after waiting for code detection (changed=%s)', async(changed) => {
  const pending = deferredPromise<void>();
  const input = document.createElement('div');
  let revision = 1;
  let value = 'Original';
  const editor = {
    isEmpty: () => false,
    hasPendingRichMediaUploads: () => false,
    captureSelection: () => ({revision}),
    resolveAutoCodeLanguages: () => pending,
    getRichValue: () => ({value, entities: [] as MessageEntity[], caretPos: -1}),
    getLegacyValueIfLossless: (): undefined => undefined,
    getRichMessage: () => ({
      input: {_: 'inputRichMessage', pFlags: {}, blocks: [{_: 'pageBlockParagraph', text: {_: 'textPlain', text: value}}]},
      output: {...completeRichMessage, blocks: [{_: 'pageBlockParagraph', text: {_: 'textPlain', text: value}}]}
    })
  };
  const unregister = registerChatInputEditor(input, editor as unknown as ChatInputEditor);
  const sending = setupSending();
  try {
    const task = ChatInput.sendMessageWithForward({
      ...sending.options,
      inputField: {input} as unknown as Parameters<typeof ChatInput.sendMessageWithForward>[0]['inputField']
    });
    if(changed) {++revision; value = 'New chat draft';}
    pending.resolve();
    await task;
    expect(sending.sendText).toHaveBeenCalledTimes(changed ? 0 : 1);
    if(!changed) expect(sending.sendText.mock.calls[0][0].richMessage.input.blocks[0].text.text).toBe('Original');
  } finally {
    sending.restore();
    unregister();
  }
});


for(const interruption of ['none', 'peer', 'typed', 'rewritten', 'new-edit'] as const) test(`only cleans the submitted composer after send (interruption=${interruption})`, async() => {
  const pending = deferredPromise<void>();
  const send = vi.spyOn(ChatInput, 'sendMessageWithForward').mockImplementationOnce(async({onSending}) => {
    await pending;
    onSending(1);
    return {value: 'Submitted', messageCount: 1, queued: Promise.resolve(true), unqueued: Promise.resolve(undefined)};
  });
  let current = true;
  let revision = 1;
  const input = document.createElement('div');
  input.textContent = 'Submitted';
  const host = Object.assign(Object.create(ChatInput.prototype), {
    editMsgId: undefined as number,
    inputValueGeneration: 0,
    ownSends: [],
    getMiddleware: () => () => current,
    messageInput: input,
    richMessageInput: {
      editor: {captureSelection: () => ({revision}), isEmpty: () => false, getLegacyValueIfLossless: () => ({})},
      field: {input}
    },
    effect: (): undefined => undefined,
    chat: {type: ChatType.Chat, peerId: 42, getMessageSendingParams: () => ({peerId: 42}), bubbles: {readAllHistory: vi.fn()}},
    managers: {appEmojiManager: {pushRecentEmoji: vi.fn()}},
    verifyEphemeralCommand: () => true,
    checkWelcomeMessagesLimit: () => Promise.resolve(true),
    getDefaultParamsForSlowModeTooltip: () => ({}),
    clearInput: vi.fn(),
    clearHelper: vi.fn(),
    setMessageInputExpanded: vi.fn(),
    updateSendBtn: vi.fn()
  }) as any;
  try {
    const task = host.sendMessage();
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    if(interruption === 'peer') current = false;
    if(interruption === 'typed') ++revision, input.textContent = 'Submitted and more';
    if(interruption === 'rewritten') ++revision, input.textContent = 'Something else';
    if(interruption === 'new-edit') host.editMsgId = 2;
    pending.resolve();
    await task;
    // the field goes whole, with what was typed while it was checked; one gone or holding an edit stays
    const left = interruption !== 'peer' && interruption !== 'new-edit';
    expect(host.clearInput).toHaveBeenCalledTimes(left ? 1 : 0);
    expect(host.chat.bubbles.readAllHistory).toHaveBeenCalledTimes(left ? 1 : 0);
  } finally {
    send.mockRestore();
  }
});


test.each([
  {name: 'plain', text: 'Scheduled', expected: 1},
  {name: 'long plain', text: 'x'.repeat(5000), expected: 2},
  {name: 'rich', text: 'Rich', expected: 1},
  {name: 'forwarding', text: '', expected: 2},
  {name: 'empty', text: '', expected: 0}
])('counts queued $name messages without immediate slow-mode/payment checks', async({name, text, expected}) => {
  const sending = setupSending();
  try {
    const result = await ChatInput.sendMessageWithForward({
      ...sending.options,
      chatType: ChatType.Scheduled,
      text: {text},
      forwarding: name === 'forwarding' ? {[51 as PeerId]: [11, 12]} : undefined,
      sendTextParams: name === 'rich' ? {richMessage: {
        input: {_: 'inputRichMessage', pFlags: {}, blocks: completeRichMessage.blocks},
        output: completeRichMessage
      }} : undefined
    });
    expect(result && result.messageCount).toBe(expected);
    expect(sending.sendText).toHaveBeenCalledTimes(text ? 1 : 0);
    expect(sending.forwardMessages).toHaveBeenCalledTimes(name === 'forwarding' ? 1 : 0);
    expect(sending.slowMode).not.toHaveBeenCalled();
    expect(sending.pay).not.toHaveBeenCalled();
  } finally {sending.restore();}
});

test('keeps the submitted forwarding selection stable while preparation waits', async() => {
  const sending = setupSending();
  const pending = deferredPromise<{message_length_max: number}>();
  sending.getConfig.mockReturnValueOnce(pending);
  const forwarding = {[51 as PeerId]: [11, 12]};
  try {
    const task = ChatInput.sendMessageWithForward({...sending.options, forwarding});
    forwarding[51].push(13);
    pending.resolve({message_length_max: 4096});
    await task;
    expect(sending.pay).toHaveBeenCalledWith(2);
    expect(sending.forwardMessages.mock.calls[0][0].mids).toEqual([11, 12]);
  } finally {sending.restore();}
});

test.each([
  {name: 'sent', text: 'x'.repeat(5000), forwarding: true, expected: [[2]]},
  {name: 'only forwarded', text: '', forwarding: true, expected: [[0]]},
  {name: 'stopped by slow mode', text: 'a', slowMode: true, expected: []},
  {name: 'not paid for', text: 'a', rejected: true, expected: []},
  {name: 'empty', text: '', expected: []}
])('lets the field go once the checks are through, right before anything goes ($name)', async({text, forwarding, slowMode, rejected, expected}) => {
  const sending = setupSending();
  if(slowMode) sending.slowMode.mockResolvedValueOnce(true);
  if(rejected) sending.pay.mockResolvedValueOnce(PAYMENT_REJECTED as never);
  const onSending = vi.fn();
  try {
    await ChatInput.sendMessageWithForward({
      ...sending.options,
      text: {text},
      forwarding: forwarding ? {[51 as PeerId]: [11]} : undefined,
      onSending
    });
    expect(onSending.mock.calls).toEqual(expected);
    const sent = [...sending.sendText.mock.invocationCallOrder, ...sending.forwardMessages.mock.invocationCallOrder];
    expect(sent).toHaveLength(expected.length && (text ? 1 : 0) + (forwarding ? 1 : 0));
    sent.forEach((order) => expect(onSending.mock.invocationCallOrder[0]).toBeLessThan(order));
  } finally {sending.restore();}
});

test('looks the forwarded messages up before the field goes, so that everything goes at once', async() => {
  const sending = setupSending();
  const order: string[] = [];
  const lookups = [deferredPromise<object>(), deferredPromise<object>()];
  const managers = rootScope.managers as any;
  managers.appMessagesManager.getMessageByPeer = vi.fn(() => lookups[managers.appMessagesManager.getMessageByPeer.mock.calls.length - 1]);
  sending.sendText.mockImplementation(() => order.push('text'));
  sending.forwardMessages.mockImplementation(async() => (order.push('forward'), undefined));
  try {
    const task = ChatInput.sendMessageWithForward({
      ...sending.options,
      text: {text: 'with forwards'},
      forwarding: {[51 as PeerId]: [11], [52 as PeerId]: [12]},
      onSending: () => order.push('field let go')
    });
    await vi.waitFor(() => expect(managers.appMessagesManager.getMessageByPeer).toHaveBeenCalledTimes(2));
    expect(order).toEqual([]);
    lookups.forEach((lookup) => lookup.resolve({pFlags: {}}));
    await task;
    expect(order).toEqual(['field let go', 'text', 'forward', 'forward']);
  } finally {sending.restore();}
});

test.each([
  {name: 'the part after a queued one', fails: [false, true], unsent: {text: 'def', offset: 0, messages: 1}},
  {name: 'the part before a queued one', fails: [true, false], unsent: {text: 'abc ', offset: 0, messages: 1}},
  {name: 'every part', fails: [true, true], unsent: {text: 'abc def', offset: 4, messages: 2}}
])('hands back only the text that reached no message when it goes in parts ($name fails)', async({fails, unsent}) => {
  const sending = setupSending();
  const managers = rootScope.managers as any;
  managers.appMessagesManager.sendOther = vi.fn();
  managers.apiManager.getAppConfig = vi.fn(async() => ({}));
  for(const failed of fails) {
    sending.sendText.mockImplementationOnce(() => Promise.reject(failed ? {type: 'OFFLINE'} : {type: 'CHAT_WRITE_FORBIDDEN', queued: true}));
  }
  const onUnsent = vi.fn();
  try {
    await ChatInput.sendMessageWithForward({
      ...sending.options,
      slowModeParams: {...sending.options.slowModeParams, messageMaxLength: 4},
      text: {text: 'abc def', entities: [{_: 'messageEntityBold', offset: 4, length: 3}]},
      media: {_: 'inputMediaEmpty'},
      onUnsent
    });
    await vi.waitFor(() => expect(onUnsent).toHaveBeenCalled());
    const entities = unsent.text.includes('def') ? [{_: 'messageEntityBold', offset: unsent.offset, length: 3}] : [];
    expect(onUnsent).toHaveBeenCalledExactlyOnceWith({text: unsent.text, entities, messages: unsent.messages}, undefined);
    // a queued part is not waited for: it could keep the unsent text back for as long as its request takes
    expect(sending.sendText.mock.calls.map(([{settleOnQueued}]) => settleOnQueued)).toEqual([true, true]);
  } finally {sending.restore();}
});

test('does not wait for a queued dice part before handing back the unsent text', async() => {
  const sending = setupSending();
  const managers = rootScope.managers as any;
  // * the dice stays on its way: it answers only when asked to settle once queued
  const sendOther = managers.appMessagesManager.sendOther = vi.fn(({settleOnQueued}) => settleOnQueued ? Promise.resolve() : new Promise(() => {}));
  managers.apiManager.getAppConfig = vi.fn(async() => ({emojies_send_dice: ['🎲']}));
  sending.sendText.mockResolvedValueOnce(undefined).mockRejectedValueOnce({type: 'OFFLINE'});
  const onUnsent = vi.fn();
  try {
    await ChatInput.sendMessageWithForward({
      ...sending.options,
      slowModeParams: {...sending.options.slowModeParams, messageMaxLength: 4},
      text: {text: 'abc 🎲 def'},
      media: {_: 'inputMediaEmpty'},
      onUnsent
    });
    await vi.waitFor(() => expect(onUnsent).toHaveBeenCalledExactlyOnceWith({text: 'def', entities: [], messages: 1}, undefined));
    expect(sendOther.mock.calls[0][0]).toMatchObject({inputMedia: {_: 'inputMediaDice', emoticon: '🎲'}, settleOnQueued: true});
  } finally {sending.restore();}
});

// * a chat's own managers drop every result once it is closed (appImManager.createNewChat); an account
// * session's refuse to send as well
function setupClosingChat(refuseWhenGone?: boolean) {
  let open = true;
  const sent = deferredPromise<void>();
  const calls: {name: string, method: string, args: unknown[], accountNumber: number}[] = [];
  const answers: Record<string, unknown> = {getConfig: {message_length_max: 4096}, getRichMessagePostingState: {allowed: true}};
  const invoke = vi.spyOn(apiManagerProxy, 'invoke').mockImplementation(((_type: string, task: typeof calls[number]) => {
    calls.push(task);
    return task.method === 'sendText' ? sent : Promise.resolve(answers[task.method] ?? {valid: true});
  }) as never);
  const slowMode = vi.spyOn(ChatInput, 'showSlowModeTooltipIfNeeded').mockResolvedValue(false);
  const managers = createProxiedManagersForAccount(2, () => open, refuseWhenGone) as unknown as AppManagers;
  const chat = {peerId: 42 as PeerId, destroyPromise: undefined as Promise<void>};
  const messageInput = document.body.appendChild(document.createElement('div'));
  const restore = (ChatInput.prototype as any).keepUnsentText.call({managers, chat, messageInput}, true);
  const onUnsent = vi.fn((...args: unknown[]) => restore(...args));
  return {
    sent,
    chat,
    onUnsent,
    sends: () => calls.filter(({method}) => method === 'sendText'),
    drafts: () => calls.filter(({name}) => name === 'appDraftsManager'),
    send: (params: Partial<Parameters<typeof ChatInput.sendMessageWithForward>[0]>) => ChatInput.sendMessageWithForward({
      sendingParams: {peerId: 42 as PeerId},
      chatType: ChatType.Chat,
      slowModeParams: {peerId: 42 as PeerId, managers, element: document.createElement('div')},
      paidMessageInterceptor: {prepareStarsForPayment: async(): Promise<undefined> => undefined} as any,
      onUnsent,
      ...params
    }),
    close: () => {
      open = false;
      chat.destroyPromise = Promise.resolve();
    },
    restoreSpies: () => {invoke.mockRestore(); slowMode.mockRestore(); messageInput.remove();}
  };
}

test('keeps a failed send of a chat closed meanwhile as the draft of its account', async() => {
  const closing = setupClosingChat();
  try {
    await closing.send({text: {text: 'abc'}});
    closing.close();
    closing.sent.reject({type: 'OFFLINE'});
    await vi.waitFor(() => expect(closing.drafts()).toEqual([
      {name: 'appDraftsManager', method: 'restoreDraft', args: [42, undefined, 'abc', [], undefined, rootScope.myId], accountNumber: 2}
    ]));
  } finally {closing.restoreSpies();}
});

test('sends nothing once the account session ends while the send is still being checked', async() => {
  const closing = setupClosingChat(true);
  const payment = deferredPromise<undefined>();
  const prepareStarsForPayment = vi.fn(() => payment);
  try {
    // no recovery is armed: a chat gone by now never lets its field go (`onSending`)
    const sending = closing.send({text: {text: 'abc'}, paidMessageInterceptor: {prepareStarsForPayment} as any, onUnsent: undefined});
    await vi.waitFor(() => expect(prepareStarsForPayment).toHaveBeenCalled());
    closing.close();
    payment.resolve(undefined);
    await sending;
    expect(closing.sends()).toEqual([]);
  } finally {closing.restoreSpies();}
});

test.each([false, true])('takes nothing back from a send that went out before its chat or session was gone (refusing=%s)', async(refuseWhenGone) => {
  const closing = setupClosingChat(refuseWhenGone);
  try {
    const result = await closing.send({text: {text: 'abc'}});
    closing.close();
    closing.sent.resolve();
    expect(result && await result.queued).toBe(true);
    expect(closing.onUnsent).not.toHaveBeenCalled();
  } finally {closing.restoreSpies();}
});

test('keeps the rich blocks of a send that fails after the chat moved to another peer', async() => {
  const closing = setupClosingChat();
  const richMessage = {input: {_: 'inputRichMessage', pFlags: {}, blocks: []}, output: completeRichMessage} as any;
  try {
    await closing.send({sendTextParams: {richMessage}});
    closing.chat.peerId = 43 as PeerId;
    closing.sent.reject({type: 'OFFLINE'});
    await vi.waitFor(() => expect(closing.drafts().map(({args}) => args)).toEqual([[42, undefined, '', [], completeRichMessage, rootScope.myId]]));
  } finally {closing.restoreSpies();}
});

test.each([
  {name: 'queued', fails: false, toasts: [] as unknown[]},
  {name: 'rejected before it is queued', fails: true, toasts: [[{langPackKey: 'Teagram.Story.ReactionNotSent'}]]}
])('confirms a story reaction only once its message is queued ($name)', async({fails, toasts}) => {
  const sending = setupSending();
  sending.sendText.mockImplementationOnce(() => fails ? Promise.reject({type: 'OFFLINE'}) : Promise.resolve());
  try {
    const result = await ChatInput.sendMessageWithForward({
      ...sending.options,
      text: {text: '❤'},
      sendTextParams: {settleOnQueued: true}
    });
    expect(result && await confirmReactionQueued(result.queued)).toBe(!fails);
    expect(sending.sendText.mock.calls[0][0].settleOnQueued).toBe(true);
    expect(mocks.toast.mock.calls).toEqual(toasts);
  } finally {sending.restore();}
});

// Enter typed outside the field sends from it and puts the focus back on keyup. A send that opened a
// popup meanwhile (the rich-message Premium confirmation) keeps it: focus pulled back under the popup
// took the popup's next Enter and sent again.
test('a send from outside the field returns the focus to it unless it opened a popup', async() => {
  const {default: overlayCounter} = await import('@helpers/overlayCounter');
  const {setAppSettingsSilent} = await import('@stores/appSettings');
  setAppSettingsSilent('sendShortcut', 'enter');
  const messageInput = document.createElement('div');
  messageInput.tabIndex = 0;
  document.body.append(messageInput);
  const passEnter = (opensPopup: boolean) => {
    const host = {messageInput, sendMessage: vi.fn(() => {
      if(opensPopup) overlayCounter.isOverlayActive = true;
    })};
    (document.activeElement as HTMLElement)?.blur?.();
    ChatInput.prototype.passEventToInput.call(host, new KeyboardEvent('keydown', {key: 'Enter'}));
    expect(host.sendMessage).toHaveBeenCalledOnce();
    document.dispatchEvent(new KeyboardEvent('keyup', {key: 'Enter'}));
  };
  try {
    passEnter(false);
    expect(document.activeElement).toBe(messageInput);

    passEnter(true);
    expect(document.activeElement).not.toBe(messageInput);
  } finally {
    if(overlayCounter.isOverlayActive) overlayCounter.isOverlayActive = false;
    messageInput.remove();
  }
});
