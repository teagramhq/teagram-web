import '@helpers/peerIdPolyfill';
import createChatPinnedMessage from '@components/chat/pinnedMessage';
import rootScope from '@lib/rootScope';

const mocks = vi.hoisted(() => ({setHidden: undefined as ReturnType<typeof vi.fn<(hidden: boolean) => void>>}));

vi.mock('@lib/appImManager', () => ({AppImManager: class {}, APP_TABS: {}, default: {}}));
// * the real one starts the workers as it is imported
vi.mock('@lib/apiManagerProxy', () => ({default: {}}));
vi.mock('@components/chat/topbarPlate', () => ({
  default: {Body: (): null => null, Content: (): null => null, Title: (): null => null, Subtitle: (): null => null},
  createTopbarPlate: (options: {render: (props: {setHidden: (hidden: boolean) => void}) => unknown}) => {
    mocks.setHidden = vi.fn<(hidden: boolean) => void>();
    options.render({setHidden: mocks.setHidden});
    return {container: document.createElement('div'), destroy: vi.fn()};
  }
}));
vi.mock('@components/chat/replyContainer', () => ({wrapReplyDivAndCaption: vi.fn(async() => false)}));

const chatId = 777 as ChatId;
const peerId = chatId.toPeerId(true);
const PINNED_MID = 40;
const REFUSAL = {type: 'PEER_ID_INVALID', code: 400};
const LOST_CONNECTION = {type: 'NETWORK_BAD_RESPONSE'};

const plates: ReturnType<typeof createChatPinnedMessage>[] = [];

function setup({left, pins = [PINNED_MID]}: {left: boolean, pins?: number[]}) {
  let error: typeof REFUSAL | typeof LOST_CONNECTION;
  let searches = 0;
  const search = async<T>(result: T) => {
    // * a page that repeats a refused search never stops: let the test end and count it
    if(++searches > 20) return new Promise<T>(() => {});
    if(error) throw error;
    return result;
  };
  const getHistory = vi.fn(() => search({count: pins.length, history: pins, offsetIdOffset: 0}));
  const getPinnedMessage = vi.fn(() => search({count: pins.length, maxId: pins[0]}));

  const bubble = document.createElement('div');
  bubble.dataset.mid = '50';
  const peer = {_: 'channel', pFlags: (left ? {left: true} : {}) as {left?: true}};
  // * as the real cache: there is no message 0
  const getMessage = vi.fn((mid: number) => mid ? {_: 'message', mid, peerId, pFlags: {}} : undefined);
  const chat = {
    peerId,
    peer,
    isPinnedMessagesNeeded: () => true,
    getMessage,
    bubbles: {
      getBubbleByPoint: () => bubble,
      scrollable: {container: document.createElement('div'), loadedAll: {bottom: true}, isScrolledToEnd: true}
    }
  };
  const plate = createChatPinnedMessage(
    {setFloating: vi.fn()} as any,
    chat as any,
    {appMessagesManager: {getHistory, getPinnedMessage}, appPeersManager: {canPinMessage: async() => false}} as any
  );
  plates.push(plate);

  const settle = () => vi.advanceTimersByTimeAsync(1000);
  return {
    plate,
    peer,
    getMessage,
    getPinnedMessage,
    scrollable: chat.bubbles.scrollable,
    bubble,
    settle,
    searches: () => searches,
    fail: (next?: typeof error) => error = next,
    open: async() => {
      plate.setCorrectIndex(0);
      await settle();
    },
    /** the chat's scroll check, which runs as it places itself too */
    scrollCheck: async(direction: number) => {
      plate.setCorrectIndexThrottled(direction);
      chat.bubbles.scrollable.container.dispatchEvent(new Event('scroll'));
      await settle();
    },
    /** the reader's own scroll: the input, then the check it leads to */
    scroll: async(direction: number) => {
      chat.bubbles.scrollable.container.dispatchEvent(new WheelEvent('wheel', {deltaY: direction * 100}));
      plate.setCorrectIndexThrottled(direction);
      await settle();
    },
    changePins: async() => {
      rootScope.dispatchEventSingle('peer_pinned_messages', {peerId, mids: [PINNED_MID], pinned: true});
      await settle();
    },
    join: async() => {
      delete peer.pFlags.left;
      rootScope.dispatchEventSingle('chat_participation', {chatId, left: false});
      await settle();
    }
  };
}

