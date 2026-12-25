import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import rootScope from '@lib/rootScope';
import {buildFragmentLinkURL} from '@helpers/fragmentLinkURL';
import showForwardPopup from '@components/popups/forward';
import ChatInput from '@components/chat/input';
import {setCurrentAccount} from '@lib/accounts/getCurrentAccount';
import {registerHotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import {createSignal} from 'solid-js';
import {render} from 'solid-js/web';
import type AppSelectPeers from '@components/appSelectPeers';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  copy: vi.fn(),
  picker: undefined as any,
  opened: vi.fn(),
  // * the composer's chat, which a navigation leaves on the peer gone to
  chat: {} as any,
  setInnerPeer: vi.fn(async(options: {peerId: PeerId, threadId?: number}) => {
    mocks.chat.peerId = options.peerId;
    mocks.chat.threadId = options.threadId;
  }),
  initMessagesForward: vi.fn(),
  sendMenu: undefined as any,
  sendMenuPeer: undefined as any,
  closed: vi.fn(),
  editor: undefined as any,
  realEditor: false,
  unsentLoads: undefined as () => void
}));
vi.mock('@components/popups/forwardUnsent', async(importOriginal) => {
  const original = await importOriginal<typeof import('@components/popups/forwardUnsent')>();
  return {
    ...original,
    get default() {
      mocks.unsentLoads?.();
      return original.default;
    }
  };
});
vi.mock('@/codeLanguages', async(importOriginal) => ({
  ...await importOriginal<typeof import('@/codeLanguages')>(),
  detectCodeLanguage: async() => 'javascript'
}));
vi.mock('@lib/appImManager', () => ({AppImManager: class {}, APP_TABS: {}, default: {}}));
vi.mock('@components/toast', () => ({toast: mocks.toast, toastNew: mocks.toast}));
vi.mock('@helpers/clipboard', async(importOriginal) => ({
  ...await importOriginal<typeof import('@helpers/clipboard')>(),
  copyTextToClipboard: mocks.copy
}));
vi.mock('@components/popups/pickUser', () => ({default: (options: any) => mocks.picker(options)}));
vi.mock('@components/wrappers/peerTitle', () => ({default: async({peerId}: {peerId: PeerId}) => document.createTextNode('' + peerId)}));
vi.mock('@components/chat/sendContextMenu', () => ({default: class {
  constructor(options: any) {
    mocks.sendMenu = options;
  }

  public setPeerParams(params: any) {
    mocks.sendMenuPeer = params;
  }
}}));
// its transition list runs on a second copy of Solid here, and never shows what replaced the button
vi.mock('@helpers/solid/animations', () => ({default: (props: any) => props.children}));
vi.mock('@stores/appState', async(importOriginal) => ({
  ...await importOriginal<typeof import('@stores/appState')>(),
  useIsFrozen: () => false
}));
vi.mock('@components/popups/indexTsx', () => {
  const FooterButton = (props: {ref: (el: HTMLElement) => void, callback: () => void}) => {
    const button = document.createElement('button');
    button.className = 'copy-link';
    button.addEventListener('click', () => props.callback());
    props.ref?.(button);
    return button;
  };
  return {default: {FooterButton}};
});
// the comment field, without its editor: a plain element with the one method the popup writes it with
vi.mock('@components/inputFieldMessage', async() => {
  const {default: createChatInputEditor} = await import('@components/chat/inputEditor');
  return {default: (props: any) => {
  const input = document.createElement('div');
  input.className = 'comment';
  if(mocks.realEditor) mocks.editor = createChatInputEditor(input, {plainOnly: true});
  input.addEventListener('input', () => props.onInput(!!input.textContent, input.textContent.length));
  props.ref({input, setValueSilently: ({text}: {text: string}) => input.textContent = text});
  const button = document.createElement('button');
  button.className = 'send';
  button.addEventListener('click', () => props.btnProps.onClick());
  props.btnProps.ref(button);
  return [input, button];
  }};
});

