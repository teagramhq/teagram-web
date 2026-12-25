import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import {AppImManager} from '@lib/appImManager';
import Chat from '@components/chat/chat';
import ChatInput from '@components/chat/input';
import {PEER_CHANGED_ERROR} from '@components/chat/peerChangedError';
import deferredPromise from '@helpers/cancellablePromise';
import showForwardPopup from '@components/popups/forward';
import apiManagerProxy from '@lib/apiManagerProxy';
import appSidebarRight from '@components/sidebarRight';
import rootScope from '@lib/rootScope';
import {setCurrentAccount} from '@lib/accounts/getCurrentAccount';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

/** A forward, a share or a drop goes to the chat picked for it, and to no other one that is shown instead */

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  picker: undefined as any,
  newMedia: vi.fn(),
  readFiles: undefined as () => Promise<File[]>,
  replyPick: undefined as () => Promise<{peerId: PeerId}>
}));
vi.mock('@components/toast', () => ({toast: mocks.toast, toastNew: mocks.toast}));
vi.mock('@components/popups/pickUser', () => ({
  default: (options: any) => {
    mocks.picker = options;
    return {selectors: [] as unknown[]};
  },
  showReplyPickerPopup: () => mocks.replyPick()
}));
vi.mock('@components/popups/newMedia', () => ({default: mocks.newMedia, canSendNewMedia: vi.fn(), getCurrentNewMediaPopup: (): undefined => undefined}));
vi.mock('@components/inputFieldMessage', () => ({default: (): null => null}));
vi.mock('@helpers/files/getFilesFromEvent', () => ({default: async(_e: unknown, typesOnly?: boolean): Promise<File[]> => typesOnly ? [] : mocks.readFiles()}));
vi.mock('@stores/appState', async(importOriginal) => ({
  ...await importOriginal<typeof import('@stores/appState')>(),
  useIsFrozen: () => false
}));

const originalManager = hotReloadGuard.appImManager;
const originalManagers = rootScope.managers;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.picker = undefined;
  mocks.readFiles = async() => [new File(['x'], 'a.txt')];
  rootScope.managers = {
    appMessagesManager: {getMessageByPeer: async() => ({pFlags: {}})},
    apiManager: {getConfig: async() => ({message_length_max: 4096})}
  } as any;
});

afterEach(() => {
  setCurrentAccount(1);
  hotReloadGuard.appImManager = originalManager;
  rootScope.managers = originalManagers;
  apiManagerProxy.share = undefined;
  // * the drop listeners an app put on the body go with it
  document.documentElement.replaceChild(document.createElement('body'), document.body);
  vi.restoreAllMocks();
});

/** the app's own navigation, over a chat that renders as `render` says */
function navigation(render: () => Promise<void> = async() => {}) {
  const chat: any = {
    peerId: 0,
    input: {initMessagesForward: vi.fn(), isRichMessageEditorExpanded: () => false},
    setPeer: vi.fn(async({peerId, threadId}: {peerId: PeerId, threadId?: number}) => {
      chat.peerId = peerId;
      chat.threadId = threadId;
      const promise = render();
      promise.catch(() => {});
      return {cached: false, promise};
    })
  };
  const manager = new AppImManager() as any;
  const paste = manager.onDocumentPaste;
  Object.assign(manager, {
    chats: [chat],
    managers: {},
    dispatchEvent: vi.fn(),
    selectTab: vi.fn(),
    chatsSelectTab: vi.fn(),
    appChatBackground: {getReadyPromise: async(): Promise<undefined> => undefined},
    onDocumentPaste: vi.fn(),
    log: Object.assign(vi.fn(), {error: vi.fn(), bindPrefix: () => vi.fn()})
  });
  hotReloadGuard.appImManager = manager;
  return {manager, chat, paste};
}

/** the tab goes to another account while the navigation looks the peer up */
const switchDuringNavigation = (manager: any) => vi.spyOn(manager, 'getPeerMigratedTo').mockImplementationOnce((): undefined => {
  setCurrentAccount(2);
});

const pick = (peerId: number) => mocks.picker.onSelect([{key: '' + peerId, peerId}]);

async function openForward() {
  await showForwardPopup({[51]: [11]});
}

