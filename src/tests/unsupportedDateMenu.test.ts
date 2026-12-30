import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import {AppImManager} from '@lib/appImManager';
import {ENTITY_ELEMENT_MAP} from '@lib/richTextProcessor/wrapRichText';

// * the menu of a date in a message: no reminder, which would be a scheduled message

vi.mock('@lib/uiNotificationsManager', () => ({default: {constructAndStartAll: (): void => undefined}}));
// * the set-up starts the wallpaper too, which wants a theme
vi.mock('@components/chat/bubbles/chatBackground', () => ({default: new Proxy({}, {get: () => (): void => undefined})}));
vi.mock('@lib/appDialogsManager', () => ({AppDialogsManager: class {}, default: {}}));
vi.mock('@lib/apiManagerProxy', () => ({default: {
  addEventListener: vi.fn(), addSharedObjectURLUpdateListener: vi.fn(), getState: vi.fn(async() => ({})), invoke: vi.fn(), invokeVoid: vi.fn(),
  getMessageByPeer: () => ({_: 'message', mid: 7, peerId: 2})
}}));

const anything = (): any => new Proxy(function() {}, {
  get: (_, key) => key === 'then' ? () => anything() : key === Symbol.toPrimitive ? () => '' : anything(),
  apply: () => anything(),
  construct: () => anything()
});

const noop = (): void => undefined;

/** The handler of a click on a date, as the app sets it up */
const dateClickHandler = () => {
  let handler: (element: HTMLElement, e: MouseEvent) => Promise<void>;
  // * the app is set up as far as the handler, and no further
  Object.defineProperty(window, 'onFormattedDateClick', {
    configurable: true,
    set: (value) => {
      handler = value;
      throw new Error('enough');
    }
  });

  const target = Object.assign(Object.create(AppImManager.prototype), {
    chatsSelectTab: noop,
    applyCurrentTheme: noop,
    saveChatPosition: noop,
    addEventListener: noop
  });
  const appImManager = new Proxy(target, {
    get: (object, key, receiver) => key in object ? Reflect.get(object, key, receiver) : anything()
  });
  expect(() => AppImManager.prototype.construct.call(appImManager, anything())).toThrow('enough');
  appImManager.managers = {appMessagesManager: {canForward: async() => true}};
  return handler;
};

test('a date in a message offers no reminder', async() => {
  const onDateClick = dateClickHandler();
  const bubble = document.createElement('div');
  bubble.classList.add('bubble');
  Object.assign(bubble.dataset, {mid: '7', peerId: '2'});
  const date = document.createElement('a');
  bubble.append(date);
  document.body.append(bubble);
  ENTITY_ELEMENT_MAP.set(date, {_: 'messageEntityFormattedDate', pFlags: {}, offset: 0, length: 1, date: 1757270400});

  await onDateClick(date, new MouseEvent('click'));

  const menu = document.querySelector('.contextmenu');
  expect(menu.textContent).toContain('FormattedDate.CopyDate');
  expect(menu.textContent).not.toContain('Chat.Send.SetReminder');
});