// * the link chunks compile the first time they are asked for, which can take longer than a test may
beforeAll(async() => {
  await buildFragmentLinkURL({type: 1, username: 'warm'});
}, 300000);

const originalManagers = rootScope.managers;
let dispose: () => void;
let slowMode: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.clearAllMocks();
  slowMode = vi.spyOn(ChatInput, 'showSlowModeTooltipIfNeeded').mockResolvedValue(false);
  registerHotReloadGuard({
    showForwardPopup,
    appImManager: {setInnerPeer: mocks.setInnerPeer, chat: Object.assign(mocks.chat, {input: {initMessagesForward: mocks.initMessagesForward}})}
  } as any);
});
afterEach(() => {
  mocks.unsentLoads = undefined;
  mocks.realEditor = false;
  mocks.editor = undefined;
  setCurrentAccount(1);
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  rootScope.managers = originalManagers;
  slowMode.mockRestore();
});

type Sent = {peerId: PeerId, text?: string, emoticon?: string, inputMedia?: any, settleOnQueued?: boolean, silent?: boolean, scheduleDate?: number};

async function openPopup({story = true, link, maxLength = 4096, forwarding = {[51 as PeerId]: [11]}, getMessage = () => ({pFlags: {}})}: {
  story?: boolean, link?: string, maxLength?: number, forwarding?: {[fromPeerId: PeerId]: number[]}, getMessage?: () => object
} = {}) {
  const sendText = vi.fn(async(_options: Sent): Promise<void> => {});
  const sendOther = vi.fn(async(_options: Sent): Promise<void> => {});
  const forwardMessages = vi.fn(async(_options: {peerId: PeerId, fromPeerId: PeerId, mids: number[], settleOnQueued?: boolean}): Promise<void> => {});
  const deleteMessage = vi.fn((_peerId: PeerId, _mid: number) => {});
  const getPeerUsername = vi.fn(async(_peerId: PeerId) => 'channel');
  rootScope.managers = {
    appMessagesManager: {sendText, sendOther, forwardMessages, getMessageByPeer: async() => getMessage(), deleteMessageFromHistoryStorage: deleteMessage},
    appPeersManager: {getInputPeerById: async() => ({_: 'inputPeerSelf'}), getStarsAmount: async(): Promise<undefined> => undefined, getPeerUsername},
    apiManager: {getConfig: async() => ({message_length_max: maxLength}), getAppConfig: async() => ({emojies_send_dice: ['🎲']})}
  } as any;

  const [multiSelect, setMultiSelect] = createSignal<AppSelectPeers['multiSelect']>('hidden');
  const selector = {
    getSelected: (): PeerId[] => [],
    get multiSelect() {
      return multiSelect();
    },
    selected: {has: () => true},
    removeBatch: vi.fn(),
    setMultiSelectMode: setMultiSelect
  };
  const popup = {
    selector,
    selectors: [selector],
    finalize: vi.fn(),
    hide: vi.fn()
  };
  let onSelect: (chosen: {key: string, peerId: PeerId}[]) => Promise<void>;
  let close: () => void;
  let change: () => void;
  mocks.picker = (options: any) => {
    mocks.opened();
    change = options.onChange;
    onSelect = options.onSelect;
    close = options.onClose;
    queueMicrotask(() => {
      const root = document.body.appendChild(document.createElement('div'));
      dispose = render(() => options.footer({multiSelect}), root);
    });
    return popup;
  };

  await showForwardPopup(
    story ? undefined : forwarding,
    undefined,
    undefined,
    mocks.closed,
    story ? {peerId: 7 as PeerId, id: 9, link} : undefined
  );
  await Promise.resolve();

  const field = () => document.querySelector<HTMLElement>('.comment');
  return {
    sendText, sendOther, forwardMessages, deleteMessage, getPeerUsername, popup, field, multiSelect,
    close: () => close(),
    change: () => change(),
    type(text: string) {
      field().textContent = text;
      field().dispatchEvent(new Event('input'));
    },
    send: (...peerIds: number[]) => onSelect(peerIds.map((peerId) => ({key: '' + peerId, peerId: peerId as PeerId}))),
    texts: () => sendText.mock.calls.map(([{peerId, text}]) => [peerId, text]),
    stories: () => sendOther.mock.calls.filter(([{inputMedia}]) => inputMedia._ === 'inputMediaStory').map(([{peerId}]) => peerId),
    toasts: () => mocks.toast.mock.calls.map(([{langPackKey}]) => langPackKey)
  };
}

