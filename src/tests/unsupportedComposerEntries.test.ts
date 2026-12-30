import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import ChatInput from '@components/chat/input';
import {ChatType} from '@components/chat/chatType';
import {getMiddleware} from '@helpers/middleware';

// * what the composer, built as the chat builds it, offers of the things the server cannot do

vi.mock('@lib/appImManager', () => ({AppImManager: class {}, APP_TABS: {}, default: {addEventListener: (): void => undefined}}));
vi.mock('@lib/solidjs/runWithHotReloadGuard', () => ({default: (): void => undefined, runWithHotReloadGuard: (): void => undefined}));

/** Anything asked of it is there, and every call of it resolves to nothing */
const anything = (overrides: Record<string, any> = {}): any => new Proxy(function() {}, {
  get: (_, key) => key in overrides ? overrides[key as string] : key === 'then' ? undefined : anything(),
  apply: () => Promise.resolve(undefined)
});

let input: any;

beforeAll(() => {
  const destroyMiddlewareHelper = getMiddleware();
  const chat = {
    peerId: 2,
    type: ChatType.Chat,
    destroyMiddlewareHelper,
    bubbles: {getMiddleware: () => () => true, scrollable: anything()},
    container: document.createElement('div'),
    appImManager: anything(),
    selection: anything()
  };
  const managers = anything({
    appMessagesManager: anything({getRichMessagePostingState: async() => ({mode: 'none', allowed: true})})
  });
  input = new ChatInput(chat as any, anything(), managers, 'chat-input-main');
  input.getMiddleware = () => destroyMiddlewareHelper.get();
  input.construct();
  input.emoticonsDropdown = anything();
  input.inputState = {set: (): void => undefined};
  input.constructPeerHelpers();
});

/** The composer's controls, mounted or waiting to be */
const controls = (): HTMLElement[] => {
  const roots: HTMLElement[] = [
    input.chatInput,
    input.controlContainer,
    ...input.messageInputAccessoriesBefore,
    ...input.messageInputAccessoriesAfter
  ];
  return roots.flatMap((root) => [root, ...root.querySelectorAll<HTMLElement>('*')]);
};

test('the attach menu has no checklist', () => {
  const texts = input.attachMenuButtons.map((button: any) => button.text);
  expect(texts).toContain('Chat.Input.Attach.PhotoOrVideo');
  expect(texts).not.toContain('Checklist');
});

test('the send button\'s menu offers no scheduling', () => {
  const texts = input.sendMenu.createButtons().map((button: any) => button.text);
  expect(texts).toEqual(['Chat.Send.WithoutSound', 'Effect.Remove']);
});

test('the composer has no gift button, in a chat or under a channel', () => {
  expect(controls().filter((element) => element.matches('.toggle-send-gift, [aria-label="Chat.Menu.SendGift"]'))).toEqual([]);
});
