// * the forward popup over the real picker and its selector, so that what a retry goes to is what the selector
// * holds after the chats that got everything are taken off it
import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import rootScope from '@lib/rootScope';
import apiManagerProxy from '@lib/apiManagerProxy';
import showForwardPopup from '@components/popups/forward';
import PopupElement from '@components/popups/indexTsx';
import ChatInput from '@components/chat/input';
import PaidMessagesInterceptor from '@components/chat/paidMessagesInterceptor';
import {registerHotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  stars: undefined as () => number,
  // * the composer's chat, which a navigation leaves on the peer gone to
  chat: {} as any,
  setInnerPeer: vi.fn(async(options: {peerId: PeerId, threadId?: number}) => {
    mocks.chat.peerId = options.peerId;
    mocks.chat.threadId = options.threadId;
  }),
  initMessagesForward: vi.fn(),
  selector: undefined as any
}));
vi.mock('@lib/appImManager', () => ({AppImManager: class {}, APP_TABS: {}, default: {}}));
vi.mock('@components/toast', () => ({toast: mocks.toast, toastNew: mocks.toast}));
vi.mock('@components/wrappers/peerTitle', () => ({default: async({peerId}: {peerId: PeerId}) => document.createTextNode('' + peerId)}));
vi.mock('@components/chat/sendContextMenu', () => ({default: class {
  public setPeerParams() {}
}}));
vi.mock('@helpers/solid/animations', () => ({default: (props: any) => props.children}));
vi.mock('@stores/appState', async(importOriginal) => ({
  ...await importOriginal<typeof import('@stores/appState')>(),
  useIsFrozen: () => false
}));
vi.mock('@components/inputFieldMessage', () => ({default: (props: any) => {
  const input = document.createElement('div');
  input.className = 'comment';
  input.addEventListener('input', () => props.onInput(!!input.textContent, input.textContent.length));
  props.ref({input, setValueSilently: ({text}: {text: string}) => input.textContent = text});
  mocks.stars = props.stars;
  const button = document.createElement('button');
  button.className = 'send';
  button.addEventListener('click', () => props.btnProps.onClick());
  return [input, button];
}}));
// the real selector, without the lists it would load: the tests put their own rows in it
vi.mock('@components/appSelectPeers', async(importOriginal) => {
  const {default: AppSelectPeers} = await importOriginal<typeof import('@components/appSelectPeers')>();
  return {default: class extends AppSelectPeers {
    constructor(options: any) {
      super({...options, onFirstRender: undefined});
      mocks.selector = this;
      this.checkForTriggers = () => {};
      queueMicrotask(() => options.onFirstRender());
    }
    public loadFirst(): Promise<void> {return Promise.resolve();}
  }};
});
vi.mock('@components/topPeersList', () => ({default: () => {
  const container = document.createElement('div');
  const list = document.createElement('div');
  container.append(list);
  return {group: {container, list}, promise: new Promise(() => {})};
}}));
vi.mock('@components/foldersTabs', () => ({default: () => document.createElement('div')}));

// the picker asks the tab's mirror whether a picked chat has topics
Object.assign(apiManagerProxy, {isForum: (peerId: PeerId) => +peerId === -50, isBotforum: () => false, isMonoforum: () => false});

// where the pictures of the topics keep their gradients, as index.html has it
document.head.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'defs')).id = 'svg-defs';

// the selector reads the top level from the registry
registerHotReloadGuard({
  appDialogsManager: {createChatList: () => document.createElement('ul')} as any,
  appImManager: {setInnerPeer: mocks.setInnerPeer, chat: Object.assign(mocks.chat, {input: {initMessagesForward: mocks.initMessagesForward}})} as any
});

// the chips of the picked chats read their names and pictures from the tab's mirror
Object.assign(apiManagerProxy, {getPeer: (): undefined => undefined, getUser: (): undefined => undefined, getChat: (): undefined => undefined});