const failToLoad = () => {
  throw new Error('Failed to fetch dynamically imported module');
};

test.each([true, false])('says so and opens no picker when what keeps the leftovers does not load (story: %s)', async(story) => {
  mocks.unsentLoads = failToLoad;

  const popup = await openPopup({story});

  expect(mocks.opened).not.toHaveBeenCalled();
  expect(popup.toasts()).toEqual(['Error.AnError']);
  expect(mocks.closed).toHaveBeenCalledOnce();
});

test.each([true, false])('opens no picker once the tab has switched to another account (story: %s)', async(story) => {
  mocks.unsentLoads = () => setCurrentAccount(2);

  const popup = await openPopup({story});

  expect(mocks.opened).not.toHaveBeenCalled();
  expect(popup.toasts()).toEqual([]);
  expect(mocks.closed).toHaveBeenCalledOnce();
});

/** the composer a forward's recipient is changed from */
const composerWithForward = (helperFunc: () => void) => ({
  forwarding: {[51]: [11]},
  helperFunc,
  helperType: 'forward',
  chat: {peerId: 42 as PeerId},
  messageInput: document.body.appendChild(document.createElement('div')),
  captureFreeField: (ChatInput.prototype as any).captureFreeField,
  clearHelper() {
    this.helperType = this.helperFunc = undefined;
  },
  updateSendBtn: () => {}
}) as any;

test('gives the composer its forward back when the picker for another recipient does not open', async() => {
  await openPopup({story: false});
  mocks.opened.mockClear();
  const helperFunc = vi.fn();
  const input = composerWithForward(helperFunc);
  const changeRecipient = () => (ChatInput.prototype as any).changeForwardRecipient.call(input);

  mocks.unsentLoads = failToLoad;
  changeRecipient();
  await vi.waitFor(() => expect(helperFunc).toHaveBeenCalledOnce());
  expect(input.helperWaitingForward).toBe(false);
  expect(mocks.opened).not.toHaveBeenCalled();

  mocks.unsentLoads = undefined;
  input.helperFunc = helperFunc;
  changeRecipient();
  await vi.waitFor(() => expect(mocks.opened).toHaveBeenCalledOnce());
});

test('copies the link of a shared story', async() => {
  const popup = await openPopup({link: 'https://t.me/someone/s/9'});

  document.querySelector<HTMLElement>('.copy-link').click();

  expect(mocks.copy).toHaveBeenCalledExactlyOnceWith('https://t.me/someone/s/9');
  expect(popup.toasts()).toEqual(['LinkCopied']);
  expect(popup.popup.hide).toHaveBeenCalledOnce();
});

test('keeps a story that was not queued to be sent again', async() => {
  const popup = await openPopup({link: 'https://t.me/someone/s/9'});
  popup.sendOther.mockRejectedValueOnce({type: 'OFFLINE'});

  await expect(popup.send(42)).resolves.toBe(false);

  expect(popup.toasts()).toEqual(['Error.AnError']);
  // a single pick has no button of its own
  expect(popup.multiSelect()).toBe('enabled');
  expect(popup.field()).not.toBeNull();

  await popup.send(42);
  expect(popup.stories()).toEqual([42, 42]);
  expect(popup.toasts()).toEqual(['Error.AnError', 'StorySharedTo']);
});

