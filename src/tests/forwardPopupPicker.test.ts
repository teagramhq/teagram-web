// * the forward popup over the real picker and its selector, so that what a retry goes to is what the selector
// * holds after the chats that got everything are taken off it
import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import rootScope from '@lib/rootScope';
import apiManagerProxy from '@lib/apiManagerProxy';
import showForwardPopup from '@components/popups/forward';
import ChatInput from '@components/chat/input';
import PaidMessagesInterceptor from '@components/chat/paidMessagesInterceptor';
import {registerHotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  refused: vi.fn(),
  stars: undefined as () => number,
  selector: undefined as any
}));
// * a try that leaves something unsent is refused with an error of no message, which keeps the picker open. The
// * send button takes up neither that nor its rejection, in the app either, so it is taken up here
vi.mock('@components/popups/pickUser', async(importOriginal) => {
  const original = await importOriginal<typeof import('@components/popups/pickUser')>();
  return {...original, default: (options: Parameters<typeof original.default>[0]) => {
    const popup = original.default(options);
    const finalize = popup.finalize;
    popup.finalize = () => finalize().catch((error: Error) => {
      if(error.message) throw error;
      mocks.refused();
    });
    return popup;
  }};
});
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

// the selector reads the top level from the registry
registerHotReloadGuard({
  appDialogsManager: {createChatList: () => document.createElement('ul')} as any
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

async function openPopup() {
  const sendText = vi.fn(async(_options: {peerId: PeerId, text: string}): Promise<void> => {});
  const sendOther = vi.fn(async(_options: {peerId: PeerId}): Promise<void> => {});
  const known: Record<string, object> = {
    appMessagesManager: {sendText, sendOther},
    appPeersManager: {getInputPeerById: async() => ({_: 'inputPeerSelf'})},
    apiManager: {getConfig: async() => ({message_length_max: 4096}), getAppConfig: async() => ({})}
  };
  // every other manager call the picker makes on its own answers with nothing
  const managers: any = new Proxy({} as any, {
    get: (_target, name: string) => name === 'acknowledged' ? managers : new Proxy(known[name] || {}, {
      get: (manager: any, method) => manager[method] || (async(): Promise<undefined> => undefined)
    })
  });
  rootScope.managers = managers;

  await showForwardPopup(undefined, undefined, true, undefined, {peerId: 7 as PeerId, id: 9});
  await vi.waitFor(() => expect(document.querySelector('.comment')).not.toBeNull());

  const selector = mocks.selector;
  const rows = [42, 43].map((peerId) => {
    const row = document.createElement('a');
    row.className = 'row';
    row.dataset.peerId = '' + peerId;
    selector.list.append(row);
    return row;
  });
  // the rows are clicked where the selector listens
  selector.container.append(selector.list);
  const field = () => document.querySelector<HTMLElement>('.comment');
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  return {
    sendText, sendOther, selector, field,
    async pick() {
      selector.setMultiSelectMode('enabled');
      for(const row of rows) {
        row.click();
        await settle();
      }
    },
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

  await popup.press();
  expect(popup.stories()).toEqual([42, 43, 42]);
  expect(mocks.refused).toHaveBeenCalledOnce();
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
  expect(mocks.refused).toHaveBeenCalledOnce();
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
  expect(mocks.refused).toHaveBeenCalledTimes(2);
});