const originalManagers = rootScope.managers;
let slowMode: ReturnType<typeof vi.spyOn>;
let pay: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.clearAllMocks();
  slowMode = vi.spyOn(ChatInput, 'showSlowModeTooltipIfNeeded').mockResolvedValue(false);
  pay = vi.spyOn(PaidMessagesInterceptor, 'prepareStarsForPayment').mockResolvedValue(undefined);
});
afterEach(() => {
  // the popup of a test that leaves it open is not the next one's
  document.body.replaceChildren();
  rootScope.managers = originalManagers;
  slowMode.mockRestore();
  pay.mockRestore();
});

async function openPopup({maxLength = 4096, topics = false, forwarding, onSelect}: {
  maxLength?: number,
  topics?: boolean,
  /** forwarded messages in place of the story */
  forwarding?: {[fromPeerId: PeerId]: number[]},
  /** with no forwarded messages either: what takes the chat tapped */
  onSelect?: (peerId: PeerId) => Promise<void>
} = {}) {
  const sendText = vi.fn(async(_options: {peerId: PeerId, text: string}): Promise<void> => {});
  const sendOther = vi.fn(async(_options: {peerId: PeerId, threadId?: number}): Promise<void> => {});
  const known: Record<string, object> = {
    appMessagesManager: {sendText, sendOther},
    appPeersManager: {
      getInputPeerById: async() => ({_: 'inputPeerSelf'}),
      canManageDirectMessages: async(peerId: PeerId) => +peerId === -60,
      isMonoforum: async(peerId: PeerId) => +peerId === -60
    },
    apiManager: {getConfig: async() => ({message_length_max: maxLength}), getAppConfig: async() => ({})}
  };
  // every other manager call the picker makes on its own answers with nothing
  const managers: any = new Proxy({} as any, {
    get: (_target, name: string) => name === 'acknowledged' ? managers : new Proxy(known[name] || {}, {
      get: (manager: any, method) => manager[method] || (async(): Promise<undefined> => undefined)
    })
  });
  // * the picker's own, which the app sets as it starts
  rootScope.managers = PopupElement.MANAGERS = managers;

  await showForwardPopup(forwarding, onSelect, !topics, undefined, forwarding || onSelect ? undefined : {peerId: 7 as PeerId, id: 9});
  await vi.waitFor(() => expect(document.querySelector('.comment')).not.toBeNull());
  // * shown: a popup that has not shown yet would pass for one that closed
  const isOpen = () => document.querySelector('.popup-forward').classList.contains('active');
  await vi.waitFor(() => expect(isOpen()).toBe(true));

  const selector = mocks.selector;
  const addRows = (to: any, keys: string[]) => {
    const rows = keys.map((key) => {
      const row = document.createElement('a');
      row.className = 'row';
      row.dataset.peerId = key;
      to.list.append(row);
      return row;
    });
    // the rows are clicked where the selector listens
    to.container.append(to.list);
    return rows;
  };
  const rows = addRows(selector, ['42', '43']);
  const field = () => document.querySelector<HTMLElement>('.comment');
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  return {
    sendText, sendOther, selector, field, settle,
    isOpen,
    footerHidden: () => !!field().closest('.popup-forward-footer-content.is-hidden'),
    /** from the topics back to the list */
    async back() {
      document.querySelector<HTMLElement>('.popup-close').click();
      await settle();
    },
    /** where each story went: the chat, the topic and the direct messages thread */
    threads: () => sendOther.mock.calls.map((call: any[]) => [call[0].peerId, call[0].threadId, call[0].replyToMonoforumPeerId]),
    async pick(...peerIds: number[]) {
      selector.setMultiSelectMode('enabled');
      for(const row of rows) {
        if(peerIds.length && !peerIds.includes(+row.dataset.peerId)) continue;
        row.click();
        await settle();
      }
    },
    /** a single tap on a row, with no multi-select: it sends at once */
    async tap(peerId: number) {
      rows.find((row) => +row.dataset.peerId === peerId).click();
      await settle();
    },
    /** the topics of a forum picked in the list: the picker takes a trusted click alone, which a test has none of */
    async openForum(peerId: number, threadIds: number[]) {
      await selector.onSelect(peerId, true, {isTrusted: true});
      await settle();
      const forum = mocks.selector;
      const topics = addRows(forum, threadIds.map((threadId) => peerId + '_' + threadId));
      return {
        selector: forum,
        async pick(...threads: number[]) {
          for(const [index, threadId] of threadIds.entries()) {
            if(!threads.includes(threadId)) continue;
            topics[index].click();
            await settle();
          }
        }
      };
    },
    topics: () => sendOther.mock.calls.map(([{peerId, threadId}]) => [peerId, threadId]),
    async press() {
      document.querySelector<HTMLElement>('.send').click();
      await settle();
    },
    type(text: string) {
      field().textContent = text;
      field().dispatchEvent(new Event('input'));
    },
    texts: () => sendText.mock.calls.map(([{peerId, text}]) => [peerId, text]),
    stories: () => sendOther.mock.calls.map(([{peerId}]) => peerId)
  };
}