test('sends a rejected story again without the comment that was queued', async() => {
  const popup = await openPopup();
  popup.type('look');
  popup.sendOther.mockRejectedValueOnce({type: 'OFFLINE'});

  await expect(popup.send(42)).resolves.toBe(false);
  expect(popup.field().textContent).toBe('');

  await popup.send(42);
  expect(popup.texts()).toEqual([[42, 'look']]);
  expect(popup.stories()).toEqual([42, 42]);
});

test('takes a story that failed once it was queued as sent', async() => {
  const popup = await openPopup();
  popup.sendOther.mockRejectedValueOnce({type: 'CHAT_WRITE_FORBIDDEN', queued: true});

  await popup.send(42);

  expect(popup.toasts()).toEqual(['StorySharedTo']);
});

test('hands back only the rejected last part of a comment, without waiting for a queued die', async() => {
  const popup = await openPopup({maxLength: 4});
  // the die stays on its way: it answers only when asked to settle once queued
  popup.sendOther.mockImplementation(({settleOnQueued}) => settleOnQueued ? Promise.resolve() : new Promise(() => {}));
  popup.sendText.mockRejectedValueOnce({type: 'OFFLINE'});
  popup.type('🎲  def');

  await expect(popup.send(42)).resolves.toBe(false);
  const [[, rejected]] = popup.texts() as [PeerId, string][];
  expect(popup.field().textContent).toBe(rejected);

  await popup.send(42);
  expect(popup.texts()).toEqual([[42, rejected], [42, rejected]]);
  expect(popup.sendOther.mock.calls.map(([{inputMedia}]) => inputMedia._)).toEqual(['inputMediaDice', 'inputMediaStory']);
});

test('sends each chat only what it did not get', async() => {
  const popup = await openPopup();
  popup.type('look');
  // 42 gets the story alone, 43 the comment alone, 44 both
  popup.sendText.mockRejectedValueOnce({type: 'OFFLINE'});
  popup.sendOther.mockResolvedValueOnce(undefined).mockRejectedValueOnce({type: 'OFFLINE'});

  await expect(popup.send(42, 43, 44)).resolves.toBe(false);

  expect(popup.popup.selector.removeBatch).toHaveBeenCalledExactlyOnceWith([44]);
  expect(popup.toasts()).toEqual(['StorySharedTo']);
  expect(popup.field().textContent).toBe('look');

  popup.sendText.mockClear();
  popup.sendOther.mockClear();
  await popup.send(42, 43);
  expect(popup.texts()).toEqual([[42, 'look']]);
  expect(popup.stories()).toEqual([43]);
});

test('sends an edited comment to every chat still waiting', async() => {
  const popup = await openPopup();
  popup.type('look');
  popup.sendText.mockRejectedValueOnce({type: 'OFFLINE'});
  popup.sendOther.mockResolvedValueOnce(undefined).mockRejectedValueOnce({type: 'OFFLINE'});
  await expect(popup.send(42, 43)).resolves.toBe(false);

  popup.sendText.mockClear();
  popup.sendOther.mockClear();
  popup.type('look here');
  await popup.send(42, 43);
  expect(popup.texts()).toEqual([[42, 'look here'], [43, 'look here']]);
  expect(popup.stories()).toEqual([43]);
});

test('does not forward messages again with a comment that was rejected', async() => {
  const popup = await openPopup({story: false});
  popup.type('look');
  // the send button, which sends from here even to one chat
  document.querySelector<HTMLElement>('.send').click();
  popup.sendText.mockRejectedValueOnce({type: 'OFFLINE'});

  await expect(popup.send(42)).resolves.toBe(false);
  pressSend();
  await popup.send(42);

  expect(popup.forwardMessages).toHaveBeenCalledOnce();
  expect(popup.texts()).toEqual([[42, 'look'], [42, 'look']]);
});

/** the send button, which sends from here even to one chat */
const pressSend = () => document.querySelector<HTMLElement>('.send').click();