test('attaches the forward once the chosen chat has rendered', async() => {
  const {chat} = navigation();
  await openForward();

  await pick(42);

  expect(chat.input.initMessagesForward).toHaveBeenCalledExactlyOnceWith({[51]: [11]}, expect.any(Function));
});

test('attaches nothing to a chat that failed to render after the navigation', async() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const {chat} = navigation(() => Promise.reject(new Error('render failed')));
  await openForward();

  await expect(pick(42)).resolves.toBe(false);

  expect(chat.input.initMessagesForward).not.toHaveBeenCalled();
  expect(mocks.toast).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
});

test('attaches nothing to a chat that rendered but could not finish opening', async() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const {chat} = navigation();
  chat.setPeer.mockImplementationOnce(async({peerId}: {peerId: PeerId}) => {
    chat.peerId = peerId;
    chat.peerChangeFailed = true;
    return {cached: false, promise: Promise.resolve()};
  });
  await openForward();

  await expect(pick(42)).resolves.toBe(false);
  expect(chat.input.initMessagesForward).not.toHaveBeenCalled();
});

test.each([['another chat', 43, undefined], ['another thread', 42, 7]])('attaches nothing once %s took the place of the chosen one while it rendered', async(_name, peerId, threadId) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  let finish: () => void;
  const {chat} = navigation(() => new Promise<void>((resolve) => finish = resolve));
  await openForward();

  const picked = pick(42);
  await vi.waitFor(() => expect(finish).toBeTruthy());
  chat.peerId = peerId;
  chat.threadId = threadId;
  finish();

  await expect(picked).resolves.toBe(false);
  expect(chat.input.initMessagesForward).not.toHaveBeenCalled();
});

test.each([false, true])('shares the files into the chosen chat only (account switched: %s)', async(switched) => {
  const {manager, chat} = navigation();
  chat.peerId = 41;
  apiManagerProxy.share = {files: [new File(['x'], 'a.txt')]} as any;
  manager.checkForShare();
  await vi.waitFor(() => expect(mocks.picker).toBeTruthy());
  if(switched) switchDuringNavigation(manager);

  await pick(42);

  expect(mocks.newMedia).toHaveBeenCalledTimes(switched ? 0 : 1);
});

/** drags a file onto the chat list row of `peerId` and lets go */
async function dropOn(manager: any, peerId: number) {
  if(!document.querySelector('.chatlist-chat')) manager.attachDragAndDropListeners();
  const dialog = document.querySelector<HTMLElement>('.chatlist-chat') ?? document.body.appendChild(document.createElement('div'));
  dialog.className = 'chatlist-chat';
  dialog.dataset.peerId = '' + peerId;
  const drag = (type: string) => {
    const event = new Event(type, {bubbles: true, cancelable: true});
    Object.defineProperty(event, 'dataTransfer', {value: {types: [] as string[]}});
    dialog.dispatchEvent(event);
  };
  drag('dragover');
  drag('drop');
}

/** the row's highlight goes once the drop has found its chat or given up on it */
async function dropped() {
  await vi.waitFor(() => expect(document.querySelector('.is-dragover')).toBeNull(), {timeout: 30000});
  await settle();
}

test('drops the files into the chat they were dropped on only', async() => {
  const {manager, chat} = navigation();
  chat.peerId = 41;
  const dropOnDialog = () => dropOn(manager, 42);

  switchDuringNavigation(manager);
  dropOnDialog();
  await dropped();
  expect(manager.onDocumentPaste).not.toHaveBeenCalled();

  setCurrentAccount(1);
  dropOnDialog();
  await dropped();
  expect(manager.onDocumentPaste).toHaveBeenCalledOnce();
});

/** the chosen chat as it really opens, already on its way when it is picked */
async function openingChat() {
  const {manager} = navigation();
  const render = deferredPromise<void>();
  const chat = Object.assign(Object.create(Chat.prototype), {
    appImManager: manager,
    inited: true,
    peerId: 42,
    setPeerPromise: null,
    setPeerPromiseStartedAt: 0,
    changeHistoryStorageKey: vi.fn(),
    bubbles: {setPeer: vi.fn(async() => ({cached: false, promise: render}))},
    input: {initMessagesForward: vi.fn()},
    log: {error: vi.fn()}
  });
  manager.chats = [chat];
  await chat.setPeer({peerId: 42});
  return {manager, chat, render};
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('attaches nothing to a chat already opening whose history then fails to render', async() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const {chat, render} = await openingChat();
  await openForward();

  const picked = pick(42);
  await settle();
  render.reject(new Error('render failed'));

  await expect(picked).resolves.toBe(false);
  expect(chat.input.initMessagesForward).not.toHaveBeenCalled();
});

