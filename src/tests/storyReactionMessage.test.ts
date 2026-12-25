import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import rootScope from '@lib/rootScope';
import apiManagerProxy from '@lib/apiManagerProxy';
import appDownloadManager from '@lib/appDownloadManager';
import {setAppSettingsSilent} from '@stores/appSettings';
import {SETTINGS_INIT} from '@config/state';
import emoticonsDropdown from '@components/emoticonsDropdown';
import {createStoriesViewerWithStory} from '@components/stories/viewer';
import {registerHotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import styles from '@components/stories/viewer.module.scss';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  quizHint: vi.fn(),
  sendText: vi.fn(),
  input: undefined as any,
  stories: undefined as any,
  pickReaction: undefined as (reaction: object) => void
}));
vi.mock('@components/toast', async(importOriginal) => ({
  ...await importOriginal<typeof import('@components/toast')>(),
  toastNew: mocks.toast
}));
// what the viewer plays is read and started where the viewer keeps it: its controls do not answer in jsdom
vi.mock('@components/stories/store', async(importOriginal) => {
  const original = await importOriginal<typeof import('@components/stories/store')>();
  return {...original, useStories: () => mocks.stories = original.useStories()};
});
vi.mock('@components/quizHint', () => ({setQuizHint: mocks.quizHint}));
vi.mock('@components/chat/reactionsMenu', () => ({
  ChatReactionsMenu: class {
    public widthContainer = document.createElement('div');
    public container = document.createElement('div');
    public rendered = Promise.resolve();
    constructor(options: {onFinish: (reaction: object) => void}) {
      mocks.pickReaction = options.onFinish;
    }
    public init() {return Promise.resolve();}
    public cleanup() {}
  }
}));
// the reply field of the story, without the composer: what it sends goes through the real send
vi.mock('@components/chat/input', async(importOriginal) => {
  const {default: RealChatInput} = await importOriginal<typeof import('@components/chat/input')>();
  return {
    default: class {
      public static sendMessageWithForward = RealChatInput.sendMessageWithForward.bind(RealChatInput);
      public static showSlowModeTooltipIfNeeded = async() => false;
      public chatInput = document.createElement('div');
      public rowsWrapper = document.createElement('div');
      public messageInput = document.createElement('div');
      public emoticonsDropdown = {isActive: () => false};
      public paidMessageInterceptor = {prepareStarsForPayment: async(): Promise<undefined> => undefined};
      public onFocusChange: (focused: boolean) => void;
      constructor(public chat: any) {
        mocks.input = this;
      }
      public construct() {}
      public constructPeerHelpers() {}
      public setCanForwardStory() {}
      public setReplyTo() {}
      public freezeFocused() {}
      public updateMessageInputPlaceholder() {}
      public async getPlaceholderParams() {}
      public getDefaultParamsForSlowModeTooltip() {
        return {peerId: this.chat.peerId, managers: this.chat.managers, element: this.chatInput};
      }
    }
  };
});
vi.mock('@components/chat/chat', () => ({
  default: class {
    public peerId: PeerId;
    constructor(public appImManager: unknown, public managers: unknown) {}
    public setType() {}
    public async onChangePeer() {}
    public async finishPeerChange() {}
    public getMessageSendingParams() {return {peerId: this.peerId};}
    public destroy() {}
  }
}));

Object.assign(emoticonsDropdown, {
  getElement: ((element) => () => element)(document.createElement('div')),
  setTextColor() {},
  addEventListener() {},
  removeEventListener() {}
});

Object.assign(apiManagerProxy, {getPeer: (): undefined => undefined, getUser: (): undefined => undefined, getChat: (): undefined => undefined, getCacheContext: () => ({downloaded: 1, url: 'blob:story'}), getReaction: () => new Promise(() => {})});