test('keeps a forward that was not queued to be sent again, without waiting for the server', async() => {
  const popup = await openPopup({story: false, forwarding: {[51 as PeerId]: [11], [52 as PeerId]: [12]}});
  popup.type('look');
  pressSend();
  // a forward stays on its way: it answers only when asked to settle once queued
  popup.forwardMessages.mockImplementation(({settleOnQueued}) => settleOnQueued ? Promise.resolve() : new Promise(() => {}));
  popup.forwardMessages.mockRejectedValueOnce({type: 'OFFLINE'});

  await expect(popup.send(42)).resolves.toBe(false);
  expect(popup.toasts()).toEqual(['Error.AnError']);
  expect(popup.field().textContent).toBe('');

  popup.forwardMessages.mockClear();
  pressSend();
  await popup.send(42);
  expect(popup.texts()).toEqual([[42, 'look']]);
  expect(popup.forwardMessages.mock.calls.map(([{fromPeerId, mids}]) => [fromPeerId, mids])).toEqual([[51, [11]]]);
  expect(popup.toasts()).toEqual(['Error.AnError', 'FwdMessagesTo']);
});

test('sends again only the messages of a forward that reached none', async() => {
  const popup = await openPopup({story: false, forwarding: {[51 as PeerId]: [11, 12]}});
  pressSend();
  popup.forwardMessages.mockRejectedValueOnce({type: 'OFFLINE', unsentMids: [12]});

  await expect(popup.send(42)).resolves.toBe(false);
  pressSend();
  await popup.send(42);

  expect(popup.forwardMessages.mock.calls.map(([{mids}]) => mids)).toEqual([[11, 12], [12]]);
});

test('opens the composer for a chat tapped after Send failed', async() => {
  const popup = await openPopup({story: false});
  pressSend();
  popup.forwardMessages.mockRejectedValueOnce({type: 'OFFLINE'});
  await expect(popup.send(42)).resolves.toBe(false);
  popup.forwardMessages.mockClear();

  await popup.send(43);

  expect(popup.forwardMessages).not.toHaveBeenCalled();
  expect(mocks.setInnerPeer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({peerId: 43}));
  expect(mocks.initMessagesForward).toHaveBeenCalledOnce();
});

test('does not send silently or later what is tapped after such a send failed', async() => {
  const popup = await openPopup();
  mocks.sendMenu.onSilentClick();
  popup.sendOther.mockRejectedValueOnce({type: 'OFFLINE'});
  await expect(popup.send(42)).resolves.toBe(false);
  mocks.sendMenu.onSendWhenOnlineClick();
  popup.sendOther.mockRejectedValueOnce({type: 'OFFLINE'});
  await expect(popup.send(42)).resolves.toBe(false);

  await popup.send(43);

  const options = popup.sendOther.mock.calls.map(([options]: any[]) => [!!options.silent, !!options.scheduleDate]);
  expect(options).toEqual([[true, false], [false, true], [false, false]]);
});

test('attaches nothing once the account switched while the chat was opening', async() => {
  const popup = await openPopup({story: false});
  mocks.setInnerPeer.mockImplementationOnce(async() => setCurrentAccount(2));

  await popup.send(42);

  expect(mocks.initMessagesForward).not.toHaveBeenCalled();
  expect(popup.toasts()).toEqual([]);
});

test.each([false, true])('keeps a saved track until every chat picked for it has it (one refused: %s)', async(refused) => {
  let track: object = {pFlags: {fakeForSavedMusic: true}, media: {document: {id: '1', access_hash: '2', file_reference: [] as number[]}}};
  const popup = await openPopup({story: false, getMessage: () => track});
  popup.deleteMessage.mockImplementation(() => track = undefined);
  const tracks = () => popup.sendOther.mock.calls.map(([{peerId, inputMedia}]) => [peerId, inputMedia._]);
  if(refused) popup.sendOther.mockRejectedValueOnce({type: 'OFFLINE'});

  pressSend();
  await popup.send(42, 43);
  expect(tracks()).toEqual([[42, 'inputMediaDocument'], [43, 'inputMediaDocument']]);

  if(refused) {
    expect(popup.deleteMessage).not.toHaveBeenCalled();
    popup.sendOther.mockClear();
    pressSend();
    await popup.send(42);
    expect(tracks()).toEqual([[42, 'inputMediaDocument']]);
  }

  expect(popup.forwardMessages).not.toHaveBeenCalled();
  expect(popup.deleteMessage).toHaveBeenCalledExactlyOnceWith(51, 11);
});