test('attaches to neither account when the tab switches while the chosen chat is opening', async() => {
  const {manager, chat, render} = await openingChat();
  await openForward();

  const picked = pick(42);
  await settle();
  setCurrentAccount(2);
  const next = {peerId: 42, input: {initMessagesForward: vi.fn()}};
  manager.chats = [next];
  render.resolve();
  await picked;

  expect(chat.input.initMessagesForward).not.toHaveBeenCalled();
  expect(next.input.initMessagesForward).not.toHaveBeenCalled();
  expect(mocks.toast).not.toHaveBeenCalled();
});

test('no longer wants the forward attached once the tab switches while its preview loads', async() => {
  const {chat} = navigation();
  let wanted: boolean;
  chat.input.initMessagesForward.mockImplementationOnce(async(_forwarding: unknown, isWanted: () => boolean) => {
    setCurrentAccount(2);
    return wanted = isWanted();
  });
  await openForward();

  await pick(42);

  expect(wanted).toBe(false);
  expect(mocks.toast).not.toHaveBeenCalled();
});

test('opens no file preview over a chat that failed to render after sharing to it', async() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const {manager, chat} = navigation(() => Promise.reject(new Error('render failed')));
  chat.peerId = 41;
  apiManagerProxy.share = {files: [new File(['x'], 'a.txt')]} as any;
  manager.checkForShare();
  await vi.waitFor(() => expect(mocks.picker).toBeTruthy());

  await expect(pick(42)).resolves.toBe(false);

  expect(mocks.newMedia).not.toHaveBeenCalled();
  expect(mocks.toast).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
});

test('drops no files into a chat that failed to render, and says so', async() => {
  const {manager, chat} = navigation(() => Promise.reject(new Error('render failed')));
  chat.peerId = 41;

  await dropOn(manager, 42);
  await dropped();

  expect(manager.onDocumentPaste).not.toHaveBeenCalled();
  expect(manager.log.error).toHaveBeenCalledOnce();
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Error.AnError'});
  expect(document.querySelector('.is-dragover')).toBeNull();
});

/** another chat stacked over the chosen one, which is still opening */
async function stackedOverOpeningChat() {
  const opening = await openingChat();
  const top = {peerId: 43, input: {isRichMessageEditorExpanded: () => false}, beforeDestroy: vi.fn(), destroy: vi.fn()};
  opening.manager.chats.push(top);
  Object.assign(opening.chat, {publishBackground: vi.fn()});
  Object.assign(appSidebarRight, {getTab: (): undefined => undefined, replaceSharedMediaTab: vi.fn()});
  return opening;
}

test('opens no file preview over a chat gone back to whose render then fails', async() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const {manager, render} = await stackedOverOpeningChat();
  apiManagerProxy.share = {files: [new File(['x'], 'a.txt')]} as any;
  manager.checkForShare();
  await vi.waitFor(() => expect(mocks.picker).toBeTruthy());

  const picked = pick(42);
  await settle();
  render.reject(new Error('render failed'));

  await expect(picked).resolves.toBe(false);
  expect(mocks.newMedia).not.toHaveBeenCalled();
});

test('drops no files into a chat gone back to whose render then fails', async() => {
  const {manager, render} = await stackedOverOpeningChat();

  await dropOn(manager, 42);
  await settle();
  render.reject(new Error('render failed'));
  await dropped();

  expect(manager.onDocumentPaste).not.toHaveBeenCalled();
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Error.AnError'});
});