const shown = () => mocks.setHidden.mock.calls.some(([hidden]) => hidden === false);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  plates.splice(0).forEach((plate) => plate.destroy());
  vi.useRealTimers();
});

test('asks once for the pins of a chat not joined, also while scrolling and on a pin change', async() => {
  const page = setup({left: true});
  page.fail(REFUSAL);

  await page.open();
  await vi.advanceTimersByTimeAsync(30000);
  await page.scroll(-1);
  await page.scroll(1);
  await page.changePins();
  page.plate.testMid(10);
  await page.settle();

  expect(page.searches()).toBe(1);
});

test('waits for the reader after a lost connection, then asks with one search and shows the pin', async() => {
  const page = setup({left: false});
  page.fail(LOST_CONNECTION);

  await page.open();
  const failed = page.searches();
  page.plate.setCorrectIndex(0); // * a render
  // * a short chat opens past its end, the browser pulls it back and that reads as a scroll up
  await page.scrollCheck(-1);
  await page.scrollCheck(1);
  await vi.advanceTimersByTimeAsync(10000);
  expect(page.searches()).toBe(failed);
  expect(shown()).toBe(false);

  page.fail();
  await page.scroll(-1);
  expect(page.searches()).toBe(failed + 1);
  expect(page.getMessage).not.toHaveBeenCalledWith(0);
  expect(page.plate.pinnedMessages?.mid).toBe(PINNED_MID);
  expect(shown()).toBe(true);
});

test('ignores a newest pin that arrives for an attempt already failed', async() => {
  const page = setup({left: false, pins: [60, 40, 20]});
  let answer: () => void;
  page.getPinnedMessage.mockImplementationOnce(() => new Promise((resolve) => answer = () => resolve({count: 3, maxId: 60})));
  page.fail(LOST_CONNECTION);
  await page.open();

  page.fail();
  await page.scroll(-1);
  expect(page.plate.pinnedMessages).toEqual({mid: 40, index: 1, count: 3});

  answer();
  await page.settle();
  expect(page.plate.pinnedMessages).toEqual({mid: 40, index: 1, count: 3});
});

test('asks once for each scroll gesture while the connection stays lost', async() => {
  const page = setup({left: false});
  page.fail(LOST_CONNECTION);
  await page.open();
  const failed = page.searches();

  const wheel = () => page.scrollable.container.dispatchEvent(new WheelEvent('wheel', {deltaY: -100}));
  for(let i = 0; i < 5; ++i) {
    wheel();
    await vi.advanceTimersByTimeAsync(50);
  }
  expect(page.searches()).toBe(failed + 1);

  await page.settle();
  wheel();
  await page.settle();
  expect(page.searches()).toBe(failed + 2);
});

test('asks again after a lost connection when the pins change', async() => {
  const page = setup({left: false});
  page.fail(LOST_CONNECTION);
  await page.open();

  page.fail();
  await page.changePins();
  expect(page.plate.pinnedMessages?.mid).toBe(PINNED_MID);
});

test('shows the pin once the refused reader joins', async() => {
  const page = setup({left: true});
  page.fail(REFUSAL);
  await page.open();
  expect(shown()).toBe(false);

  page.fail();
  await page.join();
  expect(page.plate.pinnedMessages?.mid).toBe(PINNED_MID);
  expect(shown()).toBe(true);
});

test('asks again when the refusal comes back after the reader has joined', async() => {
  const page = setup({left: true});
  page.fail(REFUSAL);

  page.plate.setCorrectIndex(0);
  delete page.peer.pFlags.left;
  rootScope.dispatchEventSingle('chat_participation', {chatId, left: false});
  page.fail();
  await page.settle();

  expect(page.plate.pinnedMessages?.mid).toBe(PINNED_MID);
});

test('keeps the older pin being followed when a pin change is refused just before the join', async() => {
  const page = setup({left: true, pins: [60, 40, 20]});
  // * the newest pin is in view, while the plate follows the one before it
  page.bubble.dataset.mid = '70';
  await page.plate.prepareInitial({mid: 40, index: 1, count: 3});
  page.scrollable.loadedAll.bottom = false;
  await page.plate.handleFollowingPinnedMessage();
  page.fail(REFUSAL);

  rootScope.dispatchEventSingle('peer_pinned_messages', {peerId, mids: [20], pinned: true});
  page.fail();
  await page.join();

  expect(page.plate.pinnedMessages).toEqual({mid: 40, index: 1, count: 3});
});