test.each([false, true])('says nothing over another account of a send that ends after the switch (failed: %s)', async(fails) => {
  const popup = await openPopup();
  let settle: () => void;
  popup.sendOther.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
    settle = () => fails ? reject({type: 'OFFLINE'}) : resolve();
  }));
  const sending = popup.send(42);
  await vi.waitFor(() => expect(popup.sendOther).toHaveBeenCalled());

  setCurrentAccount(2);
  popup.close();
  settle();
  await sending;

  expect(popup.toasts()).toEqual([]);
});

test('sends every chat the comment as it was at Send, after the picker and its editor are gone', async() => {
  mocks.realEditor = true;
  const popup = await openPopup();
  mocks.editor.replaceSelection('look');
  let settle: () => void;
  popup.sendOther.mockImplementationOnce(() => new Promise<void>((resolve) => settle = resolve));
  pressSend();
  const sending = popup.send(42, 43);
  await vi.waitFor(() => expect(popup.sendOther).toHaveBeenCalled());

  popup.close();
  mocks.editor.destroy();
  popup.field().remove();
  settle();
  await sending;

  expect(popup.texts()).toEqual([[42, 'look'], [43, 'look']]);
  expect(popup.stories()).toEqual([42, 43]);
});

test('gives the composer its forward back when the chosen chat cannot load its preview', async() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const popup = await openPopup({story: false});
  mocks.opened.mockClear();
  const messageInput = document.body.appendChild(document.createElement('div'));
  const composer: any = {
    chat: {peerId: 42},
    messageInput,
    managers: {appMessagesManager: {getMessageByPeer: async(): Promise<never> => {
      throw new Error('lookup failed');
    }}}
  };
  mocks.initMessagesForward.mockImplementationOnce((forwarding) => ChatInput.prototype.initMessagesForward.call(composer, forwarding));
  const helperFunc = vi.fn();
  const input = composerWithForward(helperFunc);
  (ChatInput.prototype as any).changeForwardRecipient.call(input);
  await vi.waitFor(() => expect(mocks.opened).toHaveBeenCalledOnce());

  await expect(popup.send(42)).resolves.toBe(false);
  popup.close();

  await vi.waitFor(() => expect(helperFunc).toHaveBeenCalledOnce());
  expect(popup.toasts()).toEqual(['Error.AnError']);
});

test('sends a code block of the comment with the language found for it', async() => {
  mocks.realEditor = true;
  const popup = await openPopup();
  mocks.editor.setTextWithEntities('const a = 1;', [{_: 'messageEntityPre', offset: 0, length: 12, language: ''}]);

  pressSend();
  await popup.send(42, 43);

  const languages = popup.sendText.mock.calls.map(([{entities}]: any[]) => entities.map(({language}: any) => language));
  expect(languages).toEqual([['javascript'], ['javascript']]);
});

test.each([true, false])('leaves the forward with one composer when the picker closes while the chosen chat takes it (taken: %s)', async(taken) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const popup = await openPopup({story: false});
  mocks.opened.mockClear();
  let settle: () => void;
  mocks.initMessagesForward.mockImplementationOnce(() => new Promise<boolean>((resolve, reject) => {
    settle = () => taken ? resolve(true) : reject(new Error('lookup failed'));
  }));
  const helperFunc = vi.fn();
  const input = composerWithForward(helperFunc);
  (ChatInput.prototype as any).changeForwardRecipient.call(input);
  await vi.waitFor(() => expect(mocks.opened).toHaveBeenCalledOnce());
  const picked = popup.send(42);
  await vi.waitFor(() => expect(settle).toBeTruthy());

  popup.close();
  expect(helperFunc).not.toHaveBeenCalled();
  settle();
  await picked;

  await vi.waitFor(() => expect(input.helperWaitingForward).toBe(false));
  expect(helperFunc).toHaveBeenCalledTimes(taken ? 0 : 1);
});