test.each([
  ['peer', {peerId: 43}],
  ['thread', {threadId: 7}],
  ['direct messages thread', {monoforumThreadId: 7}]
])('attaches no files once the chat they came to shows another %s', async(_name, change) => {
  const {manager, chat, paste} = navigation();
  Object.assign(chat, {peerId: 42});
  chat.input = {
    getEphemeralSendingSnapshot: (): undefined => undefined,
    isRichMessageEditorExpanded: () => false,
    captureRichMediaPasteTarget: (): undefined => undefined,
    isEphemeralComposerMode: () => false,
    canPaste: () => true
  };
  let allow: (allowed: boolean) => void;
  manager.canDrag = vi.fn(() => new Promise<boolean>((resolve) => allow = resolve));
  manager.onDocumentPaste = paste;

  const pasting = paste({type: 'drop'}, undefined, [new File(['x'], 'a.txt')]);
  await vi.waitFor(() => expect(allow).toBeTruthy());
  Object.assign(chat, change);
  allow(true);
  await pasting;

  expect(mocks.newMedia).not.toHaveBeenCalled();
});

test('logs and says once that the files could not be checked', async() => {
  const {manager, chat, paste} = navigation();
  chat.peerId = 41;
  chat.input = {
    getEphemeralSendingSnapshot: (): undefined => undefined,
    isRichMessageEditorExpanded: () => false,
    captureRichMediaPasteTarget: (): undefined => undefined,
    isEphemeralComposerMode: () => false
  };
  const failure = new Error('permissions failed');
  manager.canDrag = vi.fn(async() => Promise.reject(failure));
  manager.onDocumentPaste = paste;

  await dropOn(manager, 42);
  await dropped();

  expect(manager.log.error).toHaveBeenCalledExactlyOnceWith(failure);
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Error.AnError'});
});

test.each(['another row is dragged over', 'the drag leaves the row'])('opens the chat dropped on when %s while the files are read', async(meanwhile) => {
  const {manager, chat} = navigation();
  chat.peerId = 41;
  let read: (files: File[]) => void;
  mocks.readFiles = () => new Promise<File[]>((resolve) => read = resolve);
  await dropOn(manager, 42);
  await vi.waitFor(() => expect(read).toBeTruthy());

  const dropped42 = document.querySelector<HTMLElement>('.chatlist-chat');
  const other = document.body.appendChild(document.createElement('div'));
  other.className = 'chatlist-chat';
  other.dataset.peerId = '43';
  const drag = (target: HTMLElement, type: string) => {
    const event = new Event(type, {bubbles: true, cancelable: true});
    Object.defineProperty(event, 'dataTransfer', {value: {types: [] as string[]}});
    target.dispatchEvent(event);
  };
  if(meanwhile === 'another row is dragged over') drag(other, 'dragover');
  else drag(dropped42, 'dragleave');
  read([new File(['x'], 'a.txt')]);

  await vi.waitFor(() => expect(manager.onDocumentPaste).toHaveBeenCalledOnce());
  await settle();
  expect(chat.peerId).toBe(42);
  expect(dropped42.classList.contains('is-dragover')).toBe(false);
  // * the later drag keeps its highlight
  expect(other.classList.contains('is-dragover')).toBe(meanwhile === 'another row is dragged over');
});

/** a composer of another chat with a reply in it, about to be moved to the chat picked, `target` */
function replying(render?: () => Promise<void>) {
  const {manager, chat: target} = navigation(render);
  const field = () => document.body.appendChild(document.createElement('div'));
  Object.assign(target.input, {chat: target, messageInput: field(), initMessageReply: vi.fn()});
  const helperFunc = vi.fn();
  const source = Object.assign(Object.create(ChatInput.prototype), {
    chat: {peerId: 41},
    messageInput: field(),
    appImManager: manager,
    replyToMsgId: 7,
    helperFunc,
    clearHelper: vi.fn(),
    updateSendBtn: vi.fn()
  });
  mocks.replyPick = async() => ({peerId: 42 as PeerId});
  return {source, target, helperFunc};
}

const entryPoints = [
  ['the change of recipient', (source: any) => source.changeReplyRecipient(), 1],
  ['the message menu', (source: any) => source.createReplyPicker({replyToMsgId: 7, replyToPeerId: 41}), 0]
] as const;