// every manager call the viewer makes on its own answers with nothing
function emptyManagers(overrides: Record<string, object>) {
  const manager = (own: object = {}) => new Proxy(own, {
    get: (target: any, key) => target[key] || (async(): Promise<undefined> => undefined)
  });
  const managers: any = new Proxy({} as any, {
    get: (target, key: string) => key === 'acknowledged' ?
      managers :
      target[key] ||= manager(overrides[key])
  });
  return managers;
}

const originalManagers = rootScope.managers;
const originalMyId = rootScope.myId;
let mount: HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.input = mocks.pickReaction = undefined;
  setAppSettingsSilent(structuredClone(SETTINGS_INIT));
  vi.spyOn(appDownloadManager, 'downloadMedia').mockReturnValue(new Promise(() => {}) as any);
  rootScope.myId = 1 as PeerId;
  rootScope.managers = emptyManagers({
    appMessagesManager: {sendText: mocks.sendText},
    apiManager: {
      getConfig: async() => ({message_length_max: 4096}),
      getAppConfig: async() => ({})
    }
  });
  mount = document.body.appendChild(document.createElement('div'));
  mount.id = 'stories-viewer';
  Element.prototype.animate ||= (() => ({cancel() {}, pause() {}, finished: Promise.resolve()})) as any;
});

afterEach(() => {
  rootScope.managers = originalManagers;
  rootScope.myId = originalMyId;
  mount.remove();
});

const showStory = () => createStoriesViewerWithStory({
  peerId: 200 as PeerId,
  storyItem: {_: 'storyItem', id: 9, date: 0, expire_date: 0x7FFFFFFF, pFlags: {}, media: {_: 'messageMediaPhoto', pFlags: {}, photo: {_: 'photo', id: 1, sizes: [{_: 'photoSize', type: 'x', w: 9, h: 16, size: 1}], pFlags: {}} as any}}
});

/** picks ❤ over the focused reply field, which sends it as a message answering the story */
async function reactOverReplyField() {
  showStory();
  await vi.waitFor(() => expect(mocks.input?.onFocusChange).toBeTypeOf('function'));
  mocks.input.onFocusChange(true);
  await vi.waitFor(() => expect(mocks.pickReaction).toBeDefined());
  mocks.pickReaction({_: 'reactionEmoji', emoticon: '❤'});
}

const reactionInCenter = () => document.querySelector('.' + styles.ViewerStoryReactionCenter);

test('shows no reaction on a story whose reaction message was rejected before it was queued', async() => {
  mocks.sendText.mockRejectedValue({type: 'OFFLINE'});

  await reactOverReplyField();

  await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Teagram.Story.ReactionNotSent'}));
  expect(mocks.sendText).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({text: '❤', replyToStoryId: 9, settleOnQueued: true}));
  expect(reactionInCenter()).toBeNull();
  expect(mocks.quizHint).not.toHaveBeenCalled();
});

test('shows the reaction once its message is queued', async() => {
  mocks.sendText.mockResolvedValue(undefined);

  await reactOverReplyField();

  await vi.waitFor(() => expect(mocks.quizHint).toHaveBeenCalledOnce());
  expect(reactionInCenter()).not.toBeNull();
  expect(mocks.toast).not.toHaveBeenCalled();
});

test('plays the story again and says so when its share picker fails to open', async() => {
  let pausedForPicker: boolean;
  const showForwardPopup = vi.fn(async() => {
    pausedForPicker = mocks.stories[0].paused;
    throw new TypeError('Failed to fetch dynamically imported module');
  });
  registerHotReloadGuard({showForwardPopup} as any);
  showStory();
  await vi.waitFor(() => expect(mocks.input?.forwardStoryCallback).toBeTypeOf('function'));
  const [stories, actions] = mocks.stories;
  actions.viewerReady(true);
  // no media arrives to say how long it lasts, and one of no length is over at once
  actions.play(60_000);
  expect(stories.paused).toBe(false);

  mocks.input.forwardStoryCallback(new MouseEvent('click'));

  await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Error.AnError'}));
  expect(pausedForPicker).toBe(true);
  expect(stories.paused).toBe(false);
});