test.each([
  ['a user whose coming online can be seen', [42], true, {status: {_: 'userStatusOffline'}}, true],
  ['one who is online', [42], true, {status: {_: 'userStatusOnline'}}, false],
  ['a bot', [42], true, {pFlags: {bot: true}}, false],
  ['one who hides it', [42], false, {}, false],
  ['two users', [42, 43], true, {}, false],
  ['a group', [-42], true, {}, false]
])('offers "Send When Online" only for %s', async(_name, picked, visible, user, offered) => {
  const popup = await openPopup();
  popup.popup.selector.getSelected = () => picked as PeerId[];
  Object.assign(rootScope.managers, {appUsersManager: {isUserOnlineVisible: async() => visible, getUser: async() => user}});

  await expect(mocks.sendMenu.canSendWhenOnline()).resolves.toBe(offered);
});

test.each([
  ['taken over by another chat', (input: any) => input.chat.peerId = 43],
  ['given a newer helper', (input: any) => input.helperType = 'reply'],
  ['left for another account', () => setCurrentAccount(2)]
])('does not restore the forward into a composer %s while the chosen chat opened', async(_name, change) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const popup = await openPopup({story: false});
  mocks.opened.mockClear();
  let fail: () => void;
  mocks.initMessagesForward.mockImplementationOnce(() => new Promise<boolean>((_resolve, reject) => {
    fail = () => reject(new Error('lookup failed'));
  }));
  const helperFunc = vi.fn();
  const input = composerWithForward(helperFunc);
  (ChatInput.prototype as any).changeForwardRecipient.call(input);
  await vi.waitFor(() => expect(mocks.opened).toHaveBeenCalledOnce());
  const picked = popup.send(42);
  await vi.waitFor(() => expect(fail).toBeTruthy());

  popup.close();
  change(input);
  fail();
  await picked;

  await vi.waitFor(() => expect(input.helperWaitingForward).toBe(false));
  expect(helperFunc).not.toHaveBeenCalled();
});

test.each([
  ['nobody picked', [], {peerId: 100, isPaid: false}],
  ['only Saved Messages', [100], {peerId: 100, isPaid: false}],
  ['Saved Messages and a free chat', [100, 42], {peerId: 42, isPaid: false}],
  ['a paid chat after a free one', [42, 43], {peerId: 42, isPaid: true}]
])('sets the send menu for %s', async(_name, picked, params) => {
  const popup = await openPopup();
  const myId = rootScope.myId;
  rootScope.myId = 100 as PeerId;
  popup.popup.selector.getSelected = () => picked as PeerId[];
  Object.assign(popup.popup.selector, {starsAmountByPeer: new Map([[43, 5]])});

  popup.change();

  expect(mocks.sendMenuPeer).toEqual(params);
  rootScope.myId = myId;
});

test.each([
  ['by its username', 'channel', {type: 2 as const, username: 'channel', messageId: BigInt(11)}],
  ['by its id', undefined, {type: 3 as const, channelId: BigInt(51), messageId: BigInt(11)}]
])('copies the link of a forwarded channel post %s', async(_name, username, link) => {
  const popup = await openPopup({story: false, forwarding: {[-51 as PeerId]: [11]}, getMessage: () => ({pFlags: {post: true}})});
  popup.getPeerUsername.mockResolvedValueOnce(username);
  const url = await buildFragmentLinkURL(link);

  document.querySelector<HTMLElement>('.copy-link').click();

  await vi.waitFor(() => expect(mocks.copy).toHaveBeenCalledExactlyOnceWith(url), {timeout: 30000});
  expect(popup.getPeerUsername).toHaveBeenCalledExactlyOnceWith(-51);
  expect(popup.toasts()).toEqual(['LinkCopied']);
});
