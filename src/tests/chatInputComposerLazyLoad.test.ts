import '@/tests/mocks/chatInputIntegrationUi';
import {vi} from 'vitest';
import ChatInput from '@components/chat/input';

const mocks = vi.hoisted(() => ({richComposerLoaded: vi.fn()}));

vi.mock('@components/richMessageInput', () => {
  mocks.richComposerLoaded();
  return {default: vi.fn()};
});

test('loads the rich composer on input focus, not when a peer is opened', async() => {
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

  try {
    (input as any).mountMessageInput();
    chat.peerId = 43;
    chat.dispatchEvent(new Event('setPeer'));
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(mocks.richComposerLoaded).not.toHaveBeenCalled();
    input.messageInput.dispatchEvent(new FocusEvent('focusin'));
    await vi.waitFor(() => expect(mocks.richComposerLoaded).toHaveBeenCalledTimes(1));
  } finally {
    listeners.removeAll();
    (input as any).inputField?.destroy();
  }
});
