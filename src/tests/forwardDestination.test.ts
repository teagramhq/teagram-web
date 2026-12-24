import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import {AppImManager} from '@lib/appImManager';
import showForwardPopup from '@components/popups/forward';
import apiManagerProxy from '@lib/apiManagerProxy';
import rootScope from '@lib/rootScope';
import {setCurrentAccount} from '@lib/accounts/getCurrentAccount';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

/** A forward, a share or a drop goes to the chat picked for it, and to no other one that is shown instead */

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  picker: undefined as any,
  newMedia: vi.fn()
}));
vi.mock('@components/toast', () => ({toast: mocks.toast, toastNew: mocks.toast}));
vi.mock('@components/popups/pickUser', () => ({default: (options: any) => {
  mocks.picker = options;
  return {selectors: [] as unknown[]};
}}));
vi.mock('@components/popups/newMedia', () => ({default: mocks.newMedia, canSendNewMedia: vi.fn(), getCurrentNewMediaPopup: (): undefined => undefined}));
vi.mock('@components/inputFieldMessage', () => ({default: (): null => null}));
vi.mock('@helpers/files/getFilesFromEvent', () => ({default: async(_e: unknown, typesOnly?: boolean) => typesOnly ? [] : [new File(['x'], 'a.txt')]}));
vi.mock('@stores/appState', async(importOriginal) => ({
  ...await importOriginal<typeof import('@stores/appState')>(),
  useIsFrozen: () => false
}));

const originalManager = hotReloadGuard.appImManager;
const originalManagers = rootScope.managers;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.picker = undefined;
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
  document.body.replaceChildren();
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
  return {manager, chat};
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

  expect(chat.input.initMessagesForward).toHaveBeenCalledExactlyOnceWith({[51]: [11]});
});

test('attaches nothing to a chat that failed to render after the navigation', async() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const {chat} = navigation(() => Promise.reject(new Error('render failed')));
  await openForward();

  await expect(pick(42)).resolves.toBe(false);

  expect(chat.input.initMessagesForward).not.toHaveBeenCalled();
  expect(mocks.toast).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
});

test('attaches nothing when the chosen chat was already opening and then failed to', async() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const {chat} = navigation();
  let finish: () => void;
  // * a chat asked for again while it opens answers with nothing to wait for
  chat.setPeer.mockImplementationOnce(async({peerId}: {peerId: PeerId}): Promise<undefined> => {
    chat.peerId = peerId;
    chat.setPeerPromise = new Promise<void>((resolve) => finish = () => {
      chat.peerChangeFailed = true;
      resolve();
    });
  });
  await openForward();

  const picked = pick(42);
  await vi.waitFor(() => expect(finish).toBeTruthy());
  finish();

  await expect(picked).resolves.toBe(false);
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

test('drops the files into the chat they were dropped on only', async() => {
  const {manager, chat} = navigation();
  chat.peerId = 41;
  manager.attachDragAndDropListeners();
  const dialog = document.body.appendChild(document.createElement('div'));
  dialog.className = 'chatlist-chat';
  dialog.dataset.peerId = '42';
  const drag = (type: string) => {
    const event = new Event(type, {bubbles: true, cancelable: true});
    Object.defineProperty(event, 'dataTransfer', {value: {types: [] as string[]}});
    dialog.dispatchEvent(event);
  };
  const dropOnDialog = async() => {
    drag('dragover');
    drag('drop');
    await new Promise((resolve) => setTimeout(resolve, 20));
  };

  switchDuringNavigation(manager);
  await dropOnDialog();
  expect(manager.onDocumentPaste).not.toHaveBeenCalled();

  setCurrentAccount(1);
  await dropOnDialog();
  expect(manager.onDocumentPaste).toHaveBeenCalledOnce();
});