test('tries again only the chats that did not get everything', async() => {
  const popup = await openPopup();
  await popup.pick();
  popup.sendOther.mockRejectedValueOnce({type: 'OFFLINE'});

  await popup.press();
  expect(popup.stories()).toEqual([42, 43]);
  expect(popup.selector.getSelected()).toEqual([42]);

  expect(popup.isOpen()).toBe(true);

  await popup.press();
  expect(popup.stories()).toEqual([42, 43, 42]);
  expect(popup.isOpen()).toBe(false);
});

test('keeps the comment of a chat slow mode stopped, when another one got its comment alone', async() => {
  const popup = await openPopup();
  await popup.pick();
  popup.type('look');
  await new Promise((resolve) => setTimeout(resolve, 200));
  slowMode.mockResolvedValueOnce(true);
  popup.sendOther.mockRejectedValueOnce({type: 'OFFLINE'});

  await popup.press();
  expect(popup.texts()).toEqual([[43, 'look']]);
  expect(popup.field().textContent).toBe('look');

  await popup.press();
  expect(popup.texts()).toEqual([[43, 'look'], [42, 'look']]);
  expect(popup.stories()).toEqual([43, 42, 43]);
});

test('quotes each chat for what it still has to get, which is what it is asked to pay for', async() => {
  const popup = await openPopup();
  popup.selector.starsAmountByPeer.set(42, 10);
  popup.selector.starsAmountByPeer.set(43, 5);
  await popup.pick();
  popup.type('look');
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(mocks.stars()).toBe(30);
  // 42 gets the story alone, 43 the comment alone
  popup.sendText.mockRejectedValueOnce({type: 'OFFLINE'});
  popup.sendOther.mockResolvedValueOnce(undefined).mockRejectedValueOnce({type: 'OFFLINE'});

  await popup.press();
  expect(mocks.stars()).toBe(15);

  pay.mockClear();
  popup.sendText.mockRejectedValueOnce({type: 'OFFLINE'});
  popup.sendOther.mockRejectedValueOnce({type: 'OFFLINE'});
  await popup.press();
  const asked = pay.mock.calls as unknown as [{peerId: PeerId, messageCount: number}][];
  expect(asked.map(([{peerId, messageCount}]) => [peerId, messageCount])).toEqual([[42, 1], [43, 1]]);
  expect(mocks.stars()).toBe(15);
  expect(popup.isOpen()).toBe(true);

  // as long as what was restored, and another comment all the same: every chat gets it
  pay.mockClear();
  popup.type('read');
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(mocks.stars()).toBe(20);
  await popup.press();
  expect((pay.mock.calls as typeof asked).map(([{peerId, messageCount}]) => [peerId, messageCount])).toEqual([[42, 1], [43, 2]]);
});

