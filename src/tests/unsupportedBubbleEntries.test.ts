import {loadChatBubbles, LOAD_CHAT_BUBBLES_TIMEOUT} from '@/tests/helpers/chatBubbles';
import '@helpers/peerIdPolyfill';
import {getMiddleware} from '@helpers/middleware';

// * what a message in the chat offers of the things the server cannot do

const featureUnavailable = vi.hoisted(() => vi.fn());
const showBoostPopup = vi.hoisted(() => vi.fn());
vi.mock('@components/popups/boost', () => ({default: showBoostPopup}));
vi.mock('@components/toast', () => ({toast: vi.fn(), toastNew: vi.fn(), hideToast: vi.fn()}));
vi.mock('@components/featureUnavailableToast', () => ({default: featureUnavailable}));
vi.mock('@lib/appImManager', () => ({AppImManager: class {}, APP_TABS: {}, default: {}}));
vi.mock('@components/avatarNew', async(importOriginal) => ({
  ...await importOriginal<typeof import('@components/avatarNew')>(),
  avatarNew: () => ({node: document.createElement('div')})
}));
vi.mock('@helpers/dom/setPeerColorToElement', () => ({setPeerColorToElement: vi.fn()}));

let ChatBubbles: typeof import('@components/chat/bubbles').default;

beforeAll(async() => {
  // * the helper stubs the proxy too: registered later, this one is the one the bubbles get
  vi.doMock('@lib/apiManagerProxy', () => ({default: {
    getUser: () => ({_: 'user', id: 5, pFlags: {}}),
    addEventListener: vi.fn()
  }}));
  ChatBubbles = (await loadChatBubbles()).bubbles.default;
}, LOAD_CHAT_BUBBLES_TIMEOUT * 3);

test.each([
  ['a one-to-one call', {type: 'voice'}],
  ['a conference call', {conferenceMsgId: '7'}]
])('a click on %s message says the server does not have the feature, and calls nobody', async(_, dataset) => {
  featureUnavailable.mockClear();
  const callUser = vi.fn(async() => {});
  const joinConference = vi.fn(async() => {});
  const chat = {
    peerId: 2,
    isPreview: false,
    selection: {isSelecting: false},
    appImManager: {getStackFromElement: vi.fn(), callUser, joinConference},
    getMessage: vi.fn()
  };
  // * the click handler is a field of the instance, so the list is made for real, without its DOM
  vi.spyOn(ChatBubbles.prototype as any, 'constructBubbles').mockImplementation(function(this: any) {
    this.chatInner = document.createElement('div');
    this.scrollable = {container: document.createElement('div')};
  });
  const bubbles = new ChatBubbles(chat as any, {} as any);
  const bubble = document.createElement('div');
  bubble.classList.add('bubble');
  bubble.dataset.mid = '7';
  bubble.dataset.peerId = '2';
  const call = document.createElement('div');
  call.classList.add('bubble-call');
  Object.assign(call.dataset, dataset);
  bubble.append(call);

  await bubbles.onBubblesClick({target: call, preventDefault: vi.fn(), stopPropagation: vi.fn()} as any);

  expect(featureUnavailable).toHaveBeenCalled();
  expect(callUser).not.toHaveBeenCalled();
  expect(joinConference).not.toHaveBeenCalled();
});

test('a shared contact offers to message the person, not to add them', () => {
  const bubbles = Object.assign(Object.create(ChatBubbles.prototype), {
    chat: {},
    managers: {appUsersManager: {isContact: async() => false}},
    webPageClickCallbacks: new WeakMap()
  });
  const messageDiv = document.createElement('div');
  const middleware = getMiddleware();

  bubbles.renderSharedContact({
    contact: {_: 'messageMediaContact', user_id: 5, phone_number: '15550100', first_name: 'Ada', last_name: '', vcard: ''},
    isOut: false,
    messageDiv,
    timeSpan: undefined,
    middleware: middleware.get()
  });

  const buttons = [...messageDiv.querySelectorAll('[class$="footer-button"], [class*="footer-button "]')].map((button) => button.textContent);
  expect(buttons).toEqual(['SharedContactMessage']);
  middleware.destroy();
});

test('a click on a boost message says the server does not have the feature, and asks for no boosts', async() => {
  featureUnavailable.mockClear();
  vi.spyOn(ChatBubbles.prototype as any, 'constructBubbles').mockImplementation(function(this: any) {
    this.chatInner = document.createElement('div');
    this.scrollable = {container: document.createElement('div')};
  });
  const chat = {
    peerId: -7,
    isPreview: false,
    selection: {isSelecting: false},
    appImManager: {getStackFromElement: vi.fn()},
    getMessage: () => ({_: 'messageService', mid: 7, pFlags: {}, action: {_: 'messageActionBoostApply', boosts: 1}})
  };
  const bubbles = new ChatBubbles(chat as any, {} as any);
  const bubble = document.createElement('div');
  bubble.classList.add('bubble');
  bubble.dataset.mid = '7';
  bubble.dataset.peerId = '-7';
  const content = document.createElement('div');
  bubble.append(content);

  await bubbles.onBubblesClick({target: content, preventDefault: vi.fn(), stopPropagation: vi.fn()} as any);

  expect(featureUnavailable).toHaveBeenCalled();
  expect(showBoostPopup).not.toHaveBeenCalled();
});

test('a click on a tag of an old saved message says the server does not have the feature; a reaction still reacts', async() => {
  featureUnavailable.mockClear();
  vi.spyOn(ChatBubbles.prototype as any, 'constructBubbles').mockImplementation(function(this: any) {
    this.chatInner = document.createElement('div');
    this.scrollable = {container: document.createElement('div')};
  });
  const {ReactionLayoutType} = await import('@components/chat/reaction');
  const sendReaction = vi.fn();
  const initSearch = vi.fn();
  const chat = {
    peerId: 2,
    isPreview: false,
    selection: {isSelecting: false},
    appImManager: {getStackFromElement: vi.fn()},
    searchSignal: (): undefined => undefined,
    getMessage: vi.fn(),
    sendReaction,
    initSearch
  };
  const bubbles = new ChatBubbles(chat as any, {} as any);
  const click = async(type: string) => {
    const bubble = document.createElement('div');
    bubble.classList.add('bubble');
    bubble.dataset.mid = '7';
    bubble.dataset.peerId = '2';
    const reactions = Object.assign(document.createElement('div'), {
      getType: () => type,
      getContext: () => ({mid: 7}),
      getReactionCount: () => ({reaction: {_: 'reactionEmoji', emoticon: '👍'}, count: 3})
    });
    // * the app's own element cannot be made by the document: it dresses itself as it is made
    const reaction: HTMLElement = new (customElements.get('reaction-element') as any)();
    reactions.append(reaction);
    bubble.append(reactions);
    await bubbles.onBubblesClick({target: reaction, preventDefault: vi.fn(), stopPropagation: vi.fn()} as any);
  };

  await click(ReactionLayoutType.Tag);

  expect(featureUnavailable).toHaveBeenCalled();
  expect(initSearch).not.toHaveBeenCalled();
  expect(sendReaction).not.toHaveBeenCalled();

  await click(ReactionLayoutType.Block);
  expect(sendReaction).toHaveBeenCalledTimes(1);
});