test.each(entryPoints)('quotes into the chat picked from %s once it has rendered', async(_name, pickFrom) => {
  const render = deferredPromise<void>();
  const {source, target, helperFunc} = replying(() => render);

  const picking = pickFrom(source);
  await settle();
  expect(target.input.initMessageReply).not.toHaveBeenCalled();
  render.resolve();
  await picking;

  expect(target.input.initMessageReply).toHaveBeenCalledOnce();
  expect(helperFunc).not.toHaveBeenCalled();
});

test.each(entryPoints)('quotes nothing into a chat picked from %s that fails to render', async(_name, pickFrom, restores) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const {source, target, helperFunc} = replying(() => Promise.reject(new Error('render failed')));

  await pickFrom(source);
  await settle();

  expect(target.input.initMessageReply).not.toHaveBeenCalled();
  expect(helperFunc).toHaveBeenCalledTimes(restores);
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Error.AnError'});
});

test.each(entryPoints)('quotes nothing into a chat picked from %s that could not finish opening', async(_name, pickFrom, restores) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const {source, target, helperFunc} = replying();
  target.setPeer.mockImplementationOnce(async({peerId}: {peerId: PeerId}) => {
    target.peerId = peerId;
    target.peerChangeFailed = true;
    return {cached: false, promise: Promise.resolve()};
  });

  await pickFrom(source);
  await settle();

  expect(target.input.initMessageReply).not.toHaveBeenCalled();
  expect(helperFunc).toHaveBeenCalledTimes(restores);
});

test('says nothing when another navigation takes over from the chat picked for a reply', async() => {
  const {source, target, helperFunc} = replying(() => Promise.reject(PEER_CHANGED_ERROR));

  await source.changeReplyRecipient();

  expect(target.input.initMessageReply).not.toHaveBeenCalled();
  expect(helperFunc).toHaveBeenCalledOnce();
  expect(mocks.toast).not.toHaveBeenCalled();
});


test.each(entryPoints)('quotes nothing once a newer navigation replaced the chat picked from %s', async(_name, pickFrom, restores) => {
  const render = deferredPromise<void>();
  const {source, target, helperFunc} = replying(() => render);

  const picking = pickFrom(source);
  await settle();
  target.peerId = 43;
  render.resolve();
  await picking;

  expect(target.input.initMessageReply).not.toHaveBeenCalled();
  expect(helperFunc).toHaveBeenCalledTimes(restores);
  expect(mocks.toast).not.toHaveBeenCalled();
});

/** the composer of the chat picked, with the look-up of the quoted message held back */
function holdQuote(target: any) {
  const lookUp = deferredPromise<object>();
  const getMessageByPeer = vi.fn(() => lookUp);
  const composer = Object.assign(Object.create(ChatInput.prototype), {
    chat: target,
    messageInput: target.input.messageInput,
    seq: 0,
    managers: {appMessagesManager: {getMessageByPeer}},
    setReplyTo: vi.fn()
  });
  target.input.initMessageReply = composer.initMessageReply.bind(composer);
  return {composer, lookUp, getMessageByPeer};
}

test.each(entryPoints)('quotes nothing from %s once the chat picked is left during the message look-up', async(_name, pickFrom, restores) => {
  const {source, target, helperFunc} = replying();
  const {composer, lookUp, getMessageByPeer} = holdQuote(target);

  const picking = pickFrom(source);
  await vi.waitFor(() => expect(getMessageByPeer).toHaveBeenCalled());
  // * back to the chat the reply came from
  target.peerId = 41;
  lookUp.resolve({_: 'message', mid: 7, fromId: rootScope.myId, pFlags: {}});
  await picking;

  expect(composer.setReplyTo).not.toHaveBeenCalled();
  expect(helperFunc).toHaveBeenCalledTimes(restores);
  expect(mocks.toast).not.toHaveBeenCalled();
});

test.each(entryPoints)('says so when the message look-up for a reply from %s fails', async(_name, pickFrom, restores) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const {source, target, helperFunc} = replying();
  const {composer, lookUp, getMessageByPeer} = holdQuote(target);

  const picking = pickFrom(source);
  await vi.waitFor(() => expect(getMessageByPeer).toHaveBeenCalled());
  lookUp.reject(new Error('look-up failed'));
  await picking;

  expect(composer.setReplyTo).not.toHaveBeenCalled();
  expect(helperFunc).toHaveBeenCalledTimes(restores);
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Error.AnError'});
});