test('quotes a long comment by the messages the send splits it into', async() => {
  const popup = await openPopup({maxLength: 6});
  popup.selector.starsAmountByPeer.set(42, 10);
  await popup.pick(42);
  // 15 characters, which the send splits between the words into four messages, not three
  popup.type('abc abc abc abc');
  await new Promise((resolve) => setTimeout(resolve, 200));

  expect(mocks.stars()).toBe(50);
  await popup.press();
  expect(pay).toHaveBeenCalledExactlyOnceWith({peerId: 42, messageCount: 5});
});

test('sends the next single tap to that chat alone, after slow mode stopped one', async() => {
  const popup = await openPopup();
  slowMode.mockResolvedValueOnce(true);

  await popup.tap(42);
  expect(popup.stories()).toEqual([]);
  expect(popup.selector.getSelected()).toEqual([]);
  expect(popup.selector.multiSelect).toBe('hidden');
  expect(popup.isOpen()).toBe(true);

  await popup.tap(43);
  expect(popup.stories()).toEqual([43]);
});

test('tries again only the topic that did not get the story', async() => {
  const popup = await openPopup({topics: true});
  popup.selector.setMultiSelectMode('enabled');
  const forum = await popup.openForum(-50, [1, 2]);
  await forum.pick(1, 2);
  popup.sendOther.mockResolvedValueOnce(undefined).mockRejectedValueOnce({type: 'OFFLINE'});

  await popup.press();
  expect(popup.topics()).toEqual([[-50, 1], [-50, 2]]);
  expect(forum.selector.getSelected()).toEqual(['-50_2']);

  await popup.press();
  expect(popup.topics()).toEqual([[-50, 1], [-50, 2], [-50, 2]]);
});

test('sends the next tapped topic the story alone, after slow mode stopped one', async() => {
  const popup = await openPopup({topics: true});
  const forum = await popup.openForum(-50, [1, 2]);
  slowMode.mockResolvedValueOnce(true);

  await forum.pick(1);
  expect(popup.topics()).toEqual([]);

  await forum.pick(2);
  expect(popup.topics()).toEqual([[-50, 2]]);
});

test('sends no story to a chat removed while the topics of a forum show, nor quotes it', async() => {
  const popup = await openPopup({topics: true});
  const prices: {[peerId: number]: number} = {42: 10, 43: 5};
  for(const peerId in prices) popup.selector.starsAmountByPeer.set(+peerId, prices[peerId]);
  // as the list says once it has looked the prices up
  popup.selector.onStarsAmountUpdate();
  await popup.pick();
  const forum = await popup.openForum(-50, [1]);
  expect(mocks.stars()).toBe(15);
  (forum.selector.container as HTMLElement).querySelector<HTMLElement>('.selector-user[data-key="42"]').click();
  await popup.settle();
  await forum.pick(1);
  const quoted = mocks.stars();

  await popup.press();

  expect(popup.topics()).toEqual([[43, undefined], [-50, 1]]);
  const asked = pay.mock.calls as unknown as [{peerId: PeerId, messageCount: number}][];
  expect(quoted).toBe(asked.reduce((sum, [{peerId, messageCount}]) => sum + (prices[+peerId] || 0) * messageCount, 0));
  expect(quoted).toBe(5);
});

test('tries a topic again after the chat picked with it got the story', async() => {
  const popup = await openPopup({topics: true});
  await popup.pick(42);
  const forum = await popup.openForum(-50, [1]);
  await forum.pick(1);
  slowMode.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

  await popup.press();
  expect(popup.topics()).toEqual([[42, undefined]]);
  expect(forum.selector.getSelected()).toEqual(['-50_1']);
  expect(popup.footerHidden()).toBe(false);

  await popup.press();
  expect(popup.topics()).toEqual([[42, undefined], [-50, 1]]);
});

test('keeps the topic of a story after direct messages were looked through', async() => {
  const popup = await openPopup({topics: true});
  popup.selector.setMultiSelectMode('enabled');
  const forum = await popup.openForum(-50, [1]);
  await forum.pick(1);
  await popup.back();
  await popup.openForum(-60, [99]);
  await popup.back();

  await popup.press();

  expect(popup.threads()).toEqual([[-50, 1, undefined]]);
});

