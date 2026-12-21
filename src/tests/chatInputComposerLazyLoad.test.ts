import '@/tests/mocks/chatInputIntegrationUi';
import {vi} from 'vitest';
import ChatInput from '@components/chat/input';

const mocks = vi.hoisted(() => ({richComposerLoaded: vi.fn()}));

vi.mock('@components/richMessageInput', () => {
  mocks.richComposerLoaded();
  return {default: vi.fn()};
});

function createInput() {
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

  return {input, chat, listeners};
}

test('loads the rich composer after input stays focused, not when a peer is opened', async() => {
  const {input, chat, listeners} = createInput();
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

test('a quick plain send cancels the pending editor load until typing resumes', async() => {
  const {input, chat, listeners} = createInput();
  Object.assign(chat, {getMessageSendingParams: () => ({peerId: 42})});
  Object.assign(input, {
    getMiddleware: () => () => true,
    verifyEphemeralCommand: () => true,
    checkWelcomeMessagesLimit: async() => true,
    getDefaultParamsForSlowModeTooltip: () => ({}),
    onMessageSent: vi.fn()
  });
  const send = vi.spyOn(ChatInput, 'sendMessageWithForward').mockResolvedValue({messageCount: 1, value: 'hello'});
  const load = vi.spyOn(input as any, 'ensureRichMessageInput').mockResolvedValue(undefined);
  vi.useFakeTimers();
  try {
    (input as any).mountMessageInput();
    input.messageInput.dispatchEvent(new FocusEvent('focusin'));
    await vi.advanceTimersByTimeAsync(500);
    await input.sendMessage();
    expect(input.onMessageSent).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1000);
    expect(load).not.toHaveBeenCalled();

    input.messageInput.dispatchEvent(new InputEvent('beforeinput'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(load).toHaveBeenCalledOnce();
  } finally {
    send.mockRestore();
    vi.useRealTimers();
    listeners.removeAll();
    (input as any).inputField?.destroy();
  }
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