test('keeps the direct messages thread of a story after topics were looked through', async() => {
  const popup = await openPopup({topics: true});
  popup.selector.setMultiSelectMode('enabled');
  const messages = await popup.openForum(-60, [99]);
  await messages.pick(99);
  await popup.back();
  await popup.openForum(-50, [1]);
  await popup.back();

  await popup.press();

  expect(popup.threads()).toEqual([[-60, undefined, 99]]);
});

test('holds the chats and the comment still until what was sent is queued', async() => {
  const popup = await openPopup();
  await popup.pick(42);
  popup.type('look');
  let queue: () => void;
  popup.sendOther.mockImplementationOnce(() => new Promise<void>((resolve) => queue = resolve));

  await popup.press();
  // a chat picked now would get what Send was not pressed for
  await popup.pick(43);
  expect(popup.selector.getSelected()).toEqual([42]);
  expect(popup.field().closest('[inert]')).not.toBeNull();

  queue();
  await popup.settle();
  expect(popup.stories()).toEqual([42]);
  expect(popup.texts()).toEqual([[42, 'look']]);
});

test('does not send again to a chat that got the story before the next one failed to be looked up', async() => {
  const popup = await openPopup();
  await popup.pick();
  popup.type('look');
  slowMode.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('lookup failed'));

  await popup.press();
  expect(popup.stories()).toEqual([42]);
  expect(popup.selector.getSelected()).toEqual([43]);
  expect(mocks.toast).toHaveBeenLastCalledWith({langPackKey: 'Error.AnError'});
  // held for the try alone
  expect(popup.field().closest('[inert]')).toBeNull();
  expect(popup.selector.freezed).toBe(false);

  await popup.press();
  expect(popup.stories()).toEqual([42, 43]);
  expect(popup.texts()).toEqual([[42, 'look'], [43, 'look']]);
});

const composerPeers = () => mocks.setInnerPeer.mock.calls.map(([{peerId}]) => peerId);

test('opens only the chat tapped after one whose composer did not open', async() => {
  const popup = await openPopup({forwarding: {[51 as PeerId]: [11]}});
  mocks.setInnerPeer.mockRejectedValueOnce(new Error('no chat'));

  await popup.tap(42);
  expect(mocks.toast).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
  expect(popup.selector.getSelected()).toEqual([]);
  expect(popup.selector.multiSelect).toBe('hidden');
  expect(popup.isOpen()).toBe(true);

  await popup.tap(43);
  expect(composerPeers()).toEqual([42, 43]);
  expect(mocks.initMessagesForward).toHaveBeenCalledOnce();
  expect(popup.sendOther).not.toHaveBeenCalled();
});

test('takes only the chat tapped after one that did not take what was shared to the app', async() => {
  const onSelect = vi.fn(async(_peerId: PeerId) => {});
  const popup = await openPopup({onSelect});
  onSelect.mockRejectedValueOnce(new Error('no chat'));

  await popup.tap(42);
  expect(popup.isOpen()).toBe(true);

  await popup.tap(43);
  expect(onSelect.mock.calls.map(([peerId]) => peerId)).toEqual([42, 43]);
});

test.each([false, true])('says a send that ends after the picker was closed failed, if it did (failed: %s)', async(fails) => {
  const popup = await openPopup();
  await popup.pick();
  let settle: (failed: boolean) => void;
  popup.sendOther.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
    settle = (failed) => failed ? reject({type: 'OFFLINE'}) : resolve();
  }));
  await popup.press();

  document.querySelector<HTMLElement>('.popup-close').click();
  await vi.waitFor(() => expect(document.querySelector('.popup-forward')).toBeNull());
  settle(fails);
  await popup.settle();

  const toasts = mocks.toast.mock.calls.map(([{langPackKey}]) => langPackKey);
  expect(toasts).toEqual(fails ? ['StorySharedTo', 'Error.AnError'] : ['StorySharedTo']);
});
