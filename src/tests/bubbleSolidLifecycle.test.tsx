import type {Message, PeerSettings} from '@layer';
import '@helpers/peerIdPolyfill';
import {getMiddleware} from '@helpers/middleware';
import ScrollSaver from '@helpers/scrollSaver';
import {getOverlayRoot} from '@helpers/appWindow';
import lang from '@/lang';
import mediaSizes, {ScreenSize} from '@helpers/mediaSizes';
import windowSize from '@helpers/windowSize';
import {render} from 'solid-js/web';
import {makeFullMid, type FullMid} from '@appManagers/utils/messages/fullMid';
import ejectBubble from '@components/chat/bubbles/ejectBubble';
import {ChatType} from '@components/chat/chatType';
import {registerHotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import {markMessageLinkEntity} from '@lib/richTextProcessor/filterDisabledEntities';
import {AppMessagesManager} from '@appManagers/appMessagesManager';

const moduleMocks = vi.hoisted(() => {
  const noop = vi.fn();
  const getCacheContext = vi.fn(() => ({downloaded: false, url: undefined}));
  return {
    apiManagerProxy: new Proxy({getCacheContext, getAvailableReactions: vi.fn(async() => []), getStickerCachedThumb: vi.fn()}, {
      get: (target, key: string | symbol) => key in target ? target[key as keyof typeof target] : noop
    }),
    downloadMedia: vi.fn(),
    sidebarLeft: new Proxy({}, {get: () => noop}),
    leftColumnActiveClassname: 'is-left-column-shown',
    sidebarRight: new Proxy({sidebarEl: {inert: false}}, {
      get: (target, key: string | symbol) => key in target ? target[key as keyof typeof target] : noop
    }),
    toastNew: vi.fn(),
    getPeerTitle: vi.fn(async() => 'Alice'),
    rootScope: {
      myId: 0,
      premium: false,
      managers: new Proxy({}, {get: () => ({})}),
      addEventListener: noop,
      removeEventListener: noop,
      dispatchEvent: noop,
      dispatchEventSingle: noop
    }
  };
});

const nativeVideoRecorderMock = vi.hoisted(() => ({supported: false}));
vi.mock('@helpers/videoRecorder/nativeVideoRecorder', () => ({
  default: class {
    releaseStream = vi.fn();
  },
  isNativeVideoRecorderSupported: () => nativeVideoRecorderMock.supported
}));

vi.mock('@lib/apiManagerProxy', () => ({default: moduleMocks.apiManagerProxy}));
vi.mock('@lib/appDownloadManager', () => ({default: {downloadMedia: moduleMocks.downloadMedia}}));
vi.mock('@appManagers/utils/stickers/getStickerEffectThumb', () => ({default: vi.fn()}));
vi.mock('@lib/lottie/lottieLoader', () => ({default: {loadLottieWorkers: vi.fn(), loadAnimationWorker: vi.fn()}}));
vi.mock('@components/wrappers/stickerAppearance', () => ({
  default: vi.fn(() => ({
    canBuildImage: () => true,
    canBuildSilhouette: () => false,
    setSilhouette: vi.fn(),
    upgradeToImage: vi.fn(),
    onMediaFirstFrame: vi.fn()
  })),
  onAnimationEnd: vi.fn()
}));
vi.mock('@components/sidebarLeft', () => ({default: moduleMocks.sidebarLeft, LEFT_COLUMN_ACTIVE_CLASSNAME: moduleMocks.leftColumnActiveClassname}));
vi.mock('@components/sidebarRight', () => ({default: moduleMocks.sidebarRight}));
vi.mock('@components/wrappers/getPeerTitle', () => ({default: moduleMocks.getPeerTitle}));
vi.mock('@components/toast', async(importOriginal) => ({
  ...await importOriginal<typeof import('@components/toast')>(),
  toastNew: moduleMocks.toastNew
}));
vi.mock('@lib/rootScope', () => ({default: moduleMocks.rootScope}));
vi.mock('@environment/touchSupport', () => ({default: false}));
vi.mock('@stores/contentSettings', () => ({
  default: () => ({
    sensitiveEnabled: () => false,
    sensitiveCanChange: () => false,
    needAgeVerification: () => false,
    ageVerified: () => false,
    ignoreRestrictionReasons: (): string[] => []
  })
}));
vi.mock('@stores/stars', () => ({default: () => () => 0}));
vi.mock('@hooks/usePeerTranslation', () => ({default: (): undefined => undefined}));
vi.mock('@hooks/useAutoDownloadSettings', () => ({default: () => ({photo: 0, video: 0, file: 0})}));

let ChatBubbles: typeof import('@components/chat/bubbles').default;
let PEER_CHANGED_ERROR: typeof import('@components/chat/bubbles').PEER_CHANGED_ERROR;
let Chat: typeof import('@components/chat/chat').default;
let ChatInput: typeof import('@components/chat/input').default;
let AppImManager: typeof import('@lib/appImManager').AppImManager;
let BubbleGroups: typeof import('@components/chat/bubbleGroups').default;
let BubbleGroup: typeof import('@components/chat/bubbleGroups').BubbleGroup;
let getInitialHistoryLoadCount: typeof import('@components/chat/bubbles').getInitialHistoryLoadCount;
let cancelPendingHiddenLinksEvent: typeof import('@components/chat/bubbles').cancelPendingHiddenLinksEvent;
let disposeChatInnerMiddlewareAfterDetach: typeof import('@components/chat/bubbles').disposeChatInnerMiddlewareAfterDetach;
let isBubbleUiCurrent: typeof import('@components/chat/bubbles').isBubbleUiCurrent;
let isTestPeerNonContactRequestCurrent: typeof import('@components/chat/bubbles').isTestPeerNonContactRequestCurrent;
let retainMessageLinkPolicyOnCleanup: typeof import('@components/chat/bubbles').retainMessageLinkPolicyOnCleanup;
let setBubbleHiddenLinksPending: typeof import('@components/chat/bubbles').setBubbleHiddenLinksPending;
let shouldForceHideNonContactLinkTest: typeof import('@components/chat/bubbles').shouldForceHideNonContactLinkTest;
const originalResizeObserver = globalThis.ResizeObserver;

beforeAll(async() => {
  class IntersectionObserverMock {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  class WorkerMock {
    addEventListener() {}
    removeEventListener() {}
    postMessage() {}
    start() {}
    terminate() {}
  }

  vi.stubGlobal('IntersectionObserver', IntersectionObserverMock);
  vi.stubGlobal('Worker', WorkerMock);
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener() {}, removeEventListener() {}}));
  vi.stubGlobal('CSS', {supports: () => false, escape: (value: string) => value});
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/webp;base64,');
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  ({
    default: ChatBubbles,
    PEER_CHANGED_ERROR,
    getInitialHistoryLoadCount,
    cancelPendingHiddenLinksEvent,
    disposeChatInnerMiddlewareAfterDetach,
    isBubbleUiCurrent,
    isTestPeerNonContactRequestCurrent,
    retainMessageLinkPolicyOnCleanup,
    setBubbleHiddenLinksPending,
    shouldForceHideNonContactLinkTest
  } = await import('@components/chat/bubbles'));
  registerHotReloadGuard({appSidebarRight: moduleMocks.sidebarRight} as any);
  Chat = (await import('@components/chat/chat')).default;
  ChatInput = (await import('@components/chat/input')).default;
  AppImManager = (await import('@lib/appImManager')).AppImManager;
  ({default: BubbleGroups, BubbleGroup} = await import('@components/chat/bubbleGroups'));
  // Importing the whole bubbles graph costs far more than the default hook
  // budget once the rest of the suite is competing for the same CPU.
}, 120_000);

afterEach(() => {
  vi.useRealTimers();
  vi.stubGlobal('ResizeObserver', originalResizeObserver);
  document.body.replaceChildren();
  moduleMocks.sidebarRight.sidebarEl.inert = false;
  moduleMocks.toastNew.mockClear();
  moduleMocks.getPeerTitle.mockClear();
});

async function expectPeerChangeFailedToast() {
  await vi.waitFor(() => expect(moduleMocks.toastNew).toHaveBeenCalledWith({
    langPackKey: 'Teagram.Chat.PeerChangeFailed',
    langPackArguments: ['Alice']
  }));
}

const peerId = 10 as PeerId;

function makeSetPeerHarness(pendingHistory: Promise<void>, finishPeerChangePromise: Promise<unknown> = Promise.resolve()) {
  const isAnyGroup = vi.fn(() => Promise.resolve(false));
  const isStartButtonNeeded = vi.fn(() => Promise.resolve(false));
  const setPeerLogger = Object.assign(vi.fn(), {warn: vi.fn(), error: vi.fn()});
  const getHistory1 = vi.fn(() => Promise.resolve({cached: true, promise: pendingHistory}));
  const finishPeerChange = vi.fn(() => finishPeerChangePromise);
  const historyStorage = {maxId: 0, history: {length: 0}};
  const chat = {
    peerId,
    isAnyGroup: true,
    isBot: false,
    isBroadcast: false,
    isMegagroup: false,
    isRestricted: false,
    bubbles: {lazyLoadQueue: {queueId: 0}},
    onChangePeer: vi.fn(() => Promise.resolve()),
    finishPeerChange,
    revealPreparedBackground: vi.fn(),
    isPinnedMessagesNeeded: vi.fn(() => false),
    dispatchEvent: vi.fn(),
    getHistoryStorage: () => historyStorage,
    isStartButtonNeeded,
    appImManager: {getChatSavedPosition: (): undefined => undefined}
  } as any;
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    setPeerTempId: 0,
    chat,
    unreadedSeen: new Set<number>(),
    managers: {
      appPeersManager: {isAnyGroup},
      apiFileManager: {setQueueId: vi.fn()},
      appMessagesManager: {
        getReadMaxIdIfUnread: vi.fn(async() => 0),
        getInboxReadMaxId: vi.fn(async() => 0),
        getEphemeralHistory: vi.fn(async() => [])
      },
      appProfileManager: {getPeerSettings: vi.fn(() => new Promise<never>(() => undefined))},
      acknowledged: {appProfileManager: {getPeerSettings: vi.fn(async() => ({cached: false, result: Promise.resolve(undefined)}))}}
    },
    log: Object.assign(vi.fn(), {bindPrefix: () => setPeerLogger}),
    followStack: [],
    container: document.createElement('div'),
    preloader: {attach: vi.fn(), detach: vi.fn()},
    scrollable: {
      lastScrollDirection: 0,
      lastScrollPosition: 0,
      replaceChildren: vi.fn(),
      setScrollPositionSilently: vi.fn(),
      updateThumb: vi.fn(),
      onScroll: vi.fn()
    },
    dateMessages: {},
    destroyResizeObserver: vi.fn(),
    cleanup: vi.fn(),
    refreshTestPeerNonContactState: vi.fn(),
    createChatInner: () => document.createElement('div'),
    lazyLoadQueue: {lock: vi.fn(), unlock: vi.fn()},
    getHistory1
  }) as any;

  return {harness, chat, finishPeerChange, getHistory1, isAnyGroup, isStartButtonNeeded, setPeerLogger};
}

function makeMountableSetPeerHarness(pendingHistory: Promise<void> = Promise.resolve()) {
  const setup = makeSetPeerHarness(pendingHistory);
  const {harness, chat} = setup;
  const events: string[] = [];
  chat.type = 'chat';
  chat.animationGroup = 'chat';
  chat.revealPreparedBackground = vi.fn();
  chat.isPinnedMessagesNeeded = vi.fn(() => false);
  chat.dispatchEvent = vi.fn();
  chat.input = {startParam: undefined};
  harness.chatInner = document.createElement('div');
  harness.createChatInner = () => document.createElement('div');
  harness.container = document.createElement('div');
  harness.dateMessages = {};
  harness.scrollable = {
    loadedAll: {bottom: false},
    lastScrollDirection: 0,
    lastScrollPosition: 0,
    replaceChildren: vi.fn(() => events.push('replace')),
    setScrollPositionSilently: vi.fn(),
    updateThumb: vi.fn(),
    onScroll: vi.fn()
  };
  harness.middlewareHelper = {get: () => () => true};
  harness.onRenderScrollSet = vi.fn();
  harness.onScroll = vi.fn();
  harness.loadEphemeralHistory = vi.fn();
  harness.setFetchReactionsInterval = vi.fn(async() => undefined);
  harness.setFetchHistoryInterval = vi.fn(async() => undefined);
  harness.managers.appMessagesManager = {
    getDialogOnly: vi.fn(async() => undefined),
    getEphemeralHistory: vi.fn(async() => [])
  };

  return {...setup, events};
}

function makePeerChangeChat() {
  const events: string[] = [];
  const dispatchEvent = vi.fn();
  const chatInput = document.createElement('div');
  const messageInput = document.createElement('div');
  const input = Object.assign(Object.create(ChatInput.prototype), {
    peerChanging: false,
    chatInput,
    messageInput
  }) as any;
  input.finishPeerChange = vi.fn(async() => () => events.push('input'));
  const sharedMediaTab = {
    fillProfileElements: vi.fn(async() => () => events.push('sharedMedia')),
    loadSidebarMedia: vi.fn()
  };
  const chat = Object.assign(Object.create(Chat.prototype), {
    peerId,
    peerChanged: false,
    peerChangeFailed: false,
    cleanup: vi.fn(),
    topbar: {finishPeerChange: vi.fn(async() => () => events.push('topbar'))},
    bubbles: {finishPeerChange: vi.fn(async() => () => events.push('bubbles')), lazyLoadQueue: {queueId: 0}},
    input,
    sharedMediaTab,
    sharedMediaTabs: [sharedMediaTab],
    handleBackgrounds: vi.fn(async() => () => events.push('backgrounds')),
    log: Object.assign(vi.fn(), {warn: vi.fn(), error: vi.fn(), setPrefix: vi.fn()}),
    isMainChat: true,
    type: 'chat',
    container: {dataset: {}, hidden: false, classList: {toggle: vi.fn()}},
    appImManager: {getChatSavedPosition: vi.fn(() => undefined), dispatchEvent}
  });

  return {chat, input, chatInput, messageInput, sharedMediaTab, events, dispatchEvent};
}

function makeChatSetPeerHarness(setBubblesPeer: ReturnType<typeof vi.fn>) {
  const chat = Object.assign(Object.create(Chat.prototype), {
    appImManager: {isSamePeer: vi.fn(() => true)},
    inited: true,
    peerId,
    setPeerPromise: null,
    setPeerPromiseStartedAt: 0,
    changeHistoryStorageKey: vi.fn(),
    bubbles: {setPeer: setBubblesPeer},
    log: {error: vi.fn()}
  }) as any;

  return chat;
}

function makeGiftButtonHarness(getProfile: () => Promise<unknown>, getGlobalPrivacySettings: () => Promise<unknown>) {
  const chat = {peerId, type: 'chat', log: {error: vi.fn()}};
  const giftButtonClassList = {add: vi.fn(), toggle: vi.fn()};
  const input = Object.assign(Object.create(ChatInput.prototype), {
    chat,
    btnSendGift: {classList: giftButtonClassList},
    managers: {
      appPeersManager: {isBot: vi.fn(async() => false)},
      appProfileManager: {getProfile},
      appPrivacyManager: {getGlobalPrivacySettings}
    }
  }) as any;

  return {input, chat, giftButtonClassList};
}

test('records the chat width from its initial resize observer entry', () => {
  let observeResize!: ResizeObserverCallback;
  const resizeObserverDescriptor = Object.getOwnPropertyDescriptor(window, 'ResizeObserver');
  class ResizeObserverMock {
    constructor(callback: ResizeObserverCallback) {
      observeResize = callback;
    }
    observe() {}
  }

  Object.defineProperty(window, 'ResizeObserver', {configurable: true, value: ResizeObserverMock});
  try {
    const harness = Object.assign(Object.create(ChatBubbles.prototype), {
      scrollable: {container: document.createElement('div')},
      resizeObserver: undefined,
      reflowWasWidth: undefined
    }) as any;

    harness.createResizeObserver();
    observeResize([{contentRect: {width: 640, height: 480}} as ResizeObserverEntry], {} as ResizeObserver);

    expect(harness.reflowWasWidth).toBe(640);
  } finally {
    if(resizeObserverDescriptor) Object.defineProperty(window, 'ResizeObserver', resizeObserverDescriptor);
    else delete (window as any).ResizeObserver;
  }
});

test('reuses new-peer metadata and skips bot startup lookups for regular peers', async() => {
  const pendingHistory = new Promise<void>(() => {});
  const {harness, getHistory1, isAnyGroup, isStartButtonNeeded} = makeSetPeerHarness(pendingHistory);

  let setPeerError: unknown;
  const pending = harness.setPeer({peerId, samePeer: false, sameSearch: false}).catch((error: unknown) => {
    setPeerError = error;
  });
  await pending;

  expect(setPeerError).toBeUndefined();
  expect(getHistory1).toHaveBeenCalled();
  expect(isStartButtonNeeded).not.toHaveBeenCalled();
  expect(isAnyGroup).not.toHaveBeenCalled();
  expect(harness.passEntities).toEqual({messageEntityBotCommand: true});
});

test('prefetches read cursor and ephemeral history before the opening chat renders bubbles', async() => {
  const openingPeerId = (peerId as ChatId).toPeerId(true);
  const pendingHistory = new Promise<void>(() => {});
  const {harness} = makeSetPeerHarness(pendingHistory);
  const readCursorPromise = new Promise<number>(() => {});
  const ephemeralHistoryPromise = Promise.resolve([]);
  const getInboxReadMaxId = vi.fn(() => readCursorPromise);
  const getEphemeralHistory = vi.fn(() => ephemeralHistoryPromise);
  harness.chat.type = ChatType.Chat;
  harness.chat.peerId = openingPeerId;
  harness.managers.appMessagesManager.getInboxReadMaxId = getInboxReadMaxId;
  harness.managers.appMessagesManager.getEphemeralHistory = getEphemeralHistory;

  await harness.setPeer({peerId: openingPeerId, samePeer: false, sameSearch: false});

  expect(getInboxReadMaxId).toHaveBeenCalledWith(openingPeerId, undefined);
  expect(harness.openingReadMaxId.promise).toBe(readCursorPromise);
  expect(getEphemeralHistory).toHaveBeenCalledWith({peerId: openingPeerId, threadId: undefined});
  expect(harness.openingEphemeralHistory.promise).toBe(ephemeralHistoryPromise);
});

test('dismisses the loading indicator only after current chat messages are mounted', () => {
  const container = document.createElement('div');
  const chatInner = document.createElement('div');
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  bubble.dataset.mid = '1';
  const preloader = {detached: false, detach: vi.fn()};
  const harness = {container, chatInner, preloader};
  const dismiss = () => (ChatBubbles.prototype as any).dismissPreloaderForVisibleHistory.call(harness);

  chatInner.append(bubble);
  dismiss();
  expect(preloader.detach).not.toHaveBeenCalled();
  container.append(chatInner);
  document.body.append(container);
  bubble.remove();
  dismiss();
  expect(preloader.detach).not.toHaveBeenCalled();
  chatInner.append(bubble);
  dismiss();
  expect(preloader.detach).toHaveBeenCalledWith(true);
  container.remove();
});

test('immediate preloader dismissal removes its nodes before the next frame', async() => {
  const {default: ProgressivePreloader} = await import('@components/preloader');
  const container = document.createElement('div');
  document.body.append(container);
  const preloader = new ProgressivePreloader({cancelable: false});
  preloader.attach(container);
  expect(container.querySelector('.preloader-container')).not.toBeNull();
  preloader.detach(true);
  expect(container.querySelector('.preloader-container')).toBeNull();
  preloader.attach(container);
  expect(container.querySelector('.preloader-container')).not.toBeNull();
  preloader.detach(true);
  container.remove();
});

test('the cached settings of a new peer go into its first render, and a same-peer jump keeps the peer they are for', async() => {
  const settings = {_: 'peerSettings', pFlags: {}} as any;
  const {harness} = makeMountableSetPeerHarness();
  harness.chat.getMessageByPeer = (): undefined => undefined;
  harness.skippedMids = new Set();
  harness.getMountedBubble = vi.fn(async() => ({bubble: document.createElement('div')}));
  harness.managers.acknowledged.appProfileManager.getPeerSettings = vi.fn(async() => ({cached: true, result: settings}));

  const first = await harness.setPeer({peerId, samePeer: false, sameSearch: false});
  expect(harness.peerSettings).toBe(settings);
  expect(harness.peerSettingsPeerId).toBe(peerId);

  await harness.setPeer({peerId, samePeer: true, sameSearch: true});
  await expect(first.promise).rejects.toBe(PEER_CHANGED_ERROR);
  expect(harness.peerSettings).toBe(settings);
  expect(harness.peerSettingsPeerId).toBe(peerId);
});

describe('what a chat change restores of the reads it holds', () => {
  const CLEAN_SETTINGS = {_: 'peerSettings', pFlags: {add_contact: true}} as PeerSettings;
  const pendingSettings = () => new Promise<never>(() => undefined);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  // * a non-contact's chat holds its reads (`isReadHeld`) until the settings come; the cleanup drops what it holds
  function makeHeldChatHarness() {
    const setup = makeMountableSetPeerHarness();
    const {harness} = setup;
    harness.chat.getMessageByPeer = (): undefined => undefined;
    harness.skippedMids = new Set();
    harness.getMountedBubble = vi.fn(async() => ({bubble: document.createElement('div')}));
    harness.cleanup = vi.fn(() => {
      harness.heldRead = undefined;
      harness.unreadedSeen.clear();
      harness.unreadedChat = undefined;
    });
    harness.managers.appProfileManager.getPeerSettings = vi.fn(pendingSettings);
    harness.scrollable.container = document.createElement('div');
    harness.bubbleGroups = {groups: [], firstGroup: undefined, lastGroup: undefined};
    harness.messageLinkPolicyStates = new Set();
    harness.hiddenLinksPendingBubbles = new Set();
    return setup;
  }

  test('a same-peer jump keeps the reads the chat holds', async() => {
    const {harness} = makeHeldChatHarness();
    harness.heldRead = {peerId, threadId: undefined, monoforumThreadId: undefined, maxId: 150};
    harness.unreadedSeen = new Set([160]);
    harness.unreadedChat = {peerId};

    // * another search in the same chat: it goes on to the cleanup, which is what drops the reads
    await harness.setPeer({peerId, samePeer: true, sameSearch: false});
    expect(harness.heldRead).toEqual(expect.objectContaining({peerId, maxId: 150}));
    expect([...harness.unreadedSeen]).toEqual([160]);
    expect(harness.unreadedChat).toEqual({peerId});
  });

  test('a new peer that has no settings yet asks for them once its history is rendered', async() => {
    const {harness} = makeHeldChatHarness();

    await harness.setPeer({peerId, samePeer: false, sameSearch: false});
    await settle();
    expect(harness.managers.appProfileManager.getPeerSettings).toHaveBeenCalledWith(peerId);
  });

  test('a chat marked unread is read once the hold goes, not when it opens', async() => {
    const {harness} = makeHeldChatHarness();
    const markDialogUnread = vi.fn();
    harness.managers.appMessagesManager.markDialogUnread = markDialogUnread;
    harness.managers.appMessagesManager.getDialogOnly = vi.fn(async() => ({_: 'dialog', top_message: 160, pFlags: {unread_mark: true}}));

    await harness.setPeer({peerId, samePeer: false, sameSearch: false});
    await settle();
    expect(markDialogUnread).not.toHaveBeenCalled();
    expect(harness.heldRead).toEqual(expect.objectContaining({peerId, maxId: 160, unreadMark: true}));

    harness.setPeerSettings(peerId, CLEAN_SETTINGS);
    await settle();
    expect(markDialogUnread).toHaveBeenCalledOnce();
    expect(markDialogUnread).toHaveBeenCalledWith(expect.objectContaining({peerId, read: true, maxId: 160}));
  });

  test('the layout of a chat that has settled is remembered for its next opening', async() => {
    const {harness} = makeMountableSetPeerHarness();
    const rememberLayout = harness.rememberLayout = vi.fn();

    await harness.setPeer({peerId, samePeer: false, sameSearch: false});
    // * once the chat has settled for a second, in the frame after
    await vi.waitFor(() => expect(rememberLayout).toHaveBeenCalledOnce(), {timeout: 3000});
  });

  test('a bubble replacing one on screen is shown changing into it, and the one it replaces goes once that is shown', async() => {
    const message = descriptionPollMessage(3.0001);
    const fullMid = makeFullMid(message);
    const bubble = document.createElement('div');
    const source = document.createElement('div');
    document.body.append(source);
    const destroy = vi.fn();
    source.middlewareHelper = {destroy} as any;
    const bubbles: Record<string, HTMLElement> = {[fullMid]: bubble};
    // * the change is shown once this is settled
    let shown: () => void = () => undefined;
    const transition = {play: vi.fn(() => Promise.resolve())};
    const bubbleGroups = {
      firstGroup: undefined as {firstMid?: string} | undefined,
      lastGroup: undefined as {lastMid?: string} | undefined,
      mountUnmountGroups: vi.fn()
    };
    const harness = Object.assign(Object.create(ChatBubbles.prototype), {
      bubbles,
      bubblesToReplace: new Map([[bubble, {source, fullMid, previousFullMidSkipped: false}]]),
      changedMids: new Map(),
      bubbleGroups: {...bubbleGroups, getItemByBubble: (): undefined => undefined},
      chat: {selection: {isSelecting: false}, setPeerPromise: false},
      preloader: {detached: true},
      hiddenLinksPendingBubbles: new Set(),
      log: Object.assign(vi.fn(), {error: vi.fn(), warn: vi.fn()}),
      lazyLoadQueue: {setAllSeen: vi.fn()},
      getBubble: (fullMid: string) => bubbles[fullMid],
      makeFullMid: (currentMessage: Message.message) => makeFullMid(currentMessage),
      groupBubbles: vi.fn(() => ({groups: [], avatarPromises: []})),
      setUnreadDelimiter: vi.fn(() => Promise.resolve()),
      prepareToSaveScroll: vi.fn(() => ({restoreScroll: vi.fn(), scrollSaver: {replaceSaved: vi.fn()}})),
      captureReplacementTransition: vi.fn(() => transition),
      showBubbleTransition: vi.fn(() => {
        harness.bubbleTransitionPromise = new Promise<void>((resolve) => shown = resolve);
      })
    }) as any;
    const log = Object.assign(vi.fn(), {groupCollapsed: vi.fn(), groupEnd: vi.fn()});

    await harness.processBatch([{message, bubble, promises: [], updatePosition: true}], (promise: Promise<unknown>) => promise, log);
    expect(harness.captureReplacementTransition).toHaveBeenCalledWith(new Set([bubble]));
    expect(harness.showBubbleTransition).toHaveBeenCalledWith(transition);
    // * the source is taken out of the list, but kept until the change has been shown
    expect(source.isConnected).toBe(false);
    await settle();
    expect(destroy).not.toHaveBeenCalled();

    shown();
    await settle();
    expect(destroy).toHaveBeenCalledOnce();
  });
});

test('prepares cached peer completion while initial history renders', async() => {
  const pendingHistory = new Promise<void>(() => {});
  const {harness, finishPeerChange} = makeSetPeerHarness(pendingHistory);

  await harness.setPeer({peerId, samePeer: false, sameSearch: false});

  expect(finishPeerChange).toHaveBeenCalledTimes(1);
});

test('keeps cached bubbles from mounting until peer preparation is ready', async() => {
  let resolvePreparation!: () => void;
  const preparationReady = new Promise<void>((resolve) => {
    resolvePreparation = resolve;
  });
  const {harness, chat, events} = makeMountableSetPeerHarness();
  chat.finishPeerChange = vi.fn(async() => ({
    ready: preparationReady,
    apply: async() => events.push('apply')
  }));

  let resolvePreloaderAttached!: () => void;
  const preloaderAttached = new Promise<void>((resolve) => {
    resolvePreloaderAttached = resolve;
  });
  harness.preloader.attach = vi.fn(() => resolvePreloaderAttached());
  const setPeer = harness.setPeer({peerId, samePeer: false, sameSearch: false});
  await preloaderAttached;
  const result = await setPeer;

  expect(events).toEqual([]);
  expect(harness.scrollable.replaceChildren).not.toHaveBeenCalled();

  resolvePreparation();
  await result.promise;

  expect(events).toEqual(['replace', 'apply']);
});

test('logs a failed bubble peer change while preserving the rejection for its caller', async() => {
  const failure = new Error('peer change failed');
  const chat = makeChatSetPeerHarness(vi.fn(() => Promise.reject(failure)));

  await expect(Chat.prototype.setPeer.call(chat, {peerId})).rejects.toBe(failure);

  await vi.waitFor(() => {
    expect(chat.log.error).toHaveBeenCalledWith(expect.any(String), peerId, failure);
  });
});

test('logs the originating peer when a superseded peer change rejects', async() => {
  let rejectFirstBubbleSetPeer!: (error: Error) => void;
  const firstBubbleSetPeerPromise = new Promise<never>((_resolve, reject) => {
    rejectFirstBubbleSetPeer = reject;
  });
  let resolveSecondBubbleSetPeer!: () => void;
  const secondBubbleSetPeerPromise = new Promise<undefined>((resolve) => {
    resolveSecondBubbleSetPeer = () => resolve(undefined);
  });
  const bubbleSetPeer = vi.fn()
    .mockReturnValueOnce(firstBubbleSetPeerPromise)
    .mockReturnValueOnce(secondBubbleSetPeerPromise);
  const failure = new Error('superseded peer change failed');
  const {chat} = makeMountableSetPeerHarness();
  const previousPeerId = (peerId + 2) as PeerId;
  const failingPeerId = peerId;
  const currentPeerId = (peerId + 1) as PeerId;
  chat.peerId = previousPeerId;
  Object.setPrototypeOf(chat, Chat.prototype);
  chat.appImManager = {
    isSamePeer: vi.fn((currentChat: typeof chat, options: {peerId: PeerId}) => currentChat.peerId === options.peerId),
    dispatchEvent: vi.fn()
  };
  chat.peerIdSignal = [previousPeerId, (nextPeerId: PeerId) => chat.peerId = nextPeerId];
  chat.inited = true;
  chat.peerChangeFailed = false;
  chat.setPeerPromise = null;
  chat.setPeerPromiseStartedAt = 0;
  chat.middlewareHelper = getMiddleware();
  chat.changeHistoryStorageKey = vi.fn();
  chat.log = {error: vi.fn()};
  chat.bubbles = {setPeer: bubbleSetPeer};

  const firstSetPeer = Chat.prototype.setPeer.call(chat, {peerId: failingPeerId});
  const secondSetPeer = Chat.prototype.setPeer.call(chat, {peerId: currentPeerId});
  expect(chat.peerId).toBe(currentPeerId);
  rejectFirstBubbleSetPeer(failure);

  try {
    await expect(firstSetPeer).rejects.toBe(failure);
    await vi.waitFor(() => {
      expect(chat.log.error).toHaveBeenCalledWith('chat peer change failed:', failingPeerId, failure);
    });
  } finally {
    resolveSecondBubbleSetPeer();
    await secondSetPeer;
    await chat.setPeerPromise;
    chat.middlewareHelper.clean();
  }
});

test('does not log canceled bubble peer changes', async() => {
  const chat = makeChatSetPeerHarness(vi.fn(() => Promise.reject(PEER_CHANGED_ERROR)));
  const setPeer = Chat.prototype.setPeer.call(chat, {peerId});
  const trackedSetPeer = chat.setPeerPromise;

  await expect(setPeer).rejects.toBe(PEER_CHANGED_ERROR);
  await trackedSetPeer;

  expect(chat.log.error).not.toHaveBeenCalled();
});

test('logs cached peer render failures in the app im manager', async() => {
  const failure = new Error('cached render failed');
  const chat = {
    peerId,
    setPeer: vi.fn(async() => ({cached: true, promise: Promise.reject(failure)}))
  };
  const error = vi.fn();
  const manager = Object.assign(Object.create(AppImManager.prototype), {
    managers: {appPeersManager: {getPeerMigratedTo: vi.fn(async() => undefined)}},
    chats: [chat],
    isSamePeer: vi.fn(() => false),
    appChatBackground: {getReadyPromise: vi.fn(() => Promise.resolve())},
    log: {error}
  }) as any;

  await AppImManager.prototype.setPeer.call(manager, {peerId});

  await vi.waitFor(() => {
    expect(error).toHaveBeenCalledWith(expect.any(String), peerId, failure);
  });
});

test('logs the originating peer when a cached render is superseded', async() => {
  let rejectCachedRender!: (error: Error) => void;
  const cachedRender = new Promise<void>((_resolve, reject) => {
    rejectCachedRender = reject;
  });
  const failure = new Error('cached render failed');
  const firstPeerId = peerId;
  const secondPeerId = (peerId + 1) as PeerId;
  const firstChat = {
    peerId: firstPeerId,
    setPeer: vi.fn(async() => ({cached: true, promise: cachedRender}))
  };
  const secondChat = {peerId: secondPeerId};
  const error = vi.fn();
  const manager = Object.assign(Object.create(AppImManager.prototype), {
    managers: {appPeersManager: {getPeerMigratedTo: vi.fn(async() => undefined)}},
    chats: [firstChat],
    isSamePeer: vi.fn(() => false),
    appChatBackground: {getReadyPromise: vi.fn(() => Promise.resolve())},
    log: {error}
  }) as any;

  await AppImManager.prototype.setPeer.call(manager, {peerId: firstPeerId});

  firstChat.peerId = secondPeerId;
  manager.chats = [secondChat];
  rejectCachedRender(failure);

  await vi.waitFor(() => {
    expect(error).toHaveBeenCalledWith(expect.any(String), firstPeerId, failure);
  });
});

test('starts unread and dialog lookups alongside peer metadata setup', async() => {
  const pendingHistory = new Promise<void>(() => {});
  const {harness, chat} = makeSetPeerHarness(pendingHistory);
  let finishPeerMetadata!: () => void;
  chat.onChangePeer = vi.fn(() => new Promise<void>((resolve) => {
    finishPeerMetadata = resolve;
  }));
  chat.type = 'chat';
  chat.getHistoryStorage().maxId = 100;
  const getReadMaxIdIfUnread = vi.fn(async() => 0);
  const getDialogOrTopic = vi.fn(async() => ({unread_count: 0}));
  chat.getDialogOrTopic = getDialogOrTopic;
  chat.getMessage = vi.fn(() => ({}));
  harness.managers.appMessagesManager = {
    getReadMaxIdIfUnread,
    getEphemeralHistory: vi.fn(async() => [])
  };

  const setPeer = harness.setPeer({peerId, samePeer: false, sameSearch: false});
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(getReadMaxIdIfUnread).toHaveBeenCalledTimes(1);
  expect(getDialogOrTopic).toHaveBeenCalledTimes(1);

  finishPeerMetadata();
  await setPeer;
});

test('defers peer UI callbacks until the caller commits the new peer', async() => {
  const callbacks: string[] = [];
  const chat = Object.assign(Object.create(Chat.prototype), {
    peerId,
    peerChanged: false,
    cleanup: vi.fn(),
    topbar: {finishPeerChange: vi.fn(async() => () => callbacks.push('topbar'))},
    bubbles: {finishPeerChange: vi.fn(async() => () => callbacks.push('bubbles'))},
    input: {finishPeerChange: vi.fn(async() => () => callbacks.push('input'))},
    handleBackgrounds: vi.fn(async() => undefined),
    sharedMediaTab: undefined,
    log: {warn: vi.fn(), setPrefix: vi.fn()},
    type: 'chat',
    isMainChat: false
  }) as any;

  const applyPeerChange = await Chat.prototype.finishPeerChange.call(chat, {
    peerId,
    middleware: () => true,
    deferUiCallbacks: true
  });

  expect(callbacks).toEqual([]);
  if(!applyPeerChange) throw new Error('deferred peer change was not returned');
  expect(applyPeerChange.apply).toEqual(expect.any(Function));
  await applyPeerChange.apply();
  expect(callbacks).toEqual(['topbar', 'bubbles', 'input']);
});

test('reveals the chat container after a successful peer preparation', async() => {
  const {chat} = makePeerChangeChat();
  chat.container.hidden = true;

  const prepared = await Chat.prototype.finishPeerChange.call(chat, {
    peerId,
    middleware: () => true,
    deferUiCallbacks: true
  }) as {ready: Promise<unknown>, apply: () => Promise<void>};
  await prepared.ready;
  await prepared.apply();

  expect(chat.container.hidden).toBe(false);
});

test('applies ready peer UI callbacks while slower chat parts are still preparing', async() => {
  const callbacks: string[] = [];
  let resolveBubbles!: (callback: () => void) => void;
  const pendingBubbles = new Promise<() => void>((resolve) => {
    resolveBubbles = resolve;
  });
  const chat = Object.assign(Object.create(Chat.prototype), {
    peerId,
    peerChanged: false,
    cleanup: vi.fn(),
    topbar: {finishPeerChange: vi.fn(async() => () => callbacks.push('topbar'))},
    bubbles: {finishPeerChange: vi.fn(() => pendingBubbles)},
    input: {finishPeerChange: vi.fn(async() => () => callbacks.push('input'))},
    handleBackgrounds: vi.fn(async() => undefined),
    sharedMediaTab: undefined,
    log: {warn: vi.fn(), setPrefix: vi.fn()},
    type: 'chat',
    isMainChat: false
  }) as any;

  const preparePeerChange = Chat.prototype.finishPeerChange.call(chat, {
    peerId,
    middleware: () => true,
    deferUiCallbacks: true
  });
  const preparedPeerChange = await Promise.race([
    preparePeerChange,
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 0))
  ]);

  if(!preparedPeerChange) throw new Error('deferred peer change was not returned');
  expect(preparedPeerChange.apply).toEqual(expect.any(Function));
  const applyPromise = preparedPeerChange.apply();
  await vi.waitFor(() => expect(callbacks).toEqual(['topbar']));
  expect(callbacks).toEqual(['topbar']);

  resolveBubbles(() => callbacks.push('bubbles'));
  await applyPromise;

  expect(callbacks).toEqual(['topbar', 'bubbles', 'input']);
});

test('logs a failed peer part and still applies the remaining callbacks', async() => {
  const failure = new Error('bubbles preparation failed');
  const callbackFailure = new Error('topbar apply failed');
  const callbacks: string[] = [];
  const dispatchEvent = vi.fn();
  const error = vi.fn();
  const chat = Object.assign(Object.create(Chat.prototype), {
    peerId,
    peerChanged: false,
    cleanup: vi.fn(),
    topbar: {finishPeerChange: vi.fn(async() => () => {
      callbacks.push('topbar');
      throw callbackFailure;
    })},
    bubbles: {finishPeerChange: vi.fn(() => Promise.reject(failure))},
    input: {failPeerChange: vi.fn(), finishPeerChange: vi.fn(async() => () => callbacks.push('input'))},
    handleBackgrounds: vi.fn(async() => () => callbacks.push('backgrounds')),
    sharedMediaTab: undefined,
    log: {warn: vi.fn(), error, setPrefix: vi.fn()},
    type: 'chat',
    isMainChat: true,
    container: {dataset: {}, classList: {toggle: vi.fn()}},
    appImManager: {dispatchEvent}
  }) as any;

  const preparedPeerChange = await Chat.prototype.finishPeerChange.call(chat, {
    peerId,
    middleware: () => true,
    deferUiCallbacks: true
  });
  if(!preparedPeerChange) throw new Error('deferred peer change was not returned');

  await expect(preparedPeerChange.ready).resolves.toEqual({error: failure, name: 'bubbles'});
  await expect(preparedPeerChange.apply()).resolves.toBeUndefined();

  expect(error).toHaveBeenCalledWith('peer change part failed:', peerId, 'bubbles', failure);
  expect(error).toHaveBeenCalledWith('peer change apply part failed:', peerId, 'topbar', callbackFailure);
  expect(callbacks).toEqual(['topbar', 'input', 'backgrounds']);
  expect(dispatchEvent).toHaveBeenCalledWith('peer_changed', chat);
});

test('prepares peer completion while the initial history request is pending', async() => {
  const pendingHistory = new Promise<void>(() => {});
  let resolveHistoryResult!: (result: {cached: boolean, promise: Promise<void>, waitPromise: Promise<void>}) => void;
  const historyResult = new Promise<{cached: boolean, promise: Promise<void>, waitPromise: Promise<void>}>((resolve) => {
    resolveHistoryResult = resolve;
  });
  const {harness, finishPeerChange, getHistory1} = makeSetPeerHarness(pendingHistory);
  getHistory1.mockReturnValue(historyResult);

  const setPeerPromise = harness.setPeer({peerId, samePeer: false, sameSearch: false});
  await new Promise((resolve) => setTimeout(resolve, 0));
  const preparedBeforeHistory = finishPeerChange.mock.calls.length === 1;

  resolveHistoryResult({cached: true, promise: pendingHistory, waitPromise: Promise.resolve()});
  await setPeerPromise;

  expect(preparedBeforeHistory).toBe(true);
});

test('applies peer UI callbacks only after replacing the old bubbles', async() => {
  let resolveHistory!: () => void;
  const pendingHistory = new Promise<void>((resolve) => {
    resolveHistory = resolve;
  });
  const {harness, chat, events} = makeMountableSetPeerHarness(pendingHistory);
  let resolveUiApplied!: () => void;
  const uiApplied = new Promise<void>((resolve) => {
    resolveUiApplied = resolve;
  });
  let resolvePreparation!: () => void;
  const pendingPreparation = new Promise<void>((resolve) => {
    resolvePreparation = resolve;
  });
  chat.finishPeerChange = vi.fn((options: {deferUiCallbacks?: boolean}) => {
    if(options.deferUiCallbacks) {
      return Promise.resolve({
        ready: Promise.resolve(undefined),
        apply: async() => {
          await pendingPreparation;
          events.push('apply');
          resolveUiApplied();
        }
      });
    }

    events.push('apply');
    return Promise.resolve();
  });
  const result = await harness.setPeer({peerId, samePeer: false, sameSearch: false});
  await vi.waitFor(() => expect(events).toEqual(['replace']));
  expect(events).toEqual(['replace']);
  resolvePreparation();
  await uiApplied;
  expect(events).toEqual(['replace', 'apply']);
  resolveHistory();
  await result.promise;

  expect(events).toEqual(['replace', 'apply']);
});

test('fails the peer transition when input setup rejects after history resolves', async() => {
  let resolveHistory!: () => void;
  const history = new Promise<void>((resolve) => {
    resolveHistory = resolve;
  });
  let resolveHistorySettled!: () => void;
  const historySettled = new Promise<void>((resolve) => {
    resolveHistorySettled = resolve;
  });
  history.then(() => resolveHistorySettled());
  let rejectInputSetup!: (error: Error) => void;
  const inputSetup = new Promise<() => void>((_resolve, reject) => {
    rejectInputSetup = reject;
  });
  const failure = new Error('input peer setup failed');
  const {harness, chat, getHistory1} = makeMountableSetPeerHarness();
  const events: string[] = [];
  const dispatchEvent = vi.fn();
  const chatInput = document.createElement('div');
  const messageInput = document.createElement('div');
  const input = Object.assign(Object.create(ChatInput.prototype), {
    peerChanging: false,
    chatInput,
    messageInput
  }) as any;
  const sharedMediaTab = {
    fillProfileElements: vi.fn(async() => () => events.push('sharedMedia')),
    loadSidebarMedia: vi.fn()
  };
  input.finishPeerChange = vi.fn(() => {
    input.peerChanging = true;
    return inputSetup;
  });
  Object.setPrototypeOf(chat, Chat.prototype);
  Object.assign(chat, {
    peerChanged: false,
    peerChangeFailed: false,
    cleanup: vi.fn(),
    topbar: {finishPeerChange: vi.fn(async() => () => events.push('topbar'))},
    bubbles: {finishPeerChange: vi.fn(async() => () => events.push('bubbles')), lazyLoadQueue: {queueId: 0}},
    input,
    sharedMediaTab,
    sharedMediaTabs: [sharedMediaTab],
    handleBackgrounds: vi.fn(async() => () => events.push('backgrounds')),
    log: Object.assign(vi.fn(), {warn: vi.fn(), error: vi.fn(), setPrefix: vi.fn()}),
    isMainChat: true,
    container: {dataset: {}, classList: {toggle: vi.fn()}},
    appImManager: {getChatSavedPosition: vi.fn(() => undefined), dispatchEvent}
  });
  chat.finishPeerChange = (options: any) => Chat.prototype.finishPeerChange.call(chat, options);
  getHistory1.mockReturnValueOnce(Promise.resolve({
    cached: true,
    promise: history,
    waitPromise: Promise.resolve()
  }));
  const animationIntersector = (await import('@components/animationIntersector')).default;

  try {
    const result = await harness.setPeer({peerId, samePeer: false, sameSearch: false});
    expect(harness.preloader.attach).toHaveBeenCalled();

    resolveHistory();
    await historySettled;
    rejectInputSetup(failure);

    await expect(result.promise).rejects.toBe(failure);

    expect(input.peerChanging).toBe(false);
    expect(chatInput.classList.contains('is-hidden')).toBe(true);
    expect(messageInput.contentEditable).toBe('false');
    expect(chat.peerChanged).toBe(false);
    expect(chat.peerChangeFailed).toBe(true);
    expect(events).toEqual([]);
    expect(dispatchEvent).not.toHaveBeenCalledWith('peer_changed', chat);
    expect(chat.container.hidden).toBe(true);
    expect(harness.preloader.detach).toHaveBeenCalled();
    await expectPeerChangeFailedToast();
    expect(moduleMocks.toastNew).toHaveBeenCalledTimes(1);
  } finally {
    animationIntersector.unlockGroup('chat');
  }
});

test('fails the peer transition when topbar setup rejects after history resolves', async() => {
  let resolveHistory!: () => void;
  const history = new Promise<void>((resolve) => {
    resolveHistory = resolve;
  });
  let resolveHistorySettled!: () => void;
  const historySettled = new Promise<void>((resolve) => {
    resolveHistorySettled = resolve;
  });
  history.then(() => resolveHistorySettled());
  let rejectTopbarSetup!: (error: Error) => void;
  const topbarSetup = new Promise<() => void>((_resolve, reject) => {
    rejectTopbarSetup = reject;
  });
  const stalledBackgroundSetup = new Promise<() => void>(() => {});
  const failure = new Error('topbar peer setup failed');
  const {harness, chat, getHistory1} = makeMountableSetPeerHarness();
  const events: string[] = [];
  const dispatchEvent = vi.fn();
  const chatInput = document.createElement('div');
  const messageInput = document.createElement('div');
  const input = Object.assign(Object.create(ChatInput.prototype), {
    peerChanging: false,
    chatInput,
    messageInput
  }) as any;
  input.finishPeerChange = vi.fn(() => {
    input.peerChanging = true;
    return Promise.resolve(() => {
      events.push('input');
      input.peerChanging = false;
      chatInput.classList.remove('is-hidden');
      messageInput.contentEditable = 'true';
    });
  });
  const sharedMediaTab = {
    fillProfileElements: vi.fn(async() => () => events.push('sharedMedia')),
    loadSidebarMedia: vi.fn()
  };
  Object.setPrototypeOf(chat, Chat.prototype);
  Object.assign(chat, {
    peerChanged: false,
    peerChangeFailed: false,
    cleanup: vi.fn(),
    topbar: {finishPeerChange: vi.fn(() => topbarSetup)},
    bubbles: {finishPeerChange: vi.fn(async() => () => events.push('bubbles')), lazyLoadQueue: {queueId: 0}},
    input,
    sharedMediaTab,
    sharedMediaTabs: [sharedMediaTab],
    handleBackgrounds: vi.fn(() => stalledBackgroundSetup),
    log: Object.assign(vi.fn(), {warn: vi.fn(), error: vi.fn(), setPrefix: vi.fn()}),
    isMainChat: true,
    container: {dataset: {}, classList: {toggle: vi.fn()}},
    appImManager: {getChatSavedPosition: vi.fn(() => undefined), dispatchEvent}
  });
  chat.finishPeerChange = (options: any) => Chat.prototype.finishPeerChange.call(chat, options);
  getHistory1.mockReturnValueOnce(Promise.resolve({
    cached: true,
    promise: history,
    waitPromise: Promise.resolve()
  }));
  const animationIntersector = (await import('@components/animationIntersector')).default;

  try {
    const result = await harness.setPeer({peerId, samePeer: false, sameSearch: false});
    expect(harness.preloader.attach).toHaveBeenCalled();

    resolveHistory();
    await historySettled;
    rejectTopbarSetup(failure);

    const timedOut = Symbol('peer transition did not fail promptly');
    let timeout: ReturnType<typeof setTimeout>;
    const transitionResult = await Promise.race([
      result.promise.then((): undefined => undefined, (error: unknown): unknown => error),
      new Promise<typeof timedOut>((resolve) => {
        timeout = setTimeout(() => resolve(timedOut), 100);
      })
    ]);
    clearTimeout(timeout!);
    expect(transitionResult).toBe(failure);

    expect(input.peerChanging).toBe(false);
    expect(chatInput.classList.contains('is-hidden')).toBe(true);
    expect(messageInput.contentEditable).toBe('false');
    expect(chat.peerChanged).toBe(false);
    expect(chat.peerChangeFailed).toBe(true);
    expect(events).toEqual([]);
    expect(dispatchEvent).not.toHaveBeenCalledWith('peer_changed', chat);
    expect(chat.container.hidden).toBe(true);
    expect(harness.preloader.detach).toHaveBeenCalled();
    await expectPeerChangeFailedToast();
    expect(moduleMocks.toastNew).toHaveBeenCalledTimes(1);
  } finally {
    animationIntersector.unlockGroup('chat');
  }
});

test('fails closed when a non-input peer preparation rejects before history', async() => {
  const failure = new Error('topbar peer setup failed');
  const {harness, chat, getHistory1} = makeMountableSetPeerHarness();
  const events: string[] = [];
  const dispatchEvent = vi.fn();
  const chatInput = document.createElement('div');
  const messageInput = document.createElement('div');
  const input = Object.assign(Object.create(ChatInput.prototype), {
    peerChanging: false,
    chatInput,
    messageInput
  }) as any;
  input.finishPeerChange = vi.fn(() => {
    input.peerChanging = true;
    return Promise.resolve(() => events.push('input'));
  });
  Object.setPrototypeOf(chat, Chat.prototype);
  Object.assign(chat, {
    peerChanged: false,
    peerChangeFailed: false,
    cleanup: vi.fn(),
    topbar: {finishPeerChange: vi.fn(() => Promise.reject(failure))},
    bubbles: {finishPeerChange: vi.fn(async() => () => events.push('bubbles')), lazyLoadQueue: {queueId: 0}},
    input,
    sharedMediaTab: undefined,
    sharedMediaTabs: [],
    handleBackgrounds: vi.fn(async() => () => events.push('backgrounds')),
    log: Object.assign(vi.fn(), {warn: vi.fn(), error: vi.fn(), setPrefix: vi.fn()}),
    isMainChat: true,
    container: {dataset: {}, classList: {toggle: vi.fn()}},
    appImManager: {getChatSavedPosition: vi.fn(() => undefined), dispatchEvent}
  });
  chat.finishPeerChange = (options: any) => Chat.prototype.finishPeerChange.call(chat, options);
  getHistory1.mockReturnValueOnce(new Promise(() => {}));

  await expect(harness.setPeer({peerId, samePeer: false, sameSearch: false})).rejects.toBe(failure);

  expect(input.peerChanging).toBe(false);
  expect(chatInput.classList.contains('is-hidden')).toBe(true);
  expect(messageInput.contentEditable).toBe('false');
  expect(chat.peerChangeFailed).toBe(true);
  expect(events).toEqual([]);
  expect(dispatchEvent).not.toHaveBeenCalledWith('peer_changed', chat);
  expect(chat.log.error).toHaveBeenCalledWith('peer change part failed:', peerId, 'topbar', failure);
  await expectPeerChangeFailedToast();
});

test('finishes the peer UI and reports input callback failures', async() => {
  const failure = new Error('input callback failed');
  const {chat, input, chatInput, messageInput, events, dispatchEvent} = makePeerChangeChat();
  input.peerChanging = true;
  input.finishPeerChange = vi.fn(async() => () => {
    throw failure;
  });

  const prepared = await Chat.prototype.finishPeerChange.call(chat, {
    peerId,
    middleware: () => true,
    deferUiCallbacks: true
  }) as {ready: Promise<{error: unknown, name: string} | undefined>, apply: () => Promise<void>};
  await prepared.ready;

  await expect(prepared.apply()).rejects.toBe(failure);

  expect(events).toEqual(['topbar', 'bubbles', 'sharedMedia', 'backgrounds']);
  expect(dispatchEvent).toHaveBeenCalledWith('peer_changed', chat);
  expect(input.peerChanging).toBe(false);
  expect(chatInput.classList.contains('is-hidden')).toBe(true);
  expect(messageInput.contentEditable).toBe('false');
  expect(chat.peerChangeFailed).toBe(true);
  expect(chat.log.error).toHaveBeenCalledWith('peer change apply part failed:', peerId, 'input', failure);
  await expectPeerChangeFailedToast();
  expect(moduleMocks.toastNew).toHaveBeenCalledTimes(1);
});

test('logs the peer id when shared media loading fails during deferred apply', async() => {
  const failure = new Error('shared media loading failed');
  const {chat, sharedMediaTab, events, dispatchEvent} = makePeerChangeChat();
  sharedMediaTab.loadSidebarMedia = vi.fn(() => {
    throw failure;
  });

  const prepared = await Chat.prototype.finishPeerChange.call(chat, {
    peerId,
    middleware: () => true,
    deferUiCallbacks: true
  }) as {ready: Promise<{error: unknown, name: string} | undefined>, apply: () => Promise<void>};
  await prepared.ready;
  await prepared.apply();

  expect(events).toEqual(['topbar', 'bubbles', 'input', 'sharedMedia', 'backgrounds']);
  expect(chat.log.error).toHaveBeenCalledWith('peer change apply part failed:', peerId, 'sharedMedia', failure);
  expect(dispatchEvent).toHaveBeenCalledWith('peer_changed', chat);
});

test('logs the peer id when shared media loading rejects during deferred apply', async() => {
  const failure = new Error('shared media load rejected');
  const {chat, sharedMediaTab, events} = makePeerChangeChat();
  sharedMediaTab.loadSidebarMedia = vi.fn(() => Promise.reject(failure));

  const prepared = await Chat.prototype.finishPeerChange.call(chat, {
    peerId,
    middleware: () => true,
    deferUiCallbacks: true
  }) as {ready: Promise<{error: unknown, name: string} | undefined>, apply: () => Promise<void>};
  await prepared.ready;
  await prepared.apply();

  await vi.waitFor(() => {
    expect(chat.log.error).toHaveBeenCalledWith('peer change apply part failed:', peerId, 'sharedMedia', failure);
  });
  expect(events).toEqual(['topbar', 'bubbles', 'input', 'sharedMedia', 'backgrounds']);
});

test('logs the peer id when shared media loading rejects during direct apply', async() => {
  const failure = new Error('shared media load rejected');
  const {chat, sharedMediaTab, events} = makePeerChangeChat();
  sharedMediaTab.loadSidebarMedia = vi.fn(() => Promise.reject(failure));

  await Chat.prototype.finishPeerChange.call(chat, {
    peerId,
    middleware: () => true
  });

  await vi.waitFor(() => {
    expect(chat.log.error).toHaveBeenCalledWith('peer change apply part failed:', peerId, 'sharedMedia', failure);
  });
  expect(events).toEqual(['topbar', 'bubbles', 'input', 'sharedMedia', 'backgrounds']);
});

test('defers uninitialized shared media work while the right sidebar is hidden', async() => {
  moduleMocks.sidebarRight.sidebarEl.inert = true;
  const {chat, sharedMediaTab} = makePeerChangeChat();

  const prepared = await Chat.prototype.finishPeerChange.call(chat, {
    peerId,
    middleware: () => true,
    deferUiCallbacks: true
  }) as {ready: Promise<unknown>, apply: () => Promise<void>};
  await prepared.ready;
  await prepared.apply();

  expect(sharedMediaTab.fillProfileElements).not.toHaveBeenCalled();
  expect(sharedMediaTab.loadSidebarMedia).not.toHaveBeenCalled();
});

test('does not fail the active peer when stale input preparation rejects', async() => {
  let rejectInputSetup!: (error: Error) => void;
  const inputSetup = new Promise<() => void>((_resolve, reject) => {
    rejectInputSetup = reject;
  });
  const failure = new Error('stale input peer setup failed');
  const {chat, input, chatInput, messageInput} = makePeerChangeChat();
  let isCurrent = true;
  const failPeerChange = vi.spyOn(input, 'failPeerChange');
  input.finishPeerChange = vi.fn(() => {
    input.peerChanging = true;
    return inputSetup;
  });
  chatInput.classList.remove('is-hidden');
  messageInput.contentEditable = 'true';

  const prepared = await Chat.prototype.finishPeerChange.call(chat, {
    peerId,
    middleware: () => isCurrent,
    deferUiCallbacks: true
  }) as {ready: Promise<{error: unknown, name: string} | undefined>, apply: () => Promise<void>};

  isCurrent = false;
  const supersedingPeerId = (peerId + 1) as PeerId;
  chat.peerId = supersedingPeerId;
  input.peerChanging = true;
  rejectInputSetup(failure);
  await expect(prepared.ready).resolves.toEqual({error: failure, name: 'input'});
  await prepared.apply();

  expect(failPeerChange).not.toHaveBeenCalled();
  expect(input.peerChanging).toBe(true);
  expect(chatInput.classList.contains('is-hidden')).toBe(false);
  expect(messageInput.contentEditable).toBe('true');
  expect(chat.peerChangeFailed).toBe(false);
  expect(moduleMocks.toastNew).not.toHaveBeenCalled();
  expect(chat.log.warn).toHaveBeenCalledWith('stale peer change part failed:', peerId, supersedingPeerId, 'input', failure, {stale: true});
});

test('warns when stale topbar preparation rejects without failing or publishing that peer', async() => {
  let rejectTopbarSetup!: (error: Error) => void;
  const topbarSetup = new Promise<() => void>((_resolve, reject) => {
    rejectTopbarSetup = reject;
  });
  const failure = new Error('stale topbar setup failed');
  const {chat, input, dispatchEvent} = makePeerChangeChat();
  let isCurrent = true;
  chat.topbar.finishPeerChange = vi.fn(() => topbarSetup);
  const failPeerChange = vi.spyOn(input, 'failPeerChange');

  const prepared = await Chat.prototype.finishPeerChange.call(chat, {
    peerId,
    middleware: () => isCurrent,
    deferUiCallbacks: true
  }) as {ready: Promise<{error: unknown, name: string} | undefined>, apply: () => Promise<void>};

  isCurrent = false;
  const supersedingPeerId = (peerId + 1) as PeerId;
  chat.peerId = supersedingPeerId;
  rejectTopbarSetup(failure);
  await expect(prepared.ready).resolves.toEqual({error: failure, name: 'topbar'});
  await prepared.apply();

  expect(chat.log.warn).toHaveBeenCalledWith('stale peer change part failed:', peerId, supersedingPeerId, 'topbar', failure, {stale: true});
  expect(failPeerChange).not.toHaveBeenCalled();
  expect(dispatchEvent).not.toHaveBeenCalledWith('peer_changed', chat);
});

test('does not apply peer UI callbacks when the generation goes stale during apply', async() => {
  let resolveInputSetup!: (callback: () => void) => void;
  const inputSetup = new Promise<() => void>((resolve) => {
    resolveInputSetup = resolve;
  });
  const {chat, input, sharedMediaTab, events, dispatchEvent} = makePeerChangeChat();
  let isCurrent = true;
  input.finishPeerChange = vi.fn(() => inputSetup);

  const prepared = await Chat.prototype.finishPeerChange.call(chat, {
    peerId,
    middleware: () => isCurrent,
    deferUiCallbacks: true
  }) as {ready: Promise<{error: unknown, name: string} | undefined>, apply: () => Promise<void>};
  const applyPromise = prepared.apply();
  await vi.waitFor(() => expect(events).toEqual(['topbar', 'bubbles']));

  isCurrent = false;
  resolveInputSetup(() => events.push('input'));
  await Promise.all([prepared.ready, applyPromise]);

  expect(events).toEqual(['topbar', 'bubbles']);
  expect(sharedMediaTab.loadSidebarMedia).not.toHaveBeenCalled();
  expect(dispatchEvent).not.toHaveBeenCalledWith('peer_changed', chat);
});

test('fails closed and reports when a synchronous peer part rejects', async() => {
  const failure = new Error('topbar setup failed');
  const {chat, input, chatInput, messageInput, events} = makePeerChangeChat();
  input.peerChanging = true;
  chat.topbar.finishPeerChange = vi.fn(() => Promise.reject(failure));

  await expect(Chat.prototype.finishPeerChange.call(chat, {
    peerId,
    middleware: () => true
  })).rejects.toBe(failure);

  expect(events).toEqual([]);
  expect(input.peerChanging).toBe(false);
  expect(chatInput.classList.contains('is-hidden')).toBe(true);
  expect(messageInput.contentEditable).toBe('false');
  expect(chat.peerChangeFailed).toBe(true);
  await expectPeerChangeFailedToast();
  expect(moduleMocks.toastNew).toHaveBeenCalledTimes(1);
  expect(lang['Teagram.Chat.PeerChangeFailed']).toBe('%@ couldn\'t be opened. Reopen it to try again.');
});

test('uses an unnamed peer failure toast when the chat title cannot be loaded', async() => {
  const titleFailure = new Error('peer title lookup failed');
  const setupFailure = new Error('peer setup failed');
  const {chat} = makePeerChangeChat();
  moduleMocks.getPeerTitle.mockRejectedValueOnce(titleFailure);
  chat.topbar.finishPeerChange = vi.fn(() => Promise.reject(setupFailure));

  await expect(Chat.prototype.finishPeerChange.call(chat, {
    peerId,
    middleware: () => true
  })).rejects.toBe(setupFailure);

  await vi.waitFor(() => expect(moduleMocks.toastNew).toHaveBeenCalledWith({
    langPackKey: 'Teagram.Chat.PeerChangeFailedUnnamed'
  }));
  expect(moduleMocks.getPeerTitle).toHaveBeenCalledWith({peerId, plainText: true});
  expect(chat.log.error).toHaveBeenCalledWith(expect.any(String), peerId, titleFailure);
  expect(moduleMocks.toastNew).toHaveBeenCalledTimes(1);
  expect(moduleMocks.toastNew.mock.calls[0][0]).not.toHaveProperty('langPackArguments');
});

test('retries the same peer after a failed input setup and restores the composer', async() => {
  const {harness, chat} = makeMountableSetPeerHarness();
  const chatInput = document.createElement('div');
  chatInput.classList.add('is-hidden');
  const messageInput = document.createElement('div');
  messageInput.textContent = 'draft';
  messageInput.contentEditable = 'false';
  const input = Object.assign(Object.create(ChatInput.prototype), {
    peerChanging: true,
    chatInput,
    messageInput,
    updateMessageInputPlaceholder: vi.fn(),
    updateSendBtn: vi.fn(),
    setDraft: vi.fn()
  }) as any;
  input.failPeerChange();
  Object.setPrototypeOf(chat, Chat.prototype);
  Object.assign(chat, {
    inited: true,
    peerChangeFailed: true,
    peerIdSignal: [vi.fn(), vi.fn()],
    middlewareHelper: {clean: vi.fn(), get: () => ({onClean: vi.fn()})},
    appSettings: {},
    appImManager: {isSamePeer: vi.fn(() => true), dispatchEvent: vi.fn(), getChatSavedPosition: vi.fn(() => undefined)},
    changeHistoryStorageKey: vi.fn(),
    finishPeerChange: vi.fn(async() => ({
      ready: Promise.resolve(undefined),
      apply: async() => input.updateMessageInput(true, true, undefined)
    }))
  });
  chat.peerIdSignal[1] = (nextPeerId: PeerId) => chat.peerId = nextPeerId;
  chat.bubbles = harness;
  harness.chat = chat;

  await Chat.prototype.setPeer.call(chat, {peerId});
  await chat.setPeerPromise;

  expect(harness.getHistory1).toHaveBeenCalledTimes(1);
  expect(chat.finishPeerChange).toHaveBeenCalledTimes(1);
  expect(harness.preloader.detach).toHaveBeenCalledTimes(1);
  expect(input.peerChanging).toBe(false);
  expect(chatInput.classList.contains('is-hidden')).toBe(false);
  expect(messageInput.contentEditable).toBe('true');
});

test('rejects prepared UI readiness when mounting the new chat fails', async() => {
  const failure = new Error('chat mount failed');
  const {harness, chat, setPeerLogger} = makeSetPeerHarness(Promise.resolve());
  const animationGroup = 'chat' as const;
  chat.animationGroup = animationGroup;
  harness.scrollable.replaceChildren = vi.fn(() => {
    throw failure;
  });
  const animationIntersector = (await import('@components/animationIntersector')).default;
  const unlockGroup = vi.spyOn(animationIntersector, 'unlockGroup');

  try {
    const result = await harness.setPeer({peerId, samePeer: false, sameSearch: false});
    await expect(result.promise).rejects.toBe(failure);

    expect(harness.preloader.detach).toHaveBeenCalled();
    expect(unlockGroup).toHaveBeenCalledWith(animationGroup);
    expect(harness.lazyLoadQueue.unlock).toHaveBeenCalled();
    expect(setPeerLogger.error).toHaveBeenCalledWith(expect.any(String), peerId, failure);
  } finally {
    unlockGroup.mockRestore();
    animationIntersector.unlockGroup(animationGroup);
  }
});

test('releases the lazy queue when locking the animation group throws', async() => {
  const failure = new Error('animation group lock failed');
  const {harness, chat, setPeerLogger} = makeMountableSetPeerHarness();
  const animationIntersector = (await import('@components/animationIntersector')).default;
  const lockGroup = vi.spyOn(animationIntersector, 'lockGroup').mockImplementation(() => {
    throw failure;
  });

  try {
    await expect(harness.setPeer({peerId, samePeer: false, sameSearch: false})).rejects.toBe(failure);

    expect(setPeerLogger.error).toHaveBeenCalledWith('setPeer failed before mount', peerId, failure);
    expect(harness.preloader.detach).toHaveBeenCalledTimes(1);
    expect(harness.lazyLoadQueue.unlock).toHaveBeenCalledTimes(1);
  } finally {
    lockGroup.mockRestore();
    animationIntersector.unlockGroup(chat.animationGroup);
  }
});

test('propagates prepared peer rejection before the initial history request resolves', async() => {
  let resolveHistory!: () => void;
  const pendingHistory = new Promise<void>((resolve) => {
    resolveHistory = resolve;
  });
  let resolvePreparationError!: (result: {error: unknown}) => void;
  const ready = new Promise<{error: unknown} | undefined>((resolve) => {
    resolvePreparationError = resolve;
  });
  const preparation = Promise.resolve({ready, apply: vi.fn()});
  let resolveHistoryResult!: (result: {cached: boolean, promise: Promise<void>, waitPromise: Promise<void>}) => void;
  const historyResult = new Promise<{cached: boolean, promise: Promise<void>, waitPromise: Promise<void>}>((resolve) => {
    resolveHistoryResult = resolve;
  });
  const failure = new Error('peer setup failed');
  const {harness, finishPeerChange, getHistory1, setPeerLogger} = makeSetPeerHarness(pendingHistory, preparation);
  getHistory1.mockReturnValue(historyResult);

  const setPeerResult: Promise<{error: unknown}> = harness.setPeer({peerId, samePeer: false, sameSearch: false}).then(
    (_result: unknown) => ({error: undefined as unknown}),
    (error: unknown) => ({error})
  );

  try {
    await new Promise((resolve) => setTimeout(resolve, 0));
    const preparedBeforeHistory = finishPeerChange.mock.calls.length === 1;
    if(preparedBeforeHistory) resolvePreparationError({error: failure});

    const propagatedBeforeHistory = preparedBeforeHistory && await Promise.race([
      setPeerResult.then(({error}) => error === failure),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 0))
    ]);

    expect(preparedBeforeHistory).toBe(true);
    expect(propagatedBeforeHistory).toBe(true);
    expect(harness.lazyLoadQueue.unlock).toHaveBeenCalledTimes(1);
    expect(setPeerLogger.error).toHaveBeenCalledWith(expect.any(String), peerId, failure);
  } finally {
    resolveHistoryResult({cached: true, promise: pendingHistory, waitPromise: Promise.resolve()});
    resolveHistory();
  }
});

test('keeps the newer peer queue locked when stale history resolves', async() => {
  let resolveFirstHistory!: (result: {cached: boolean, promise: Promise<void>, waitPromise: Promise<void>}) => void;
  const firstHistoryResult = new Promise<{cached: boolean, promise: Promise<void>, waitPromise: Promise<void>}>((resolve) => {
    resolveFirstHistory = resolve;
  });
  let rejectSecondHistory!: (error: Error) => void;
  const secondHistoryResult = new Promise<{cached: boolean, promise: Promise<void>, waitPromise: Promise<void>}>((_resolve, reject) => {
    rejectSecondHistory = reject;
  });
  const {harness, getHistory1, setPeerLogger} = makeSetPeerHarness(Promise.resolve());
  let queueLocked = false;
  harness.lazyLoadQueue.lock = vi.fn(() => {
    queueLocked = true;
  });
  harness.lazyLoadQueue.unlock = vi.fn(() => {
    queueLocked = false;
  });
  getHistory1.mockReturnValueOnce(firstHistoryResult).mockReturnValueOnce(secondHistoryResult);

  const firstSetPeer = harness.setPeer({peerId, samePeer: false, sameSearch: false});
  await vi.waitFor(() => expect(getHistory1).toHaveBeenCalledTimes(1));
  const secondSetPeer = harness.setPeer({peerId, samePeer: false, sameSearch: false});
  await vi.waitFor(() => expect(getHistory1).toHaveBeenCalledTimes(2));

  resolveFirstHistory({cached: true, promise: Promise.resolve(), waitPromise: Promise.resolve()});
  await expect(firstSetPeer).rejects.toBe(PEER_CHANGED_ERROR);

  expect(queueLocked).toBe(true);
  expect(harness.lazyLoadQueue.unlock).not.toHaveBeenCalled();
  expect(setPeerLogger.error).not.toHaveBeenCalledWith(expect.any(String), peerId, PEER_CHANGED_ERROR);

  const secondFailure = new Error('new peer history failed');
  rejectSecondHistory(secondFailure);
  await expect(secondSetPeer).rejects.toBe(secondFailure);

  expect(queueLocked).toBe(false);
  expect(harness.lazyLoadQueue.unlock).toHaveBeenCalledTimes(1);
  expect(setPeerLogger.error).toHaveBeenCalledWith(expect.any(String), peerId, secondFailure);
});

test('retries peer UI setup after history fails for a newly selected peer', async() => {
  const failure = new Error('history request failed');
  const {harness, chat, getHistory1} = makeMountableSetPeerHarness();
  const appliedCallbacks: string[] = [];
  const previousPeerId = (peerId + 1) as PeerId;
  chat.peerId = previousPeerId;
  chat.peerChanged = true;
  Object.setPrototypeOf(chat, Chat.prototype);
  const appImManager = Object.assign(Object.create(AppImManager.prototype), {
    managers: {appPeersManager: {getPeerMigratedTo: vi.fn(async() => undefined)}},
    chats: [chat],
    appChatBackground: {getReadyPromise: vi.fn(async() => undefined)},
    getChatSavedPosition: vi.fn(() => undefined),
    selectTab: vi.fn(),
    chatsSelectTab: vi.fn(),
    dispatchEvent: vi.fn()
  });
  chat.appImManager = appImManager;
  chat.setPeer = (options: any) => Chat.prototype.setPeer.call(chat, options);
  chat.peerIdSignal = [previousPeerId, (nextPeerId: PeerId) => chat.peerId = nextPeerId];
  chat.inited = true;
  chat.middlewareHelper = getMiddleware();
  chat.changeHistoryStorageKey = vi.fn();
  chat.log = {error: vi.fn()};
  chat.bubbles = harness;
  harness.skippedMids = new Set();
  harness.getMountedBubble = vi.fn(async() => undefined);
  harness.getBubbleByPoint = vi.fn(() => undefined);
  harness.findNextMountedBubbleByMsgId = vi.fn(() => undefined);
  harness.getRenderedHistory = vi.fn(() => []);
  harness.getLastBubble = vi.fn(() => undefined);
  chat.finishPeerChange = vi.fn(() => {
    chat.peerChanged = true;
    return Promise.resolve({
      ready: Promise.resolve(undefined),
      failPeerChange: vi.fn(),
      apply: async() => {
        appliedCallbacks.push('applied');
      }
    });
  });
  getHistory1.mockReturnValueOnce(Promise.reject(failure)).mockReturnValueOnce(Promise.resolve({
    cached: true,
    promise: Promise.resolve(),
    waitPromise: Promise.resolve()
  }));
  const previousScreen = mediaSizes.activeScreen;
  mediaSizes.activeScreen = ScreenSize.medium;
  document.body.classList.add(moduleMocks.leftColumnActiveClassname);
  try {
    await expect(AppImManager.prototype.setPeer.call(appImManager, {peerId, type: ChatType.Chat})).rejects.toBe(failure);
    await vi.waitFor(() => expect(chat.setPeerPromise).toBeNull());

    await AppImManager.prototype.setPeer.call(appImManager, {peerId, type: ChatType.Chat});
    await chat.setPeerPromise;

    expect(chat.finishPeerChange).toHaveBeenCalledTimes(2);
    expect(appliedCallbacks).toEqual(['applied']);
    expect(getHistory1).toHaveBeenCalledTimes(2);
    expect(appImManager.selectTab).not.toHaveBeenCalled();
  } finally {
    mediaSizes.activeScreen = previousScreen;
    document.body.classList.remove(moduleMocks.leftColumnActiveClassname);
    chat.middlewareHelper.clean();
  }
});

test('detaches the preloader from a same-peer no-op without unlocking its queue', async() => {
  let rejectFirstHistory!: (error: Error) => void;
  const firstHistory = new Promise<void>((_resolve, reject) => {
    rejectFirstHistory = reject;
  });
  const {harness, getHistory1, setPeerLogger} = makeMountableSetPeerHarness();
  let queueLocked = false;
  harness.lazyLoadQueue.lock = vi.fn(() => queueLocked = true);
  harness.lazyLoadQueue.unlock = vi.fn(() => queueLocked = false);
  getHistory1.mockReturnValueOnce(Promise.resolve({
    cached: true,
    promise: firstHistory,
    waitPromise: Promise.resolve()
  }));
  harness.getMountedBubble = vi.fn(async() => ({bubble: document.createElement('div')}));
  const animationIntersector = (await import('@components/animationIntersector')).default;
  const unlockGroup = vi.spyOn(animationIntersector, 'unlockGroup');

  try {
    const first = await harness.setPeer({peerId, samePeer: false, sameSearch: false});
    await expect(harness.setPeer({peerId, samePeer: true, sameSearch: true})).resolves.toBeNull();
    expect(harness.preloader.detach).toHaveBeenCalledTimes(1);

    rejectFirstHistory(PEER_CHANGED_ERROR);
    await expect(first.promise).rejects.toBe(PEER_CHANGED_ERROR);

    expect(setPeerLogger.error).not.toHaveBeenCalledWith(expect.any(String), peerId, PEER_CHANGED_ERROR);
    expect(harness.preloader.detach).toHaveBeenCalledTimes(1);
    expect(unlockGroup).not.toHaveBeenCalled();
    expect(harness.lazyLoadQueue.unlock).not.toHaveBeenCalled();
    expect(queueLocked).toBe(true);
  } finally {
    unlockGroup.mockRestore();
    animationIntersector.unlockGroup('chat');
  }
});

test('keeps the new peer preloader attached when superseded history is canceled', async() => {
  let rejectFirstHistory!: (error: Error) => void;
  const firstHistory = new Promise<void>((_resolve, reject) => {
    rejectFirstHistory = reject;
  });
  let resolveSecondHistory!: () => void;
  const secondHistory = new Promise<void>((resolve) => {
    resolveSecondHistory = resolve;
  });
  const {harness, chat, getHistory1} = makeMountableSetPeerHarness();
  const firstPeerId = peerId;
  const secondPeerId = (peerId + 1) as PeerId;
  chat.onChangePeer = vi.fn(async(options: {peerId: PeerId}) => {
    chat.peerId = options.peerId;
  });
  getHistory1.mockReturnValueOnce(Promise.resolve({
    cached: true,
    promise: firstHistory,
    waitPromise: Promise.resolve()
  })).mockReturnValueOnce(Promise.resolve({
    cached: true,
    promise: secondHistory,
    waitPromise: Promise.resolve()
  }));
  const animationIntersector = (await import('@components/animationIntersector')).default;

  try {
    const first = await harness.setPeer({peerId: firstPeerId, samePeer: false, sameSearch: false});
    const second = await harness.setPeer({peerId: secondPeerId, samePeer: false, sameSearch: false});

    rejectFirstHistory(PEER_CHANGED_ERROR);
    await expect(first.promise).rejects.toBe(PEER_CHANGED_ERROR);

    expect(harness.preloader.attach).toHaveBeenCalledTimes(2);
    expect(harness.preloader.detach).not.toHaveBeenCalled();

    resolveSecondHistory();
    await second.promise;

    expect(harness.preloader.detach).toHaveBeenCalledTimes(1);
  } finally {
    animationIntersector.unlockGroup('chat');
  }
});

test('logs a superseded history request failure without cleaning up the active peer', async() => {
  let rejectFirstHistory!: (error: Error) => void;
  const firstHistory = new Promise<any>((_resolve, reject) => {
    rejectFirstHistory = reject;
  });
  const {harness, chat, getHistory1, setPeerLogger} = makeMountableSetPeerHarness();
  const firstPeerId = peerId;
  const secondPeerId = (peerId + 1) as PeerId;
  getHistory1.mockReturnValueOnce(firstHistory).mockReturnValueOnce(Promise.resolve({
    cached: true,
    promise: Promise.resolve(),
    waitPromise: Promise.resolve()
  }));
  harness.middlewareHelper.get = () => {
    const generation = harness.setPeerTempId;
    return () => harness.setPeerTempId === generation;
  };

  const first = harness.setPeer({peerId: firstPeerId, samePeer: false, sameSearch: false});
  await vi.waitFor(() => expect(getHistory1).toHaveBeenCalledTimes(1));
  const second = await harness.setPeer({peerId: secondPeerId, samePeer: false, sameSearch: false});
  chat.peerId = secondPeerId;
  rejectFirstHistory(new Error('old peer history failed'));

  await expect(first).rejects.toThrow('old peer history failed');
  await second.promise;

  expect(setPeerLogger.warn).toHaveBeenCalledWith('setPeer failed before mount', firstPeerId, secondPeerId, expect.any(Error), {stale: true});
  expect(setPeerLogger.error).not.toHaveBeenCalledWith('setPeer failed before mount', firstPeerId, expect.anything());
  expect(harness.preloader.detach).toHaveBeenCalledTimes(1);
  expect(harness.lazyLoadQueue.unlock).toHaveBeenCalledTimes(1);
  expect(chat.peerId).toBe(secondPeerId);
});

test('logs a superseded history render failure without detaching the active peer preloader', async() => {
  let rejectFirstRender!: (error: Error) => void;
  let resolveSecondRender!: () => void;
  const firstRender = new Promise<void>((_resolve, reject) => {
    rejectFirstRender = reject;
  });
  const secondRender = new Promise<void>((resolve) => {
    resolveSecondRender = resolve;
  });
  const {harness, chat, getHistory1, setPeerLogger} = makeMountableSetPeerHarness();
  const firstPeerId = peerId;
  const secondPeerId = (peerId + 1) as PeerId;
  getHistory1.mockReturnValueOnce(Promise.resolve({
    cached: true,
    promise: firstRender,
    waitPromise: Promise.resolve()
  })).mockReturnValueOnce(Promise.resolve({
    cached: true,
    promise: secondRender,
    waitPromise: Promise.resolve()
  }));
  harness.middlewareHelper.get = () => {
    const generation = harness.setPeerTempId;
    return () => harness.setPeerTempId === generation;
  };

  const first = await harness.setPeer({peerId: firstPeerId, samePeer: false, sameSearch: false});
  await vi.waitFor(() => expect(harness.scrollable.replaceChildren).toHaveBeenCalledTimes(1));
  const firstFailure = expect(first.promise).rejects.toThrow('old peer render failed');
  const second = await harness.setPeer({peerId: secondPeerId, samePeer: false, sameSearch: false});
  chat.peerId = secondPeerId;
  const detachCallsBeforeFailure = harness.preloader.detach.mock.calls.length;
  const unlockCallsBeforeFailure = harness.lazyLoadQueue.unlock.mock.calls.length;
  rejectFirstRender(new Error('old peer render failed'));
  await firstFailure;
  expect(harness.preloader.detach).toHaveBeenCalledTimes(detachCallsBeforeFailure);
  expect(harness.lazyLoadQueue.unlock).toHaveBeenCalledTimes(unlockCallsBeforeFailure);

  resolveSecondRender();
  await second.promise;

  expect(setPeerLogger.warn).toHaveBeenCalledWith('setPeer promise error:', firstPeerId, secondPeerId, expect.any(Error), {stale: true});
  expect(setPeerLogger.error).not.toHaveBeenCalledWith('setPeer promise error:', firstPeerId, expect.anything());
  expect(harness.preloader.detach).toHaveBeenCalledTimes(detachCallsBeforeFailure + 1);
  expect(harness.lazyLoadQueue.unlock).toHaveBeenCalledTimes(unlockCallsBeforeFailure + 1);
});

test('cleans up when cached history setup throws synchronously', async() => {
  const failure = new Error('cached history promise getter failed');
  const {harness, getHistory1, setPeerLogger} = makeMountableSetPeerHarness();
  getHistory1.mockReturnValueOnce(Promise.resolve(Object.defineProperty({
    cached: true,
    waitPromise: Promise.resolve()
  }, 'promise', {get: () => {throw failure}})) as any);

  await expect(harness.setPeer({peerId, samePeer: false, sameSearch: false})).rejects.toBe(failure);

  expect(setPeerLogger.error).toHaveBeenCalledWith('setPeer failed before mount', peerId, failure);
  expect(harness.preloader.detach).toHaveBeenCalledTimes(1);
  expect(harness.lazyLoadQueue.unlock).toHaveBeenCalledTimes(1);
});

test('detaches the prior peer preloader when the current peer fails before mounting', async() => {
  let rejectFirstHistory!: (error: Error) => void;
  const firstHistory = new Promise<void>((_resolve, reject) => {
    rejectFirstHistory = reject;
  });
  const failure = new Error('current peer history failed');
  const {harness, chat, getHistory1, setPeerLogger} = makeMountableSetPeerHarness();
  const firstPeerId = peerId;
  const failingPeerId = (peerId + 1) as PeerId;
  chat.onChangePeer = vi.fn(async(options: {peerId: PeerId}) => {
    chat.peerId = options.peerId;
  });
  getHistory1.mockReturnValueOnce(Promise.resolve({
    cached: true,
    promise: firstHistory,
    waitPromise: Promise.resolve()
  })).mockReturnValueOnce(Promise.reject(failure));
  const animationIntersector = (await import('@components/animationIntersector')).default;

  try {
    const first = await harness.setPeer({peerId: firstPeerId, samePeer: false, sameSearch: false});
    expect(harness.preloader.attach).toHaveBeenCalledTimes(1);

    await expect(harness.setPeer({peerId: failingPeerId, samePeer: false, sameSearch: false})).rejects.toBe(failure);

    expect(harness.preloader.detach).toHaveBeenCalledTimes(1);
    expect(harness.lazyLoadQueue.unlock).toHaveBeenCalledTimes(1);
    expect(setPeerLogger.error).toHaveBeenCalledWith(expect.any(String), failingPeerId, failure);

    rejectFirstHistory(PEER_CHANGED_ERROR);
    await expect(first.promise).rejects.toBe(PEER_CHANGED_ERROR);
    expect(harness.preloader.detach).toHaveBeenCalledTimes(1);
  } finally {
    animationIntersector.unlockGroup('chat');
  }
});

test('logs and unlocks when the initial history request rejects before mount', async() => {
  const failure = new Error('history request failed');
  const {harness, chat, getHistory1, setPeerLogger} = makeSetPeerHarness(Promise.resolve());
  Object.setPrototypeOf(chat, Chat.prototype);
  Object.assign(chat, {
    peerChanged: false,
    peerChangeFailed: false,
    cleanup: vi.fn(),
    topbar: {finishPeerChange: vi.fn(async() => () => {})},
    bubbles: {finishPeerChange: vi.fn(async() => () => {}), lazyLoadQueue: {queueId: 0}},
    input: {finishPeerChange: vi.fn(async() => () => {}), failPeerChange: vi.fn()},
    handleBackgrounds: vi.fn(async() => () => {}),
    log: Object.assign(vi.fn(), {warn: vi.fn(), error: vi.fn(), setPrefix: vi.fn()}),
    container: document.createElement('div')
  });
  chat.finishPeerChange = (options: any) => Chat.prototype.finishPeerChange.call(chat, options);
  getHistory1.mockReturnValue(Promise.reject(failure));

  await expect(harness.setPeer({peerId, samePeer: false, sameSearch: false})).rejects.toBe(failure);

  expect(harness.lazyLoadQueue.unlock).toHaveBeenCalledTimes(1);
  expect(setPeerLogger.error).toHaveBeenCalledWith(expect.any(String), peerId, failure);
  expect(chat.container.hidden).toBe(true);
  expect(chat.input.failPeerChange).toHaveBeenCalledOnce();
  await expectPeerChangeFailedToast();
});

test('does not fail a newer peer when the old history failure awaits preparation', async() => {
  const failure = new Error('history request failed');
  let resolvePreparation!: (value: any) => void;
  const preparation = new Promise<any>((resolve) => { resolvePreparation = resolve; });
  const {harness, chat, getHistory1, finishPeerChange} = makeSetPeerHarness(Promise.resolve());
  chat.container = document.createElement('div');
  finishPeerChange.mockReturnValue(preparation);
  getHistory1.mockReturnValue(Promise.reject(failure));
  const rejected = harness.setPeer({peerId, samePeer: false, sameSearch: false}).catch((error: unknown) => error);
  await vi.waitFor(() => expect(chat.container.hidden).toBe(true));
  ++harness.setPeerTempId;
  chat.container.hidden = false;
  const failPeerChange = vi.fn();
  resolvePreparation({ready: Promise.resolve(), apply: vi.fn(), failPeerChange, getPendingParts: (): string[] => []});
  expect(await rejected).toBe(failure);
  expect(failPeerChange).not.toHaveBeenCalled();
  expect(chat.container.hidden).toBe(false);
});

test('releases the preloader and animation group when prepared peer setup rejects', async() => {
  let resolvePreparationError!: (result: {error: unknown}) => void;
  const ready = new Promise<{error: unknown} | undefined>((resolve) => {
    resolvePreparationError = resolve;
  });
  const failure = new Error('peer setup failed');
  const failPeerChange = vi.fn();
  const preparation = Promise.resolve({
    ready,
    failPeerChange,
    apply: async() => {
      const result = await ready;
      if(result) throw result.error;
    }
  });
  const {harness, chat} = makeSetPeerHarness(Promise.resolve(), preparation);
  const animationGroup = 'chat-123' as const;
  chat.animationGroup = animationGroup;
  const preloader = harness.preloader;
  const animationIntersector = (await import('@components/animationIntersector')).default;
  const unlockGroup = vi.spyOn(animationIntersector, 'unlockGroup');

  try {
    const result = await harness.setPeer({peerId, samePeer: false, sameSearch: false});
    resolvePreparationError({error: failure});

    await expect(result.promise).rejects.toBe(failure);

    expect(preloader.detach).toHaveBeenCalled();
    expect(unlockGroup).toHaveBeenCalledWith(animationGroup);
    expect(harness.lazyLoadQueue.unlock).toHaveBeenCalled();
    expect((animationIntersector as any).lockedGroups[animationGroup]).toBeUndefined();
    expect(failPeerChange).toHaveBeenCalledTimes(1);
  } finally {
    unlockGroup.mockRestore();
    animationIntersector.unlockGroup(animationGroup);
  }
});

test('keeps cached bubbles unmounted and fails closed when peer preparation times out', async() => {
  const ready = new Promise<undefined>(() => {});
  const {harness, chat, events, setPeerLogger} = makeMountableSetPeerHarness();
  const failPeerChange = vi.fn(() => {
    chat.peerChangeFailed = true;
  });
  chat.finishPeerChange = vi.fn(async() => ({
    ready,
    failPeerChange,
    getPendingParts: () => ['input'],
    apply: vi.fn(async() => undefined)
  }));
  const animationIntersector = (await import('@components/animationIntersector')).default;

  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
  try {
    let resolvePreloaderAttached!: () => void;
    const preloaderAttached = new Promise<void>((resolve) => {
      resolvePreloaderAttached = resolve;
    });
    harness.preloader.attach = vi.fn(() => resolvePreloaderAttached());
    const result = await harness.setPeer({peerId, samePeer: false, sameSearch: false});
    await preloaderAttached;

    expect(events).toEqual([]);
    expect(harness.scrollable.replaceChildren).not.toHaveBeenCalled();

    const failure = expect(result.promise).rejects.toThrow('peer change preparation timed out');
    await vi.advanceTimersByTimeAsync(30_000);
    await failure;

    expect(failPeerChange).toHaveBeenCalledTimes(1);
    expect(harness.preloader.detach).toHaveBeenCalled();
    expect(harness.lazyLoadQueue.unlock).toHaveBeenCalled();
    expect(chat.peerChangeFailed).toBe(true);
    expect(setPeerLogger.error).toHaveBeenCalledWith(expect.any(String), peerId, ['input'], expect.any(Error));
    expect(setPeerLogger.error).toHaveBeenCalledWith(expect.any(String), peerId, expect.any(Error));
  } finally {
    vi.useRealTimers();
    animationIntersector.unlockGroup(chat.animationGroup);
  }
});

test('logs both peer ids when preparation times out after the transition is superseded', async() => {
  const firstReady = new Promise<undefined>(() => {});
  const {harness, chat, setPeerLogger} = makeMountableSetPeerHarness();
  chat.finishPeerChange = vi.fn()
    .mockImplementationOnce(async() => ({
      ready: firstReady,
      failPeerChange: vi.fn(),
      getPendingParts: () => ['topbar'],
      apply: vi.fn(async() => undefined)
    }))
    .mockImplementationOnce(async() => ({
      ready: Promise.resolve(undefined),
      failPeerChange: vi.fn(),
      getPendingParts: (): string[] => [],
      apply: vi.fn(async() => undefined)
    }));
  harness.middlewareHelper.get = () => {
    const generation = harness.setPeerTempId;
    return () => harness.setPeerTempId === generation;
  };

  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
  try {
    const first = await harness.setPeer({peerId, samePeer: false, sameSearch: false});
    const supersedingPeerId = (peerId + 1) as PeerId;
    const second = await harness.setPeer({peerId: supersedingPeerId, samePeer: false, sameSearch: false});
    chat.peerId = supersedingPeerId;
    await second.promise;

    const firstFailure = expect(first.promise).rejects.toBe(PEER_CHANGED_ERROR);
    await vi.advanceTimersByTimeAsync(30_000);
    await firstFailure;

    expect(setPeerLogger.warn).toHaveBeenCalledWith('peer change preparation timed out:', peerId, supersedingPeerId, ['topbar'], expect.any(Error), {stale: true});
    expect(setPeerLogger.error).not.toHaveBeenCalledWith('peer change preparation timed out:', expect.anything(), expect.anything(), expect.anything());
    expect(setPeerLogger.error).not.toHaveBeenCalledWith('setPeer promise error:', expect.anything(), expect.anything());
  } finally {
    vi.useRealTimers();
    const animationIntersector = (await import('@components/animationIntersector')).default;
    animationIntersector.unlockGroup(chat.animationGroup);
  }
});

test('names only the unsettled real peer preparation part when cached mounting times out', async() => {
  const {harness, chat, setPeerLogger} = makeMountableSetPeerHarness();
  const events: string[] = [];
  const failInputPeerChange = vi.fn();
  const topbarSetup = new Promise<() => void>(() => {});
  const dispatchEvent = vi.fn();
  Object.setPrototypeOf(chat, Chat.prototype);
  Object.assign(chat, {
    peerChanged: false,
    peerChangeFailed: false,
    cleanup: vi.fn(),
    topbar: {finishPeerChange: vi.fn(() => topbarSetup)},
    bubbles: {finishPeerChange: vi.fn(async() => () => events.push('bubbles')), lazyLoadQueue: {queueId: 0}},
    input: {
      finishPeerChange: vi.fn(async() => () => events.push('input')),
      failPeerChange: failInputPeerChange
    },
    sharedMediaTab: {
      fillProfileElements: vi.fn(async() => () => events.push('sharedMedia')),
      loadSidebarMedia: vi.fn()
    },
    sharedMediaTabs: [],
    handleBackgrounds: vi.fn(async() => () => events.push('backgrounds')),
    log: Object.assign(vi.fn(), {warn: vi.fn(), error: vi.fn(), setPrefix: vi.fn()}),
    isMainChat: true,
    type: 'chat',
    container: harness.container,
    appImManager: {getChatSavedPosition: vi.fn(() => undefined), dispatchEvent}
  });
  chat.finishPeerChange = (options: any) => Chat.prototype.finishPeerChange.call(chat, options);

  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
  try {
    let resolvePreloaderAttached!: () => void;
    const preloaderAttached = new Promise<void>((resolve) => {
      resolvePreloaderAttached = resolve;
    });
    harness.preloader.attach = vi.fn(() => resolvePreloaderAttached());
    const result = await harness.setPeer({peerId, samePeer: false, sameSearch: false});
    await preloaderAttached;

    expect(harness.scrollable.replaceChildren).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    expect(harness.preloader.detach).not.toHaveBeenCalled();

    const failure = expect(result.promise).rejects.toThrow(/timed out.*topbar/);
    await vi.advanceTimersByTimeAsync(30_000);
    await failure;

    const timeoutCall = setPeerLogger.error.mock.calls.find(([message]) => message === 'peer change preparation timed out:');
    expect(timeoutCall).toEqual(['peer change preparation timed out:', peerId, ['topbar'], expect.any(Error)]);
    expect((timeoutCall?.[3] as Error).message).toContain('topbar');
    expect(failInputPeerChange).toHaveBeenCalledTimes(1);
    expect(harness.preloader.detach).toHaveBeenCalled();
    expect(harness.lazyLoadQueue.unlock).toHaveBeenCalled();
    expect(chat.peerChangeFailed).toBe(true);
    expect(dispatchEvent).not.toHaveBeenCalledWith('peer_changed', chat);
  } finally {
    vi.useRealTimers();
  }
});

test('fails before mounting when peer setup times out while history is pending', async() => {
  const ready = new Promise<undefined>(() => {});
  const failPeerChange = vi.fn();
  const {harness, chat, getHistory1, setPeerLogger} = makeMountableSetPeerHarness();
  getHistory1.mockReturnValue(new Promise<any>(() => {}));
  chat.finishPeerChange = vi.fn(async() => ({
    ready,
    failPeerChange,
    getPendingParts: () => ['input'],
    apply: vi.fn(async() => undefined)
  }));

  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
  try {
    const setPeer = harness.setPeer({peerId, samePeer: false, sameSearch: false});
    const failure = expect(setPeer).rejects.toThrow('peer change preparation timed out');
    await vi.advanceTimersByTimeAsync(30_000);
    await failure;

    expect(failPeerChange).toHaveBeenCalledTimes(1);
    expect(harness.preloader.detach).toHaveBeenCalled();
    expect(harness.lazyLoadQueue.unlock).toHaveBeenCalled();
    expect(chat.peerChangeFailed).toBe(true);
    expect(setPeerLogger.error).toHaveBeenCalledWith(expect.any(String), peerId, ['input'], expect.any(Error));
  } finally {
    vi.useRealTimers();
  }
});

test('allows slow peer preparation that resolves before its deadline', async() => {
  const {harness, chat, events} = makeMountableSetPeerHarness();
  const dispatchEvent = vi.fn();
  const failInputPeerChange = vi.fn();
  let failPeerChange = vi.fn();
  const preparedParts: string[][] = [];
  const asyncPart = (name: string, delay = 0) => () => new Promise<() => void>((resolve) => {
    setTimeout(() => resolve(() => events.push(name)), delay);
  });
  Object.setPrototypeOf(chat, Chat.prototype);
  Object.assign(chat, {
    peerChanged: false,
    peerChangeFailed: false,
    cleanup: vi.fn(),
    topbar: {finishPeerChange: asyncPart('topbar', 9000)},
    bubbles: {finishPeerChange: asyncPart('bubbles'), lazyLoadQueue: {queueId: 0}},
    input: {failPeerChange: failInputPeerChange, finishPeerChange: asyncPart('input')},
    sharedMediaTab: undefined,
    sharedMediaTabs: [],
    handleBackgrounds: vi.fn(asyncPart('backgrounds')),
    log: Object.assign(vi.fn(), {warn: vi.fn(), error: vi.fn(), setPrefix: vi.fn()}),
    isMainChat: true,
    container: {dataset: {}, hidden: true, classList: {toggle: vi.fn()}},
    appImManager: {dispatchEvent, getChatSavedPosition: vi.fn(() => undefined)}
  });
  const finishPeerChange = Chat.prototype.finishPeerChange.bind(chat);
  chat.finishPeerChange = async(options: any) => {
    const prepared = await finishPeerChange(options);
    if(prepared) {
      failPeerChange = vi.fn(prepared.failPeerChange);
      prepared.failPeerChange = failPeerChange;
      preparedParts.push(prepared.getPendingParts());
      return prepared;
    }
  };

  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
  try {
    const result = await harness.setPeer({peerId, samePeer: false, sameSearch: false});
    expect(preparedParts[0]).toContain('topbar');
    const completion = expect(result.promise).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(9000);
    await completion;

    expect(events).toEqual(['replace', 'topbar', 'bubbles', 'input', 'backgrounds']);
    expect(dispatchEvent).toHaveBeenCalledWith('peer_changed', chat);
    expect(failPeerChange).not.toHaveBeenCalled();
    expect(failInputPeerChange).not.toHaveBeenCalled();
    expect(chat.peerChangeFailed).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test('reuses initialized peer capabilities while preparing a regular user chat input', async() => {
  const appPeersManager = {
    isBroadcast: vi.fn(async() => false),
    isBroadcastGroup: vi.fn(async() => false),
    isBot: vi.fn(async() => false),
    canPinMessage: vi.fn(async() => false)
  };
  const appMessagesManager = {isAnonymousSending: vi.fn(async() => false)};
  const getProfileByPeerId = vi.fn(async() => ({cached: true, result: Promise.resolve({})}));
  const chat = {
    peerId,
    type: 'chat',
    isBroadcast: false,
    isBroadcastGroup: false,
    isBot: false,
    isChannel: false,
    isAnonymousSending: false,
    isPremiumRequired: false,
    canSend: vi.fn(async() => true),
    isPremiumRequiredToContact: vi.fn(async() => false),
    getAutoDeletePeriod: vi.fn(async() => ({cached: true, result: Promise.resolve(0)})),
    canManageAutoDelete: vi.fn(async() => false)
  } as any;
  const input = Object.assign(Object.create(ChatInput.prototype), {
    managers: {
      appPeersManager,
      appMessagesManager,
      appNotificationsManager: {isPeerLocalMuted: vi.fn(async() => false)},
      acknowledged: {appProfileManager: {getProfileByPeerId}}
    },
    chat,
    createSendAs: vi.fn(() => undefined),
    filterAttachMenuButtons: vi.fn(() => []),
    getNeededFakeContainer: vi.fn(async() => undefined),
    messageInput: document.createElement('div'),
    placeholderParamsMiddlewareHelper: {clean: vi.fn()},
    sendAsPeerId: undefined
  }) as any;

  await ChatInput.prototype.finishPeerChange.call(input, {peerId, middleware: () => true});

  expect(appPeersManager.isBroadcast).not.toHaveBeenCalled();
  expect(appPeersManager.isBroadcastGroup).not.toHaveBeenCalled();
  expect(appPeersManager.isBot).not.toHaveBeenCalled();
  expect(appPeersManager.canPinMessage).not.toHaveBeenCalled();
  expect(chat.canSend).toHaveBeenCalledTimes(1);
  expect(chat.isPremiumRequiredToContact).not.toHaveBeenCalled();
  expect(getProfileByPeerId).not.toHaveBeenCalled();
  expect(appMessagesManager.isAnonymousSending).not.toHaveBeenCalled();
});

test('updates the regular peer gift button without blocking peer setup on its profile', async() => {
  const appPeersManager = {
    isBroadcast: vi.fn(async() => false),
    isBroadcastGroup: vi.fn(async() => false),
    isBot: vi.fn(async() => false),
    canPinMessage: vi.fn(async() => false)
  };
  const appMessagesManager = {
    isAnonymousSending: vi.fn(async() => false),
    isStreamedMessageDraftStoppable: vi.fn(async() => false)
  };
  const getProfileByPeerId = vi.fn(async() => ({cached: true, result: Promise.resolve({})}));
  const getProfile = vi.fn(async() => ({pFlags: {display_gifts_button: true}}));
  const getGlobalPrivacySettings = vi.fn(async() => ({pFlags: {display_gifts_button: false}}));
  const getAcknowledgedGlobalPrivacySettings = vi.fn(async() => ({cached: true, result: Promise.resolve({})}));
  const giftButtonClassList = {add: vi.fn(), toggle: vi.fn()};
  const chat = {
    peerId,
    type: 'chat',
    isBroadcast: false,
    isBroadcastGroup: false,
    isBot: false,
    isChannel: false,
    isAnonymousSending: false,
    isPremiumRequired: false,
    canSend: vi.fn(async() => true),
    getAutoDeletePeriod: vi.fn(async() => ({cached: true, result: Promise.resolve(0)})),
    canManageAutoDelete: vi.fn(async() => false)
  } as any;
  const input = Object.assign(Object.create(ChatInput.prototype), {
    managers: {
      appPeersManager,
      appProfileManager: {getProfile},
      appPrivacyManager: {getGlobalPrivacySettings},
      appMessagesManager,
      appNotificationsManager: {isPeerLocalMuted: vi.fn(async() => false)},
      acknowledged: {
        appProfileManager: {getProfileByPeerId},
        appPrivacyManager: {getGlobalPrivacySettings: getAcknowledgedGlobalPrivacySettings}
      }
    },
    chat,
    createSendAs: vi.fn(() => undefined),
    filterAttachMenuButtons: vi.fn(() => []),
    getNeededFakeContainer: vi.fn(async() => undefined),
    chatInput: {classList: {toggle: vi.fn()}},
    btnAutoDeletePeriod: {classList: {toggle: vi.fn()}, replaceChildren: vi.fn()},
    unblockBtn: {classList: {toggle: vi.fn()}},
    btnSuggestPost: {classList: {toggle: vi.fn()}},
    btnSendGift: {classList: giftButtonClassList},
    botStartBtn: {classList: {toggle: vi.fn()}},
    inputState: {set: vi.fn()},
    _center: vi.fn(),
    setStarsAmount: vi.fn()
  }) as any;

  const applyPeerChange = await ChatInput.prototype.finishPeerChange.call(input, {peerId, middleware: () => true});

  expect(getProfile).not.toHaveBeenCalled();
  await expect(Promise.resolve().then(applyPeerChange)).resolves.toBeUndefined();

  expect(getAcknowledgedGlobalPrivacySettings).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(giftButtonClassList.toggle).toHaveBeenCalledWith('hide', false));
  expect(getProfile).toHaveBeenCalledTimes(1);
  expect(getProfileByPeerId).not.toHaveBeenCalled();
  expect(getGlobalPrivacySettings).toHaveBeenCalledTimes(1);
});

test('does not show the regular peer gift button after a same-peer switch to search', async() => {
  let resolveProfile!: (profile: unknown) => void;
  let resolveGlobalPrivacy!: (privacy: unknown) => void;
  const profile = new Promise<unknown>((resolve) => {
    resolveProfile = resolve;
  });
  const globalPrivacy = new Promise<unknown>((resolve) => {
    resolveGlobalPrivacy = resolve;
  });
  const {input, chat, giftButtonClassList} = makeGiftButtonHarness(() => profile, () => globalPrivacy);
  giftButtonClassList.add('hide');
  let isCurrent = true;

  const update = (ChatInput.prototype as any).updateGiftButtonVisibility.call(input, () => isCurrent);
  chat.type = 'search';
  isCurrent = false;
  resolveProfile({pFlags: {display_gifts_button: true}});
  resolveGlobalPrivacy({pFlags: {display_gifts_button: true}});

  await update;

  expect(giftButtonClassList.toggle).not.toHaveBeenCalledWith('hide', false);
  expect(giftButtonClassList.add).toHaveBeenCalledWith('hide');
});

test('does not hide the gift button for a stale search after a lookup fails', async() => {
  const failure = new Error('profile lookup failed');
  const {input, chat, giftButtonClassList} = makeGiftButtonHarness(
    () => Promise.reject(failure),
    async() => ({pFlags: {display_gifts_button: true}})
  );
  let isCurrent = true;

  const update = (ChatInput.prototype as any).updateGiftButtonVisibility.call(input, () => isCurrent);
  chat.type = 'search';
  isCurrent = false;

  await update;

  expect(giftButtonClassList.add).not.toHaveBeenCalled();
  expect(giftButtonClassList.toggle).not.toHaveBeenCalled();
  expect(chat.log.error).toHaveBeenCalledWith(expect.any(String), failure);
});

test('logs gift visibility lookup failures and keeps the button hidden', async() => {
  const failure = new Error('profile lookup failed');
  const {input, chat, giftButtonClassList} = makeGiftButtonHarness(
    () => Promise.reject(failure),
    async() => ({pFlags: {display_gifts_button: true}})
  );
  giftButtonClassList.add('hide');

  await expect((ChatInput.prototype as any).updateGiftButtonVisibility.call(input)).resolves.toBeUndefined();

  expect(giftButtonClassList.add).toHaveBeenCalledWith('hide');
  expect(giftButtonClassList.toggle).not.toHaveBeenCalledWith('hide', false);
  expect(chat.log.error).toHaveBeenCalledWith(expect.any(String), failure);
});

test('logs malformed gift profile data and keeps the button hidden', async() => {
  const {input, chat, giftButtonClassList} = makeGiftButtonHarness(
    async() => ({}),
    async() => ({pFlags: {display_gifts_button: true}})
  );
  giftButtonClassList.add('hide');

  await expect((ChatInput.prototype as any).updateGiftButtonVisibility.call(input)).resolves.toBeUndefined();

  expect(chat.log.error).toHaveBeenCalledWith(expect.any(String), expect.any(TypeError));
  expect(giftButtonClassList.add).toHaveBeenCalledWith('hide');
  expect(giftButtonClassList.toggle).not.toHaveBeenCalledWith('hide', false);
});

test('does not use previous-peer bubbles to enlarge the initial history request', async() => {
  const previousHeight = Object.getOwnPropertyDescriptor(windowSize, 'height');
  Object.defineProperty(windowSize, 'height', {configurable: true, value: 800});
  try {
    const previousPeerId = 11 as PeerId;
    const getRenderedHistory = vi.fn(() => [makeFullMid(previousPeerId, 100)]);
    const requestHistory = vi.fn((..._args: unknown[]) => Promise.resolve({
      cached: true,
      result: Promise.resolve({history: []})
    }));
    const harness = Object.assign(Object.create(ChatBubbles.prototype), {
      chat: {peerId, isBroadcast: false},
      getRenderedHistory,
      requestHistory,
      scrollable: {onScroll: vi.fn()},
      isFirstLoad: true,
      log: vi.fn()
    }) as any;

    await harness.getHistory(undefined, true, undefined, undefined, true);

    expect(requestHistory.mock.calls[0][1]).toBe(20);
    expect(getRenderedHistory).not.toHaveBeenCalled();
  } finally {
    if(previousHeight) Object.defineProperty(windowSize, 'height', previousHeight);
    else delete (windowSize as any).height;
  }
});

test('requests enough initial history to fill the viewport', () => {
  expect(getInitialHistoryLoadCount(800)).toBe(20);
  expect(getInitialHistoryLoadCount(400)).toBe(10);
  expect(getInitialHistoryLoadCount(3_000)).toBe(40);
});

test('keeps larger history pages for later scrolling', async() => {
  const previousHeight = Object.getOwnPropertyDescriptor(windowSize, 'height');
  Object.defineProperty(windowSize, 'height', {configurable: true, value: 3_000});
  try {
    const requestHistory = vi.fn((..._args: unknown[]) => Promise.resolve({
      cached: true,
      result: Promise.resolve({history: []})
    }));
    const harness = Object.assign(Object.create(ChatBubbles.prototype), {
      chat: {peerId, isBroadcast: false},
      getRenderedHistory: vi.fn(() => [makeFullMid(peerId, 100)]),
      requestHistory,
      scrollable: {onScroll: vi.fn()},
      isFirstLoad: false,
      log: vi.fn()
    }) as any;

    await harness.getHistory(undefined, true, undefined, undefined, true);

    expect(requestHistory.mock.calls[0][1]).toBe(38);
  } finally {
    if(previousHeight) Object.defineProperty(windowSize, 'height', previousHeight);
    else delete (windowSize as any).height;
  }
});

test('renders the newest first-paint batch before the remaining initial history', async() => {
  const previousHeight = Object.getOwnPropertyDescriptor(windowSize, 'height');
  Object.defineProperty(windowSize, 'height', {configurable: true, value: 800});

  const messages = Array.from({length: 20}, (_, index) => ({
    ...message(),
    id: 100 - index,
    mid: 100 - index
  }));
  const renderedMids: number[] = [];
  let releaseFirstBatch!: () => void;
  const queuePromise = new Promise<void>((resolve) => {
    releaseFirstBatch = resolve;
  });
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    changedMids: new Map<number, number>(),
    chat: {getMessageByPeer: (): undefined => undefined, type: ChatType.Chat},
    chatInner: {parentElement: undefined},
    scrollable: {loadedAll: {top: true, bottom: true}},
    needReflowScroll: false,
    sponsoredMessageEvery: undefined,
    messagesQueueOnRenderAdditional: undefined,
    historyRetries: [],
    getBubble: vi.fn(),
    safeRenderMessage: vi.fn(({message}: {message: Message.message}) => {
      renderedMids.push(message.mid);
      return Promise.resolve();
    }),
    checkIfEmptyPlaceholderNeeded: vi.fn(async() => undefined),
    log: Object.assign(vi.fn(), {bindPrefix: vi.fn(() => vi.fn())})
  }) as any;
  Object.defineProperty(harness, 'messagesQueuePromise', {
    configurable: true,
    get: () => queuePromise
  });

  const renderPromise = (ChatBubbles.prototype.performHistoryResult as any).call(
    harness,
    {history: messages},
    true,
    false,
    true
  );

  try {
    await vi.waitFor(() => expect(renderedMids).toHaveLength(5));
    expect(renderedMids).toEqual([100, 99, 98, 97, 96]);

    releaseFirstBatch();
    await renderPromise;
    expect(renderedMids).toHaveLength(5);
    await vi.waitFor(() => expect(renderedMids).toHaveLength(messages.length));

    expect(renderedMids).toEqual(messages.map(({mid}) => mid));
  } finally {
    releaseFirstBatch();
    if(previousHeight) {
      Object.defineProperty(windowSize, 'height', previousHeight);
    } else {
      delete (windowSize as any).height;
    }
  }
});

test('prioritizes first paint while rendering a stored last-message batch', async() => {
  const previousHeight = Object.getOwnPropertyDescriptor(windowSize, 'height');
  Object.defineProperty(windowSize, 'height', {configurable: true, value: 800});

  const storedMids = Array.from({length: 20}, (_, index) => 99 - index);
  const historySlice = {
    isEnd: vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false),
    slice: (start: number, end: number) => storedMids.slice(start, end)
  };
  const storedHistory = {slice: historySlice, sliceMe: vi.fn(() => undefined)};
  const requestHistory = vi.fn(async() => ({
    cached: false,
    result: Promise.resolve({history: [79, 78, 77, 76, 75, 74]})
  }));
  let releaseCachedBatch!: () => void;
  const cachedBatchGate = new Promise<void>((resolve) => { releaseCachedBatch = resolve; });
  const deferredTails: Array<{kind: 'cached' | 'fetched', resolve: () => void}> = [];
  const performHistoryResult = vi.fn(async(
    historyResult: unknown,
    _reverse: boolean,
    _includeEphemeralHistory: boolean,
    prioritizeFirstPaint: boolean,
    onDeferredHistory?: (promise: Promise<void>) => void
  ) => {
    if(!prioritizeFirstPaint) return;
    const kind = (historyResult as {history: number[]}).history[0] === 99 ? 'cached' : 'fetched';
    if(kind === 'cached') await cachedBatchGate;
    let resolveTail!: () => void;
    const tail = new Promise<void>((resolve) => { resolveTail = resolve; });
    deferredTails.push({kind, resolve: resolveTail});
    onDeferredHistory?.(tail);
  });
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    isFirstLoad: true,
    changedMids: new Map<number, number>(),
    chat: {
      getMessageByPeer: (): undefined => undefined,
      peerId,
      type: ChatType.Chat,
      isBroadcast: false,
      getHistoryStorage: () => ({history: storedHistory}),
      getMessage: vi.fn(() => ({}))
    },
    requestHistory,
    performHistoryResult,
    log: vi.fn()
  }) as any;

  try {
    const result = await harness.getHistory(undefined, true, false, makeFullMid(peerId, 100));
    await vi.waitFor(() => expect(performHistoryResult).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(deferredTails.some(({kind}) => kind === 'fetched')).toBe(true));

    expect(performHistoryResult).toHaveBeenNthCalledWith(1, expect.anything(), true, true, true, expect.any(Function));
    expect(performHistoryResult).toHaveBeenNthCalledWith(2, expect.anything(), true, true, true, expect.any(Function));

    let waitSettled = false;
    void result.waitPromise.then(() => waitSettled = true);
    deferredTails.find(({kind}) => kind === 'fetched')!.resolve();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(waitSettled).toBe(false);

    releaseCachedBatch();
    await vi.waitFor(() => expect(deferredTails.some(({kind}) => kind === 'cached')).toBe(true));
    await result.promise;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(waitSettled).toBe(false);

    deferredTails.find(({kind}) => kind === 'cached')!.resolve();
    await result.waitPromise;
    expect(waitSettled).toBe(true);
  } finally {
    releaseCachedBatch();
    deferredTails.forEach(({resolve}) => resolve());
    if(previousHeight) Object.defineProperty(windowSize, 'height', previousHeight);
    else delete (windowSize as any).height;
  }
});

test('keeps paging locked until the fetched deferred tail settles after cached render fails', async() => {
  const previousHeight = Object.getOwnPropertyDescriptor(windowSize, 'height');
  Object.defineProperty(windowSize, 'height', {configurable: true, value: 800});

  const storedMids = Array.from({length: 20}, (_, index) => 99 - index);
  const historySlice = {
    isEnd: vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false),
    slice: (start: number, end: number) => storedMids.slice(start, end)
  };
  const storedHistory = {slice: historySlice, sliceMe: vi.fn(() => undefined)};
  const cachedFailure = new Error('cached first paint failed');
  let rejectCachedBatch!: (error: Error) => void;
  const cachedBatch = new Promise<void>((_resolve, reject) => { rejectCachedBatch = reject; });
  let releaseFetchedTail!: () => void;
  const fetchedTail = new Promise<void>((resolve) => { releaseFetchedTail = resolve; });
  const performHistoryResult = vi.fn((
    historyResult: unknown,
    _reverse: boolean,
    _includeEphemeralHistory: boolean,
    _prioritizeFirstPaint: boolean,
    onDeferredHistory?: (promise: Promise<void>) => void
  ) => {
    if((historyResult as {history: number[]}).history[0] === 99) return cachedBatch;
    onDeferredHistory?.(fetchedTail);
    return Promise.resolve();
  });
  const requestHistory = vi.fn(async() => ({
    cached: false,
    result: Promise.resolve({history: [79, 78, 77, 76, 75, 74]})
  }));
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    isFirstLoad: true,
    changedMids: new Map<number, number>(),
    chat: {
      getMessageByPeer: (): undefined => undefined,
      peerId,
      type: ChatType.Chat,
      isBroadcast: false,
      getHistoryStorage: () => ({history: storedHistory}),
      getMessage: vi.fn(() => ({}))
    },
    requestHistory,
    performHistoryResult,
    getMiddleware: () => () => true,
    getRenderedHistory: vi.fn(() => [makeFullMid(peerId, 100)]),
    scrollable: {loadedAll: {top: false, bottom: false}, onScroll: vi.fn()},
    log: Object.assign(vi.fn(), {error: vi.fn(), warn: vi.fn()})
  }) as any;

  try {
    const result = await harness.getHistory1(undefined, true, false, makeFullMid(peerId, 100));
    await vi.waitFor(() => expect(performHistoryResult).toHaveBeenCalledTimes(2));
    expect(harness.getHistoryTopPromise).toBeDefined();

    let waitSettled = false;
    void result.waitPromise.then(() => waitSettled = true, () => waitSettled = true);
    rejectCachedBatch(cachedFailure);
    await expect(result.promise).rejects.toBe(cachedFailure);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(waitSettled).toBe(false);
    const activeWait = harness.getHistoryTopPromise;
    harness.loadMoreHistory(true);
    expect(harness.getHistoryTopPromise).toBe(activeWait);
    expect(requestHistory).toHaveBeenCalledTimes(1);

    releaseFetchedTail();
    await expect(result.waitPromise).rejects.toBe(cachedFailure);
    await vi.waitFor(() => expect(harness.getHistoryTopPromise).toBeUndefined());
  } finally {
    rejectCachedBatch(cachedFailure);
    releaseFetchedTail();
    if(previousHeight) Object.defineProperty(windowSize, 'height', previousHeight);
    else delete (windowSize as any).height;
  }
});

test('logs and retries both failed first-paint tails before paging', async() => {
  const previousHeight = Object.getOwnPropertyDescriptor(windowSize, 'height');
  Object.defineProperty(windowSize, 'height', {configurable: true, value: 800});

  const storedMids = Array.from({length: 10}, (_, index) => 99 - index);
  const historySlice = {
    isEnd: vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false),
    slice: (start: number, end: number) => storedMids.slice(start, end)
  };
  const storedHistory = {slice: historySlice, sliceMe: vi.fn(() => undefined)};
  const cachedTailFailure = new Error('cached deferred tail failed');
  const fetchedTailFailure = new Error('fetched deferred tail failed');
  const messages = new Map<number, Message.message>();
  [...storedMids, 79, 78, 77, 76, 75, 74].forEach((mid) => messages.set(mid, {...message(), id: mid, mid}));
  const bubbles = new Map<FullMid, HTMLElement>();
  const failedMids = new Set<number>();
  const attempts: number[] = [];
  const scrollable = {loadedAll: {top: true, bottom: true}, onScroll: vi.fn()};
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    isFirstLoad: true,
    ephemeralHistoryLoaded: true,
    historyRetries: [],
    changedMids: new Map<number, number>(),
    chat: {
      getMessageByPeer: (): undefined => undefined,
      peerId,
      type: ChatType.Chat,
      isBroadcast: false,
      getHistoryStorage: () => ({history: storedHistory}),
      getMessage: (fullMid: FullMid | number) => messages.get(typeof fullMid === 'number' ? fullMid : Number(fullMid.split(':').pop()))
    },
    chatInner: document.createElement('div'),
    bubbleGroups: {},
    scrollable,
    needReflowScroll: false,
    sponsoredMessageEvery: undefined,
    messagesQueueOnRenderAdditional: undefined,
    requestHistory: vi.fn(async() => ({cached: false, result: Promise.resolve({history: [79, 78, 77, 76, 75, 74]})})),
    getBubble: vi.fn((id: FullMid) => bubbles.get(id)),
    safeRenderMessage: vi.fn(({message: rendered}: {message: Message.message}) => {
      attempts.push(rendered.mid);
      const fullMid = makeFullMid(peerId, rendered.mid);
      if(!bubbles.has(fullMid)) bubbles.set(fullMid, document.createElement('div'));
      if((rendered.mid === 94 || rendered.mid === 74) && !failedMids.has(rendered.mid)) {
        failedMids.add(rendered.mid);
        return Promise.reject(rendered.mid === 94 ? cachedTailFailure : fetchedTailFailure);
      }
      return Promise.resolve();
    }),
    deleteMessagesByIds: vi.fn((ids: FullMid[]) => ids.forEach((id) => bubbles.delete(id))),
    setLoaded: vi.fn(async(side: 'top' | 'bottom', value: boolean) => { scrollable.loadedAll[side] = value; }),
    checkIfEmptyPlaceholderNeeded: vi.fn(async() => undefined),
    getRenderedHistory: vi.fn(() => [makeFullMid(peerId, 99)]),
    getMiddleware: () => () => true,
    log: Object.assign(vi.fn(), {bindPrefix: vi.fn(() => vi.fn()), error: vi.fn(), warn: vi.fn()})
  }) as any;
  Object.defineProperty(harness, 'messagesQueuePromise', {get: () => Promise.resolve()});

  try {
    const result = await harness.getHistory1(undefined, true, false, makeFullMid(peerId, 100));
    const waitError = await result.waitPromise.catch((error: unknown) => error);
    expect([cachedTailFailure, fetchedTailFailure]).toContain(waitError);
    await vi.waitFor(() => expect(harness.getHistoryTopPromise).toBeUndefined());
    expect(harness.log.error).toHaveBeenCalledWith('history render failed:', peerId, true, cachedTailFailure);
    expect(harness.log.error).toHaveBeenCalledWith('history render failed:', peerId, true, fetchedTailFailure);
    expect(scrollable.loadedAll.top).toBe(false);

    harness.loadMoreHistory(true);
    await harness.getHistoryTopPromise;
    await vi.waitFor(() => expect(harness.getHistoryTopPromise).toBeUndefined());
    expect(attempts.filter((mid) => mid === 94)).toHaveLength(2);
    expect(attempts.filter((mid) => mid === 74)).toHaveLength(2);
    expect(scrollable.loadedAll.top).toBe(true);
  } finally {
    if(previousHeight) Object.defineProperty(windowSize, 'height', previousHeight);
    else delete (windowSize as any).height;
  }
});

test('propagates deferred history failure and retries the original tail before paging', async() => {
  const previousHeight = Object.getOwnPropertyDescriptor(windowSize, 'height');
  Object.defineProperty(windowSize, 'height', {configurable: true, value: 800});
  const messages = Array.from({length: 10}, (_, index) => ({...message(), id: 100 - index, mid: 100 - index}));
  const failure = new Error('history batch failed');
  const bubbles = new Map<FullMid, HTMLElement>();
  const replacement = document.createElement('div');
  const attempts: number[] = [];
  let failuresRemaining = 2;
  let rollbackFails = true;
  let queuePromise = Promise.resolve();
  let tailResult!: Promise<unknown>;
  const scrollable = {loadedAll: {top: true, bottom: true}, onScroll: vi.fn()};
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    changedMids: new Map<number, number>(),
    chat: {getMessageByPeer: (): undefined => undefined, type: ChatType.Chat, peerId},
    chatInner: document.createElement('div'),
    bubbleGroups: {},
    scrollable,
    needReflowScroll: false,
    sponsoredMessageEvery: undefined,
    messagesQueueOnRenderAdditional: undefined,
    historyRetries: [],
    getBubble: vi.fn((id: FullMid) => bubbles.get(id)),
    safeRenderMessage: vi.fn(({message, propagateFailure}: {message: Message.message, propagateFailure?: boolean}) => {
      attempts.push(message.mid);
      const fullMid = makeFullMid(peerId, message.mid);
      if(bubbles.has(fullMid)) return Promise.resolve();
      bubbles.set(fullMid, document.createElement('div'));
      if(message.mid === 94 && failuresRemaining > 0) {
        --failuresRemaining;
        if(failuresRemaining === 1) queuePromise = Promise.reject(failure);
        else if(propagateFailure) return Promise.reject(failure);
      }
      if(message.mid === 92 && failuresRemaining === 1) bubbles.set(makeFullMid(peerId, 93), replacement);
      return Promise.resolve();
    }),
    deleteMessagesByIds: vi.fn((ids: FullMid[]) => {
      if(rollbackFails) {
        rollbackFails = false;
        throw new Error('rollback failed');
      }
      ids.forEach((id) => bubbles.delete(id));
    }),
    setLoaded: vi.fn(async(side: 'top' | 'bottom', value: boolean) => { scrollable.loadedAll[side] = value; }),
    checkIfEmptyPlaceholderNeeded: vi.fn(async() => undefined),
    getHistory1: vi.fn(),
    getRenderedHistory: vi.fn(),
    log: Object.assign(vi.fn(), {bindPrefix: vi.fn(() => vi.fn()), error: vi.fn()})
  }) as any;
  Object.defineProperty(harness, 'messagesQueuePromise', {get: () => queuePromise});

  try {
    await harness.performHistoryResult({history: messages}, true, false, true, (promise: Promise<void>) => {
      tailResult = promise.then((): undefined => undefined, (error: unknown): unknown => error);
    });
    expect(await tailResult).toBe(failure);
    expect(harness.log.error).toHaveBeenCalledWith('could not roll back deferred history:', expect.objectContaining({message: 'rollback failed'}));
    expect(scrollable.loadedAll.top).toBe(false);
    expect(bubbles.get(makeFullMid(peerId, 93))).toBe(replacement);

    queuePromise = Promise.resolve();
    harness.loadMoreHistory(true);
    await expect(harness.getHistoryTopPromise).rejects.toBe(failure);
    await vi.waitFor(() => expect(harness.getHistoryTopPromise).toBeUndefined());
    expect(harness.log.error).toHaveBeenCalledWith('history render failed:', peerId, true, failure);
    expect(scrollable.loadedAll.top).toBe(false);
    expect(new Set(bubbles.keys())).toEqual(new Set([...messages.slice(0, 5).map(({mid}) => makeFullMid(peerId, mid)), makeFullMid(peerId, 93)]));
    queuePromise = Promise.resolve();
    harness.loadMoreHistory(true);
    await harness.getHistoryTopPromise;
    await vi.waitFor(() => expect(harness.getHistoryTopPromise).toBeUndefined());
    expect(harness.getHistory1).not.toHaveBeenCalled();
    expect(attempts).toEqual([100, 99, 98, 97, 96, 95, 94, 93, 92, 91, 95, 94, 93, 92, 91, 95, 94, 93, 92, 91]);
    expect(new Set(bubbles.keys())).toEqual(new Set(messages.map(({mid}) => makeFullMid(peerId, mid))));
    expect(bubbles.get(makeFullMid(peerId, 93))).toBe(replacement);
    expect(scrollable.loadedAll.top).toBe(true);
  } finally {
    if(previousHeight) Object.defineProperty(windowSize, 'height', previousHeight);
    else delete (windowSize as any).height;
  }
});

test('clears the history load guard when its wait promise rejects', async() => {
  const failure = new Error('history render failed');
  let rejectWait!: (error: Error) => void;
  const waitPromise = new Promise<void>((_resolve, reject) => { rejectWait = reject; });
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    changedMids: new Map<number, number>(),
    chat: {getMessageByPeer: (): undefined => undefined, type: ChatType.Chat, peerId},
    getMiddleware: (check?: () => boolean) => () => !check || check(),
    getHistory: vi.fn(async() => ({cached: true, promise: Promise.resolve(), waitPromise})),
    loadMoreHistory: vi.fn(),
    log: Object.assign(vi.fn(), {error: vi.fn()})
  }) as any;

  const result = await harness.getHistory1(undefined, true);
  const observed = result.waitPromise.catch((error: unknown) => error);
  rejectWait(failure);
  expect(await observed).toBe(failure);
  await vi.waitFor(() => expect(harness.getHistoryTopPromise).toBeUndefined());
  expect(harness.log.error).toHaveBeenCalledWith('history load failed:', peerId, true, failure);
  expect(harness.loadMoreHistory).not.toHaveBeenCalled();
});

test('does not clear a newer history load when an older preload fails', async() => {
  const failure = new Error('older preload failed');
  let rejectFirst!: (error: Error) => void;
  let resolveSecond!: () => void;
  const firstWait = new Promise<void>((_resolve, reject) => { rejectFirst = reject; });
  const secondWait = new Promise<void>((resolve) => { resolveSecond = resolve; });
  const getHistory = vi.fn()
  .mockResolvedValueOnce({cached: true, promise: Promise.resolve(), waitPromise: firstWait})
  .mockResolvedValueOnce({cached: true, promise: Promise.resolve(), waitPromise: secondWait});
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    changedMids: new Map<number, number>(),
    chat: {getMessageByPeer: (): undefined => undefined, type: ChatType.Chat, peerId},
    getMiddleware: () => () => true,
    getHistory,
    log: Object.assign(vi.fn(), {error: vi.fn(), warn: vi.fn()})
  }) as any;

  const first = await harness.getHistory1(undefined, true, undefined, undefined, true);
  const observed = first.waitPromise.catch((error: unknown) => error);
  const second = await harness.getHistory1(undefined, true, undefined, undefined, true);
  const current = harness.getHistoryTopPromise;
  rejectFirst(failure);
  expect(await observed).toBe(failure);
  await Promise.resolve();
  expect(harness.getHistoryTopPromise).toBe(current);
  expect(harness.log.warn).toHaveBeenCalledWith('history load failed:', peerId, true, failure, {stale: true});
  resolveSecond();
  await second.waitPromise;
  await vi.waitFor(() => expect(harness.getHistoryTopPromise).toBeUndefined());
});

test('does not clear a newer load when a deferred retry is superseded', async() => {
  const failure = new Error('retry failed');
  let rejectRetry!: (error: Error) => void;
  const retry = new Promise<void>((_resolve, reject) => { rejectRetry = reject; });
  const newLoad = Promise.resolve(true);
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    changedMids: new Map<number, number>(),
    chat: {getMessageByPeer: (): undefined => undefined, peerId, setPeerPromise: false},
    historyRetries: [() => retry],
    log: Object.assign(vi.fn(), {error: vi.fn(), warn: vi.fn()})
  }) as any;
  harness.loadMoreHistory(true);
  const previous = harness.getHistoryTopPromise;
  const observed = previous.catch((error: unknown) => error);
  harness.getHistoryTopPromise = newLoad;
  harness.chat.peerId = 11 as PeerId;
  rejectRetry(failure);
  expect(await observed).toBe(failure);
  await Promise.resolve();
  expect(harness.getHistoryTopPromise).toBe(newLoad);
});

test('does not carry a deferred history retry into another peer', async() => {
  const previousHeight = Object.getOwnPropertyDescriptor(windowSize, 'height');
  Object.defineProperty(windowSize, 'height', {configurable: true, value: 800});
  const messages = Array.from({length: 10}, (_, index) => ({...message(), id: 100 - index, mid: 100 - index}));
  const failure = new Error('history batch failed');
  let tailResult!: Promise<unknown>;
  const nextPeerId = 11 as PeerId;
  const chat = {getMessageByPeer: (): undefined => undefined, type: ChatType.Chat, peerId};
  const scrollable = {loadedAll: {top: true, bottom: true}, onScroll: vi.fn()};
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    chat,
    changedMids: new Map<number, number>(),
    chatInner: document.createElement('div'),
    bubbleGroups: {},
    historyRetries: [],
    scrollable,
    needReflowScroll: false,
    sponsoredMessageEvery: undefined,
    getBubble: vi.fn(),
    safeRenderMessage: vi.fn(({message}: {message: Message.message}) => message.mid === 94 ? Promise.reject(failure) : Promise.resolve()),
    setLoaded: vi.fn(async(side: 'top' | 'bottom', value: boolean) => { scrollable.loadedAll[side] = value; }),
    checkIfEmptyPlaceholderNeeded: vi.fn(async() => undefined),
    getHistory1: vi.fn(),
    getRenderedHistory: vi.fn(() => [makeFullMid(nextPeerId, 45)]),
    log: Object.assign(vi.fn(), {bindPrefix: vi.fn(() => vi.fn()), error: vi.fn()})
  }) as any;
  Object.defineProperty(harness, 'messagesQueuePromise', {get: () => Promise.resolve()});

  try {
    await harness.performHistoryResult({history: messages}, true, false, true, (promise: Promise<void>) => {
      tailResult = promise.then((): undefined => undefined, (error: unknown): unknown => error);
    });
    expect(await tailResult).toBe(failure);
    chat.peerId = nextPeerId;
    harness.chatInner = document.createElement('div');
    harness.bubbleGroups = {};
    harness.loadMoreHistory(true);
    await harness.getHistoryTopPromise;
    await vi.waitFor(() => expect(harness.getHistoryTopPromise).toBeUndefined());
    harness.loadMoreHistory(true);
    expect(harness.getHistory1).toHaveBeenCalledWith(makeFullMid(nextPeerId, 45), true, undefined, undefined, false);
  } finally {
    if(previousHeight) Object.defineProperty(windowSize, 'height', previousHeight);
    else delete (windowSize as any).height;
  }
});

test('does not mark new peer history complete when a deferred render resolves', async() => {
  const previousHeight = Object.getOwnPropertyDescriptor(windowSize, 'height');
  Object.defineProperty(windowSize, 'height', {configurable: true, value: 800});
  const messages = Array.from({length: 10}, (_, index) => ({...message(), id: 100 - index, mid: 100 - index}));
  const nextPeerId = 11 as PeerId;
  let resolveTail!: () => void;
  let startTail!: () => void;
  const pendingTail = new Promise<void>((resolve) => { resolveTail = resolve; });
  const tailStarted = new Promise<void>((resolve) => { startTail = resolve; });
  const scrollable = {loadedAll: {top: true, bottom: true}, onScroll: vi.fn()};
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    changedMids: new Map<number, number>(),
    chat: {getMessageByPeer: (): undefined => undefined, type: ChatType.Chat, peerId},
    chatInner: document.createElement('div'),
    bubbleGroups: {},
    scrollable,
    needReflowScroll: false,
    sponsoredMessageEvery: undefined,
    messagesQueueOnRenderAdditional: undefined,
    historyRetries: [],
    safeRenderMessage: vi.fn(({message: rendered}: {message: Message.message}) => {
      if(rendered.mid === 95) {
        startTail();
        return pendingTail;
      }
      return Promise.resolve();
    }),
    getBubble: vi.fn(),
    deleteMessagesByIds: vi.fn(),
    setLoaded: vi.fn(async(side: 'top' | 'bottom', value: boolean) => { scrollable.loadedAll[side] = value; }),
    checkIfEmptyPlaceholderNeeded: vi.fn(async() => undefined),
    log: Object.assign(vi.fn(), {bindPrefix: vi.fn(() => vi.fn()), error: vi.fn()})
  }) as any;
  Object.defineProperty(harness, 'messagesQueuePromise', {get: () => Promise.resolve()});

  try {
    let tailPromise!: Promise<void>;
    await harness.performHistoryResult({history: messages}, true, false, true, (promise: Promise<void>) => { tailPromise = promise; });
    await tailStarted;

    harness.chat.peerId = nextPeerId;
    harness.chatInner = document.createElement('div');
    harness.bubbleGroups = {};
    harness.historyRetries.length = 0;
    scrollable.loadedAll.top = false;
    resolveTail();
    await tailPromise;

    expect(harness.setLoaded).not.toHaveBeenCalledWith('top', true);
    expect(scrollable.loadedAll.top).toBe(false);
  } finally {
    resolveTail();
    if(previousHeight) Object.defineProperty(windowSize, 'height', previousHeight);
    else delete (windowSize as any).height;
  }
});

test('exposes a deferred tail failure through the history loading promise', async() => {
  const failure = new Error('deferred batch failed');
  let rejectTail!: (error: Error) => void;
  const tail = new Promise<void>((_resolve, reject) => { rejectTail = reject; });
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    changedMids: new Map<number, number>(),
    chat: {getMessageByPeer: (): undefined => undefined, type: ChatType.Chat, peerId, isBroadcast: false},
    isFirstLoad: true,
    getMiddleware: (check?: () => boolean) => () => !check || check(),
    requestHistory: vi.fn(async() => ({cached: true, result: Promise.resolve({history: []})})),
    performHistoryResult: vi.fn(async(...args: any[]) => { args[4](tail); }),
    getRenderedHistory: vi.fn(),
    loadMoreHistory: vi.fn(),
    scrollable: {onScroll: vi.fn()},
    log: Object.assign(vi.fn(), {error: vi.fn()})
  }) as any;

  const result = await harness.getHistory1(undefined, true);
  await result.promise;
  const observed = result.waitPromise.catch((error: unknown) => error);
  rejectTail(failure);
  expect(await observed).toBe(failure);
  await vi.waitFor(() => expect(harness.getHistoryTopPromise).toBeUndefined());
  expect(harness.loadMoreHistory).not.toHaveBeenCalled();
});

function message(): Message.message {
  return {
    _: 'message',
    pFlags: {},
    id: 100,
    mid: 100,
    peer_id: {_: 'peerUser', user_id: peerId},
    peerId,
    date: 1,
    message: 'replacement'
  };
}

function streamedMessage(text: string): Message.message {
  return {
    ...message(),
    pFlags: {currentlyTyping: true},
    message: text
  };
}

function descriptionPollMessage(mid: number): Message.message {
  return {
    ...message(),
    id: mid,
    mid,
    peer_id: {_: 'peerChat', chat_id: 777},
    peerId: 777 as PeerId,
    message: 'Poll description',
    pFlags: {out: true},
    media: {
      _: 'messageMediaPoll',
      poll: {
        _: 'poll',
        id: 'poll-1',
        hash: 0,
        pFlags: {},
        question: {_: 'textWithEntities', text: 'Question', entities: []},
        answers: []
      },
      results: {_: 'pollResults', pFlags: {}}
    }
  } as Message.message;
}

function markGuardedMessageLink(anchor: HTMLAnchorElement) {
  markMessageLinkEntity(anchor, {
    _: 'messageEntityUrl',
    offset: 0,
    length: 1
  });
}

function makeTargetedEvent(type: string, target: Element) {
  const event = new Event(type, {bubbles: true, cancelable: true});
  Object.defineProperty(event, 'target', {value: target});
  return event;
}

function captureChatResizeObserver() {
  const observers: {callback: ResizeObserverCallback, disconnected: boolean}[] = [];
  const disconnect = vi.fn();
  class ResizeObserverMock {
    private observer: {callback: ResizeObserverCallback, disconnected: boolean};

    constructor(onResize: ResizeObserverCallback) {
      this.observer = {callback: onResize, disconnected: false};
      observers.push(this.observer);
    }

    observe() {}
    disconnect = vi.fn(() => {
      this.observer.disconnected = true;
      disconnect();
    });
  }

  vi.stubGlobal('ResizeObserver', ResizeObserverMock);
  return {
    disconnect,
    get observerCount() {
      return observers.length;
    },
    flush(target: Element) {
      const observer = observers[0];
      if(observer && !observer.disconnected) {
        observer.callback([{target} as ResizeObserverEntry], {} as ResizeObserver);
      }
    },
    flushAll(target: Element) {
      observers.forEach((observer) => {
        if(!observer.disconnected) {
          observer.callback([{target} as ResizeObserverEntry], {} as ResizeObserver);
        }
      });
    }
  };
}

function makeScrollRect(top: number, bottom: number): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    right: 200,
    bottom,
    left: 0,
    width: 200,
    height: bottom - top,
    toJSON: () => ({})
  } as DOMRect;
}

function makeScrollRestoreHarness() {
  const chatInnerMiddlewareHelper = getMiddleware();
  const scrollContainer = document.createElement('div');
  const chatInner = document.createElement('div');
  const bubble = document.createElement('div');
  bubble.classList.add('bubble');
  chatInner.append(bubble);
  scrollContainer.append(chatInner);
  document.body.append(scrollContainer);

  const initialScrollTop = 100;
  let scrollTop = initialScrollTop;
  let scrollHeight = 1000;
  let layoutDirty = false;
  let bubblePosition = {top: 120, bottom: 160};
  const requireCleanLayout = () => {
    if(layoutDirty) throw new Error('layout read before ResizeObserver delivery');
  };
  bubble.getBoundingClientRect = () => {
    requireCleanLayout();
    const scrollDelta = scrollTop - initialScrollTop;
    return makeScrollRect(bubblePosition.top - scrollDelta, bubblePosition.bottom - scrollDelta);
  };
  scrollContainer.getBoundingClientRect = () => {
    requireCleanLayout();
    return makeScrollRect(100, 300);
  };
  Object.defineProperties(scrollContainer, {
    scrollTop: {
      get() {
        requireCleanLayout();
        return scrollTop;
      },
      set(value: number) {
        requireCleanLayout();
        scrollTop = value;
      }
    },
    scrollHeight: {
      get() {
        requireCleanLayout();
        return scrollHeight;
      }
    },
    clientHeight: {
      get() {
        requireCleanLayout();
        return 200;
      }
    }
  });

  const scrollable = {
    container: scrollContainer,
    get scrollPosition() {
      return scrollContainer.scrollTop;
    },
    get scrollSize() {
      return scrollContainer.scrollHeight;
    },
    get clientSize() {
      return scrollContainer.clientHeight;
    },
    onSizeChange: vi.fn(),
    setScrollPositionSilently(value: number) {
      scrollContainer.scrollTop = value;
    }
  };
  const restore = vi.fn();
  const createScrollSaver = vi.fn(() => {
    const scrollSaver = new ScrollSaver(scrollable as any, '.bubble', true);
    const restoreOriginal = scrollSaver.restore.bind(scrollSaver);
    vi.spyOn(scrollSaver, 'restore').mockImplementation((useReflow) => {
      restore(useReflow);
      restoreOriginal(useReflow);
    });
    return scrollSaver;
  });
  const onRenderScrollSet = vi.fn();
  const log = Object.assign(vi.fn(), {bindPrefix: vi.fn(() => vi.fn())});
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    chatInner,
    chatInnerMiddlewareHelper,
    log,
    createScrollSaver,
    onRenderScrollSet
  }) as any;

  return {
    harness,
    chatInnerMiddlewareHelper,
    scrollContainer,
    bubble,
    restore,
    onRenderScrollSet,
    createScrollSaver,
    prependBubble(position: {top: number, bottom: number}) {
      const prepended = document.createElement('div');
      prepended.classList.add('bubble');
      prepended.getBoundingClientRect = () => makeScrollRect(position.top, position.bottom);
      chatInner.prepend(prepended);
    },
    setBubblePosition(position: {top: number, bottom: number}) {
      bubblePosition = position;
    },
    setScrollHeight(value: number) {
      scrollHeight = value;
    },
    setLayoutDirty(value: boolean) {
      layoutDirty = value;
    },
    getScrollTop() {
      return scrollTop;
    }
  };
}

function expectRetainedLinkEventsAllowed(...anchors: HTMLAnchorElement[]) {
  for(const anchor of anchors) {
    for(const type of ['click', 'auxclick', 'contextmenu', 'dragstart']) {
      const event = makeTargetedEvent(type, anchor);
      expect(cancelPendingHiddenLinksEvent(event)).toBe(false);
      expect(event.defaultPrevented).toBe(false);
    }
  }
}

test('keeps an old Solid bubble alive until the queued replacement is ejected', async() => {
  const chatInner = document.createElement('div');
  const oldBubble = document.createElement('div');
  const oldHost = document.createElement('div');
  const oldMiddlewareHelper = getMiddleware();
  oldBubble.middlewareHelper = oldMiddlewareHelper;
  oldBubble.append(oldHost);
  chatInner.append(oldBubble);
  document.body.append(chatInner);

  const disposeOld = render(() => <span data-old-text="">old streamed text</span>, oldHost);
  oldMiddlewareHelper.onDestroy(disposeOld);
  const stableTextRoot = oldHost.firstElementChild;

  const renderMiddlewareHelper = getMiddleware();
  const chatDestroyMiddlewareHelper = getMiddleware();
  const chatInnerMiddlewareHelper = chatDestroyMiddlewareHelper.get().create();
  const bubbles: Record<string, HTMLElement> = {};
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    renderingMessages: new Set<string>(),
    bubbles,
    skippedMids: new Set<string>(),
    bubblesToReplace: new Map<HTMLElement, HTMLElement>(),
    hiddenLinksPendingBubbles: new Set<HTMLElement>(),
    bubbleGroups: {changeBubbleByBubble: vi.fn(), getItemByBubble: vi.fn()},
    chat: {isBotforum: false, peerId},
    chatInner,
    chatInnerMiddlewareHelper,
    managers: {},
    getMiddleware: () => renderMiddlewareHelper.get(),
    getBubble: (fullMid: string) => bubbles[fullMid],
    makeFullMid: () => '10_100',
    renderMessage: vi.fn(({bubble, message, reverse}) => Promise.resolve({
      bubble,
      message,
      reverse,
      promises: []
    })),
    renderMessagesQueue: vi.fn(),
    log: {error: vi.fn()}
  }) as any;

  await harness.safeRenderMessage({message: message(), bubble: oldBubble});

  expect(oldBubble.isConnected).toBe(true);
  expect(oldHost.firstElementChild).toBe(stableTextRoot);
  expect(oldHost.textContent).toBe('old streamed text');
  const replacementBubble = bubbles['10_100'];
  expect(harness.bubblesToReplace.get(replacementBubble).source).toBe(oldBubble);

  harness.commitBubbleReplacements(new Set([replacementBubble]), undefined, []);

  expect(oldBubble.isConnected).toBe(false);
  expect(oldHost.childNodes).toHaveLength(0);
  renderMiddlewareHelper.destroy();
  chatDestroyMiddlewareHelper.destroy();
});

test('propagates a requested history render failure after discarding its bubble', async() => {
  const failure = new Error('message render failed');
  const renderMiddlewareHelper = getMiddleware();
  const chatDestroyMiddlewareHelper = getMiddleware();
  const bubbles: Record<string, HTMLElement> = {};
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    renderingMessages: new Set<string>(),
    bubbles,
    skippedMids: new Set<string>(),
    bubblesToReplace: new Map(),
    hiddenLinksPendingBubbles: new Set<HTMLElement>(),
    bubbleGroups: {changeBubbleByBubble: vi.fn()},
    chat: {isBotforum: false, peerId},
    chatInner: document.createElement('div'),
    chatInnerMiddlewareHelper: chatDestroyMiddlewareHelper.get().create(),
    getMiddleware: () => renderMiddlewareHelper.get(),
    getBubble: (fullMid: string) => bubbles[fullMid],
    makeFullMid: () => '10_100',
    renderMessage: vi.fn(() => Promise.reject(failure)),
    renderMessagesQueue: vi.fn(),
    reconcilePendingStreamedMessageUpdate: vi.fn(),
    log: {error: vi.fn()}
  }) as any;

  await expect(harness.safeRenderMessage({message: message(), propagateFailure: true})).rejects.toBe(failure);
  expect(bubbles['10_100']).toBeUndefined();
  expect(harness.renderingMessages.has('10_100')).toBe(false);
  renderMiddlewareHelper.destroy();
  chatDestroyMiddlewareHelper.destroy();
});

test.each(['rejected', 'cancelled'] as const)(
  'destroys an unmounted bubble child and rolls back a %s render',
  async(outcome) => {
    const chatInner = document.createElement('div');
    const oldBubble = document.createElement('div');
    const bubbles: Record<string, HTMLElement> = {'10_100': oldBubble};
    const realMiddlewareHelper = getMiddleware();
    const chatDestroyMiddlewareHelper = getMiddleware();
    const chatInnerMiddlewareHelper = chatDestroyMiddlewareHelper.get().create();
    const disposed = vi.fn();
    let renderedBubble: HTMLElement;
    let resolveRender: () => void;
    let queuedRender: Promise<unknown>;
    chatInner.append(oldBubble);
    document.body.append(chatInner);

    const bubbleGroups = {changeBubbleByBubble: vi.fn()};
    const harness = Object.assign(Object.create(ChatBubbles.prototype), {
      renderingMessages: new Set<string>(),
      bubbles,
      skippedMids: new Set<string>(),
      bubblesToReplace: new Map<HTMLElement, HTMLElement>(),
      hiddenLinksPendingBubbles: new Set<HTMLElement>(),
      bubbleGroups,
      chat: {isBotforum: false, peerId},
      chatInner,
      chatInnerMiddlewareHelper,
      managers: {},
      getMiddleware: () => realMiddlewareHelper.get(),
      getBubble: (fullMid: string) => bubbles[fullMid],
      makeFullMid: () => '10_100',
      renderMessage: vi.fn(({bubble, message, reverse}) => {
        renderedBubble = bubble;
        bubble.middlewareHelper.onDestroy(disposed);
        if(outcome === 'rejected') return Promise.reject(new Error('render failed'));
        return new Promise<void>((resolve) => resolveRender = resolve).then(() => ({
          bubble,
          message,
          reverse,
          promises: [] as Promise<unknown>[]
        }));
      }),
      renderMessagesQueue: vi.fn((promise) => queuedRender = promise),
      log: {error: vi.fn()}
    }) as any;

    const safeRenderPromise = harness.safeRenderMessage({message: message(), bubble: oldBubble});
    if(outcome === 'cancelled') {
      realMiddlewareHelper.clean();
      expect(disposed).toHaveBeenCalledOnce();
      resolveRender();
    }
    await safeRenderPromise;

    expect(await queuedRender).toBeUndefined();
    expect(renderedBubble.isConnected).toBe(false);
    expect(disposed).toHaveBeenCalledOnce();
    expect(bubbles['10_100']).toBe(oldBubble);
    expect(harness.skippedMids.has('10_100')).toBe(false);
    expect(harness.bubblesToReplace.size).toBe(0);
    expect(bubbleGroups.changeBubbleByBubble).toHaveBeenLastCalledWith(renderedBubble, oldBubble);

    realMiddlewareHelper.destroy();
    chatDestroyMiddlewareHelper.destroy();
  }
);

test.each(['resolved', 'rejected'] as const)(
  'keeps the ultimate visible source across a chained replacement that is %s',
  async(outcome) => {
    const fullMid = '10_100';
    const firstMessage = message();
    const latestMessage = {...message(), date: 172_801, fromId: 20 as PeerId};
    const chatInner = document.createElement('div');
    const oldBubble = document.createElement('div');
    const oldMiddlewareHelper = getMiddleware();
    const oldDisposed = vi.fn();
    const oldText = document.createElement('span');
    oldText.textContent = 'visible source';
    oldBubble.dataset.peerId = '' + peerId;
    oldBubble.dataset.mid = '100';
    oldBubble.middlewareHelper = oldMiddlewareHelper;
    oldMiddlewareHelper.onDestroy(oldDisposed);
    oldBubble.append(oldText);
    chatInner.append(oldBubble);
    document.body.append(chatInner);

    const realMiddlewareHelper = getMiddleware();
    const chatDestroyMiddlewareHelper = getMiddleware();
    const chatInnerMiddlewareHelper = chatDestroyMiddlewareHelper.get().create();
    const bubbles: Record<string, HTMLElement> = {[fullMid]: oldBubble};
    const candidates: HTMLElement[] = [];
    const candidateDisposed = [vi.fn(), vi.fn()];
    const group = {items: [] as unknown[], mount: vi.fn()};
    const item: {bubble: HTMLElement, group: typeof group, mounted: boolean} = {
      bubble: oldBubble,
      group,
      mounted: true
    };
    const batchGroups: typeof group[] = [];
    const repositionMessageBubble = vi.fn((_bubble: HTMLElement, nextMessage: Message.message, mount?: boolean) => {
      expect(mount).toBe(outcome === 'resolved' ? false : undefined);
      expect(nextMessage).toBe(latestMessage);
      item.group = group;
      item.mounted = false;
      return [group];
    });
    const bubbleGroups = {
      changeBubbleByBubble: vi.fn((from: HTMLElement, to: HTMLElement) => {
        if(item.bubble === from) item.bubble = to;
      }),
      getItemByBubble: (bubble: HTMLElement) => item.bubble === bubble ? item : undefined
    };
    let attempt = 0;
    const harness = Object.assign(Object.create(ChatBubbles.prototype), {
      renderingMessages: new Set<string>(),
      bubbles,
      skippedMids: new Set<string>(),
      bubblesToReplace: new Map(),
      hiddenLinksPendingBubbles: new Set<HTMLElement>(),
      bubbleGroups,
      chat: {isBotforum: false, peerId},
      chatInner,
      chatInnerMiddlewareHelper,
      managers: {},
      getMiddleware: () => realMiddlewareHelper.get(),
      getBubble: (currentFullMid: string) => bubbles[currentFullMid],
      makeFullMid: () => fullMid,
      renderMessage: vi.fn(({bubble, message, reverse}) => {
        const index = attempt++;
        candidates.push(bubble);
        bubble.middlewareHelper.onDestroy(candidateDisposed[index]);
        if(index === 1 && outcome === 'rejected') {
          return Promise.reject(new Error('latest replacement failed'));
        }
        return Promise.resolve({bubble, message, reverse, promises: [] as Promise<unknown>[]});
      }),
      renderMessagesQueue: vi.fn(),
      reconcilePendingStreamedMessageUpdate: vi.fn(),
      createScrollSaver: () => ({save: vi.fn(), restore: vi.fn()}),
      repositionMessageBubble,
      updateSolidMessageBodyIdentity: vi.fn(),
      log: {error: vi.fn()}
    }) as any;

    const firstResult = await harness.safeRenderMessage({message: firstMessage, bubble: oldBubble});
    const firstCandidate = firstResult.bubble as HTMLElement;
    harness.bubblesToReplace.get(firstCandidate).regroupMessage = firstMessage;

    const latestResult = await harness.safeRenderMessage({message: latestMessage, bubble: firstCandidate});
    const latestCandidate = candidates[1];

    expect(candidateDisposed[0]).toHaveBeenCalledOnce();
    expect(oldBubble.isConnected).toBe(true);
    expect(oldText.isConnected).toBe(true);
    expect(harness.bubblesToReplace.has(firstCandidate)).toBe(false);

    // A stale earlier batch must not commit the source on behalf of the newer candidate.
    harness.commitBubbleReplacements(new Set([firstCandidate]), undefined, batchGroups);
    expect(oldBubble.isConnected).toBe(true);
    expect(oldDisposed).not.toHaveBeenCalled();

    if(outcome === 'rejected') {
      expect(latestResult).toBeUndefined();
      expect(bubbles[fullMid]).toBe(oldBubble);
      expect(item.bubble).toBe(oldBubble);
      expect(latestCandidate.isConnected).toBe(false);
      expect(candidateDisposed[1]).toHaveBeenCalledOnce();
      expect(harness.bubblesToReplace.size).toBe(0);
      expect(repositionMessageBubble).toHaveBeenCalledOnce();
      expect(harness.updateSolidMessageBodyIdentity).toHaveBeenCalledWith(
        oldBubble,
        latestMessage,
        100,
        true
      );
      ejectBubble(oldBubble);
    } else {
      expect(latestResult.bubble).toBe(latestCandidate);
      const transaction = harness.bubblesToReplace.get(latestCandidate);
      expect(transaction.source).toBe(oldBubble);
      expect(transaction.regroupMessage).toBe(latestMessage);

      harness.commitBubbleReplacements(new Set([latestCandidate]), undefined, batchGroups);
      expect(oldBubble.isConnected).toBe(false);
      expect(oldDisposed).toHaveBeenCalledOnce();
      expect(repositionMessageBubble).toHaveBeenCalledOnce();
      expect(batchGroups).toEqual([group]);
      expect(harness.bubblesToReplace.size).toBe(0);
      latestCandidate.remove();
      latestCandidate.middlewareHelper.destroy();
    }

    realMiddlewareHelper.destroy();
    chatDestroyMiddlewareHelper.destroy();
    expect(oldDisposed).toHaveBeenCalledOnce();
    expect(candidateDisposed[0]).toHaveBeenCalledOnce();
    expect(candidateDisposed[1]).toHaveBeenCalledOnce();
  }
);

test.each(['resolved', 'rejected'] as const)(
  'tears down the visible source and staging candidate when a replacement is deleted then %s',
  async(outcome) => {
    const fullMid = '10_100';
    const chatInner = document.createElement('div');
    const oldBubble = document.createElement('div');
    const oldMiddlewareHelper = getMiddleware();
    const oldDisposed = vi.fn();
    oldBubble.dataset.peerId = '' + peerId;
    oldBubble.dataset.mid = '100';
    oldBubble.middlewareHelper = oldMiddlewareHelper;
    oldMiddlewareHelper.onDestroy(oldDisposed);
    chatInner.append(oldBubble);
    document.body.append(chatInner);

    const realMiddlewareHelper = getMiddleware();
    const chatDestroyMiddlewareHelper = getMiddleware();
    const chatInnerMiddlewareHelper = chatDestroyMiddlewareHelper.get().create();
    const bubbles: Record<string, HTMLElement> = {[fullMid]: oldBubble};
    const candidateDisposed = vi.fn();
    let candidate: HTMLElement;
    let resolveRender: (value: unknown) => void;
    let rejectRender: (error: Error) => void;
    let itemBubble: HTMLElement = oldBubble;
    const bubbleGroups = {
      changeBubbleByBubble: vi.fn((from: HTMLElement, to: HTMLElement) => {
        if(itemBubble === from) itemBubble = to;
      }),
      removeAndUnmountBubble: vi.fn((bubble: HTMLElement) => {
        if(itemBubble === bubble) itemBubble = undefined;
        bubble.remove();
      })
    };
    const harness = Object.assign(Object.create(ChatBubbles.prototype), {
      renderingMessages: new Set<string>(),
      bubbles,
      skippedMids: new Set<string>(),
      bubblesToReplace: new Map(),
      hiddenLinksPendingBubbles: new Set<HTMLElement>(),
      bubbleGroups,
      chat: {isBotforum: false, peerId},
      chatInner,
      chatInnerMiddlewareHelper,
      managers: {},
      observer: undefined,
      firstUnreadBubble: undefined,
      getMiddleware: () => realMiddlewareHelper.get(),
      getBubble: (currentFullMid: string) => bubbles[currentFullMid],
      makeFullMid: () => fullMid,
      renderMessage: vi.fn(({bubble, message, reverse}) => {
        candidate = bubble;
        bubble.middlewareHelper.onDestroy(candidateDisposed);
        return new Promise((resolve, reject) => {
          resolveRender = () => resolve({bubble, message, reverse, promises: [] as Promise<unknown>[]});
          rejectRender = reject;
        });
      }),
      renderMessagesQueue: vi.fn(),
      reconcilePendingStreamedMessageUpdate: vi.fn(),
      log: {error: vi.fn()}
    }) as any;

    const renderPromise = harness.safeRenderMessage({message: message(), bubble: oldBubble});
    harness.destroyBubble(candidate, false, fullMid);

    expect(bubbles[fullMid]).toBeUndefined();
    expect(harness.bubblesToReplace.size).toBe(0);
    expect(oldBubble.isConnected).toBe(false);
    expect(candidate.isConnected).toBe(false);
    expect(oldDisposed).toHaveBeenCalledOnce();
    expect(candidateDisposed).toHaveBeenCalledOnce();
    expect(itemBubble).toBeUndefined();

    if(outcome === 'resolved') resolveRender(undefined);
    else rejectRender(new Error('late deleted render failure'));
    await renderPromise;

    expect(bubbles[fullMid]).toBeUndefined();
    expect(oldDisposed).toHaveBeenCalledOnce();
    expect(candidateDisposed).toHaveBeenCalledOnce();
    expect(harness.bubblesToReplace.size).toBe(0);

    realMiddlewareHelper.destroy();
    chatDestroyMiddlewareHelper.destroy();
    expect(oldDisposed).toHaveBeenCalledOnce();
    expect(candidateDisposed).toHaveBeenCalledOnce();
  }
);

test.each([
  {name: 'direct candidate ownership', renderFinalIdentity: false},
  {name: 'structural final with a visible temp-id source', renderFinalIdentity: true}
])('rekeys the live source across $name when cancelled staging later rejects', async({renderFinalIdentity}) => {
  const tempId = 99;
  const tempFullMid = '10_99';
  const finalFullMid = '10_100';
  const tempMessage = {
    ...message(),
    id: tempId,
    mid: tempId
  };
  const chatInner = document.createElement('div');
  const oldBubble = document.createElement('div');
  const oldMiddlewareHelper = getMiddleware();
  const oldDisposed = vi.fn();
  const oldControllerNode = document.createElement('span');
  oldControllerNode.textContent = 'rendered by the live controller';
  oldBubble.dataset.peerId = '' + peerId;
  oldBubble.dataset.mid = '' + tempId;
  oldBubble.middlewareHelper = oldMiddlewareHelper;
  oldMiddlewareHelper.onDestroy(oldDisposed);
  oldBubble.append(oldControllerNode);
  chatInner.append(oldBubble);
  document.body.append(chatInner);

  const realMiddlewareHelper = getMiddleware();
  const chatDestroyMiddlewareHelper = getMiddleware();
  const chatInnerMiddlewareHelper = chatDestroyMiddlewareHelper.get().create();
  const candidateDisposed = vi.fn();
  const bubbles: Record<string, HTMLElement> = {[tempFullMid]: oldBubble};
  const serverMessage = message();
  let itemBubble: HTMLElement = oldBubble;
  let candidate: HTMLElement;
  let rejectRender: (error: Error) => void;
  let queuedRender: Promise<unknown>;
  const bubbleGroups = {
    getItemByBubble: (): undefined => undefined,
    changeBubbleByBubble: vi.fn((from: HTMLElement, to: HTMLElement) => {
      if(itemBubble === from) itemBubble = to;
    })
  };
  const scrollSaver = {save: vi.fn(), restore: vi.fn()};
  const repositionMessageBubble = vi.fn();
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    renderingMessages: new Set<string>(),
    bubbles,
    skippedMids: new Set<string>(),
    bubblesToReplace: new Map<HTMLElement, HTMLElement>(),
    hiddenLinksPendingBubbles: new Set<HTMLElement>(),
    bubbleGroups,
    chat: {isBotforum: false, peerId},
    chatInner,
    chatInnerMiddlewareHelper,
    managers: {},
    getMiddleware: () => realMiddlewareHelper.get(),
    getBubble: (fullMid: string) => bubbles[fullMid],
    makeFullMid: (currentMessage: Message.message) => `10_${currentMessage.mid}`,
    renderMessage: vi.fn(({bubble}) => {
      candidate = bubble;
      bubble.middlewareHelper.onDestroy(candidateDisposed);
      return new Promise((_, reject) => rejectRender = reject);
    }),
    renderMessagesQueue: vi.fn((promise) => queuedRender = promise),
    reconcilePendingStreamedMessageUpdate: vi.fn(),
    createScrollSaver: () => scrollSaver,
    repositionMessageBubble,
    updateSolidMessageBodyIdentity: vi.fn((bubble: HTMLElement, nextMessage: Message.message) => {
      expect(bubble).toBe(oldBubble);
      oldControllerNode.dataset.mid = '' + nextMessage.mid;
    }),
    log: {error: vi.fn()}
  }) as any;

  const renderPromise = harness.safeRenderMessage({
    message: renderFinalIdentity ? message() : tempMessage,
    bubble: oldBubble
  });
  expect(itemBubble).toBe(candidate);
  if(renderFinalIdentity) {
    expect(bubbles[tempFullMid]).toBe(oldBubble);
    expect(bubbles[finalFullMid]).toBe(candidate);
  } else {
    expect(bubbles[tempFullMid]).toBe(candidate);
  }

  // This is the synchronous ownership transfer performed by the real message_sent listener while
  // the replacement still awaits render work: cancel staging first, then rekey the returned live
  // source and its Solid controller.
  const replacement = harness.cancelPendingBubbleReplacement(
    renderFinalIdentity ? bubbles[tempFullMid] : candidate
  );
  const liveBubble = replacement.bubble;
  expect(replacement.cancelled).toBe(true);
  expect(liveBubble).toBe(oldBubble);
  delete bubbles[tempFullMid];
  bubbles[finalFullMid] = liveBubble;
  liveBubble.dataset.mid = '100';
  if(replacement.cancelled) {
    liveBubble.dataset.timestamp = '' + serverMessage.date;
    harness.updateGroupedMessage(liveBubble, serverMessage, {regroup: true});
  }
  harness.updateSolidMessageBodyIdentity(liveBubble, serverMessage, tempId);
  rejectRender(new Error('late replacement failure'));
  await renderPromise;

  expect(await queuedRender).toBeUndefined();
  expect(bubbles[tempFullMid]).toBeUndefined();
  expect(bubbles[finalFullMid]).toBe(oldBubble);
  expect(itemBubble).toBe(oldBubble);
  expect(oldBubble.isConnected).toBe(true);
  expect(oldControllerNode.isConnected).toBe(true);
  expect(oldControllerNode.dataset.mid).toBe('100');
  expect(oldBubble.dataset.timestamp).toBe('1');
  expect(oldDisposed).not.toHaveBeenCalled();
  expect(candidate.isConnected).toBe(false);
  expect(candidateDisposed).toHaveBeenCalledOnce();
  expect(repositionMessageBubble).toHaveBeenCalledOnce();
  expect(repositionMessageBubble).toHaveBeenCalledWith(oldBubble, serverMessage);
  expect(scrollSaver.save).toHaveBeenCalledOnce();
  expect(scrollSaver.restore).toHaveBeenCalledOnce();
  expect(harness.bubblesToReplace.size).toBe(0);
  expect(bubbleGroups.changeBubbleByBubble).toHaveBeenCalledTimes(2);
  expect(bubbleGroups.changeBubbleByBubble).toHaveBeenLastCalledWith(candidate, oldBubble);

  ejectBubble(oldBubble);
  realMiddlewareHelper.destroy();
  chatDestroyMiddlewareHelper.destroy();
});

test('fully regroups the live source when message_sent cancels a structural candidate before it settles', () => {
  const tempFullMid = '10_99';
  const finalFullMid = '10_100';
  const finalMessage = {...message(), date: 172_801, fromId: 20 as PeerId};
  const oldBubble = document.createElement('div');
  const candidate = document.createElement('div');
  const oldMiddlewareHelper = getMiddleware();
  const candidateMiddlewareHelper = getMiddleware();
  const candidateDisposed = vi.fn();
  oldBubble.dataset.peerId = candidate.dataset.peerId = '' + peerId;
  oldBubble.dataset.mid = '99';
  candidate.dataset.mid = '100';
  oldBubble.middlewareHelper = oldMiddlewareHelper;
  candidate.middlewareHelper = candidateMiddlewareHelper;
  candidateMiddlewareHelper.onDestroy(candidateDisposed);
  document.body.append(oldBubble);

  const bubbles: Record<string, HTMLElement> = {
    [tempFullMid]: oldBubble,
    [finalFullMid]: candidate
  };
  let itemBubble: HTMLElement = candidate;
  const bubbleGroups = {
    getItemByBubble: (): undefined => undefined,
    changeBubbleByBubble: vi.fn((from: HTMLElement, to: HTMLElement) => {
      if(itemBubble === from) itemBubble = to;
    })
  };
  const scrollSaver = {save: vi.fn(), restore: vi.fn()};
  const groupMetadata = {timestamp: 1, fromId: peerId, message: undefined as Message.message};
  const repositionMessageBubble = vi.fn((_bubble: HTMLElement, nextMessage: Message.message) => {
    groupMetadata.timestamp = nextMessage.date;
    groupMetadata.fromId = nextMessage.fromId;
    groupMetadata.message = nextMessage;
  });
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    bubbles,
    skippedMids: new Set<string>(),
    bubblesToReplace: new Map([[candidate, {
      source: oldBubble,
      fullMid: finalFullMid,
      rollbackFullMidBubble: undefined,
      previousFullMidSkipped: false
    }]]),
    hiddenLinksPendingBubbles: new Set<HTMLElement>(),
    bubbleGroups,
    getBubble: (fullMid: string) => bubbles[fullMid],
    createScrollSaver: () => scrollSaver,
    repositionMessageBubble
  }) as any;

  const replacement = harness.cancelPendingBubbleReplacement(bubbles[tempFullMid]);
  const liveBubble = replacement.bubble;
  delete bubbles[tempFullMid];
  bubbles[finalFullMid] = liveBubble;
  liveBubble.dataset.mid = '100';
  if(replacement.cancelled) {
    liveBubble.dataset.timestamp = '' + finalMessage.date;
    harness.updateGroupedMessage(liveBubble, finalMessage, {regroup: true});
  }

  expect(replacement.cancelled).toBe(true);
  expect(liveBubble).toBe(oldBubble);
  expect(bubbles[tempFullMid]).toBeUndefined();
  expect(bubbles[finalFullMid]).toBe(oldBubble);
  expect(itemBubble).toBe(oldBubble);
  expect(oldBubble.isConnected).toBe(true);
  expect(candidate.isConnected).toBe(false);
  expect(candidateDisposed).toHaveBeenCalledOnce();
  expect(repositionMessageBubble).toHaveBeenCalledOnce();
  expect(repositionMessageBubble).toHaveBeenCalledWith(oldBubble, finalMessage);
  expect(groupMetadata).toEqual({
    timestamp: finalMessage.date,
    fromId: finalMessage.fromId,
    message: finalMessage
  });
  expect(oldBubble.dataset.timestamp).toBe('172801');
  expect(scrollSaver.save).toHaveBeenCalledOnce();
  expect(scrollSaver.restore).toHaveBeenCalledOnce();
  expect(harness.bubblesToReplace.size).toBe(0);

  ejectBubble(oldBubble);
});

test('preserves an unsupported source shell and retries it after a cancelled replacement batch', async() => {
  const tempId = 99;
  const fullMid = '10_100';
  const finalMessage = {
    ...message(),
    reply_markup: {_: 'replyInlineMarkup', pFlags: {}, rows: []}
  } as Message.message;
  const bubble = document.createElement('div');
  bubble.dataset.peerId = '' + peerId;
  bubble.dataset.mid = '' + finalMessage.mid;
  const oldStructure = {kind: 'streaming-shell'};
  const entry = {
    bubble,
    controller: {update: vi.fn()},
    message: {...streamedMessage('draft'), mid: tempId},
    revision: 1,
    structure: oldStructure,
    ownsTime: false,
    refreshPolicy: vi.fn()
  };
  const entries = new Map([[tempId, entry]]);
  let resolveBatch: () => void;
  const queuePromise = new Promise<void>((resolve) => resolveBatch = resolve);
  const middlewareHelper = getMiddleware();
  const safeRenderMessage = vi.fn();
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    bubbles: {[fullMid]: bubble},
    solidMessageBodies: new Map([[bubble, entries]]),
    batchProcessor: {queuePromise},
    chat: {getMessageByPeer: () => finalMessage},
    getMiddleware: () => middlewareHelper.get(),
    getBubble: (currentFullMid: string) => currentFullMid === fullMid ? bubble : undefined,
    modifyBubble: (callback: () => void) => callback(),
    updateSolidMessageBodyContext: vi.fn(),
    safeRenderMessage
  }) as any;

  harness.updateSolidMessageBodyIdentity(bubble, finalMessage, tempId, true);
  harness.retryCancelledBubbleReplacement(bubble, finalMessage, fullMid);

  expect(entry.structure).toBe(oldStructure);
  expect(entries.get(tempId)).toBeUndefined();
  expect(entries.get(finalMessage.mid)).toBe(entry);
  expect(safeRenderMessage).not.toHaveBeenCalled();

  resolveBatch();
  await queuePromise;
  await Promise.resolve();
  expect(safeRenderMessage).toHaveBeenCalledOnce();
  expect(safeRenderMessage).toHaveBeenCalledWith({
    message: finalMessage,
    bubble,
    reverse: true
  });

  middlewareHelper.destroy();
});

test('finalizes and retries a structurally changed streamed message after replacement rejects', async() => {
  const tempId = 99;
  const tempFullMid = '10_99';
  const finalFullMid = '10_100';
  const tempMessage = {
    ...streamedMessage('draft'),
    id: tempId,
    mid: tempId
  };
  const finalMessage = message();
  const chatInner = document.createElement('div');
  const oldBubble = document.createElement('div');
  oldBubble.dataset.peerId = '' + peerId;
  oldBubble.dataset.mid = '' + tempId;
  chatInner.append(oldBubble);
  document.body.append(chatInner);

  const realMiddlewareHelper = getMiddleware();
  const chatDestroyMiddlewareHelper = getMiddleware();
  const chatInnerMiddlewareHelper = chatDestroyMiddlewareHelper.get().create();
  oldBubble.middlewareHelper = chatInnerMiddlewareHelper.get().create();
  const oldStructure = {kind: 'streaming-shell'};
  let snapshot: {
    sourceRevision: number,
    phase: 'streaming' | 'finalizing',
    message: Message.message
  } = {
    sourceRevision: 1,
    phase: 'streaming',
    message: tempMessage
  };
  const controller = {
    getSnapshot: vi.fn(() => snapshot),
    finalize: vi.fn((nextMessage: Message.message, sourceRevision: number) => {
      snapshot = {
        sourceRevision,
        phase: 'finalizing',
        message: nextMessage
      };
      return true;
    })
  };
  const entry = {
    bubble: oldBubble,
    controller,
    message: tempMessage,
    revision: 1,
    structure: oldStructure,
    ownsTime: false,
    refreshPolicy: vi.fn()
  };
  const entries = new Map([[tempId, entry]]);
  const bubbles: Record<string, HTMLElement> = {[tempFullMid]: oldBubble};
  let renderAttempt = 0;
  const renderMessage = vi.fn(() => {
    ++renderAttempt;
    if(renderAttempt === 1) {
      expect(bubbles[tempFullMid]).toBe(oldBubble);
      expect(bubbles[finalFullMid]).not.toBe(oldBubble);
      expect(oldBubble.dataset.mid).toBe('99');
      expect(entries.get(tempId)).toBe(entry);
    } else {
      expect(bubbles[tempFullMid]).toBeUndefined();
      expect(bubbles[finalFullMid]).not.toBe(oldBubble);
      expect(oldBubble.dataset.mid).toBe('100');
      expect(entries.get(finalMessage.mid)).toBe(entry);
      expect(controller.getSnapshot().phase).toBe('finalizing');
    }
    return Promise.reject(new Error('structural render failed'));
  });
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    renderingMessages: new Set<string>(),
    bubbles,
    skippedMids: new Set<string>(),
    bubblesToReplace: new Map<HTMLElement, HTMLElement>(),
    hiddenLinksPendingBubbles: new Set<HTMLElement>(),
    bubbleGroups: {changeBubbleByBubble: vi.fn()},
    solidMessageBodies: new Map([[oldBubble, entries]]),
    contexts: new Map(),
    observer: undefined,
    chat: {isBotforum: false, peerId},
    chatInner,
    chatInnerMiddlewareHelper,
    managers: {},
    getMiddleware: () => realMiddlewareHelper.get(),
    getBubble: (fullMid: string) => bubbles[fullMid],
    makeFullMid: () => finalFullMid,
    renderMessage,
    renderMessagesQueue: vi.fn((promise: Promise<unknown>) => void promise),
    reconcilePendingStreamedMessageUpdate: vi.fn(),
    createScrollSaver: () => ({save: vi.fn(), restore: vi.fn()}),
    repositionMessageBubble: vi.fn(),
    updateSolidMessageBodyContext: vi.fn(),
    modifyBubble: (callback: () => void) => callback(),
    log: {error: vi.fn()}
  }) as any;
  const commitFinalTypingMessage = harness.commitFinalTypingMessage.bind(harness);
  harness.commitFinalTypingMessage = vi.fn((...args: unknown[]) => {
    expect(bubbles[tempFullMid]).toBe(oldBubble);
    expect(bubbles[finalFullMid]).toBeUndefined();
    expect(oldBubble.dataset.mid).toBe('99');
    expect(entries.get(tempId)).toBe(entry);
    return commitFinalTypingMessage(...args);
  });

  expect(harness.finalizeTypingMessage(finalMessage, tempId)).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(renderMessage).toHaveBeenCalledTimes(2);
  expect(harness.commitFinalTypingMessage).toHaveBeenCalledOnce();
  expect(bubbles[tempFullMid]).toBeUndefined();
  expect(bubbles[finalFullMid]).toBe(oldBubble);
  expect(harness.skippedMids.has(finalFullMid)).toBe(false);
  expect(entries.get(tempId)).toBeUndefined();
  expect(entries.get(finalMessage.mid)).toBe(entry);
  expect(oldBubble.dataset.mid).toBe('100');
  expect(entry.structure).toBe(oldStructure);
  expect(controller.getSnapshot().phase).toBe('finalizing');
  expect(controller.finalize).toHaveBeenCalledOnce();

  realMiddlewareHelper.destroy();
  chatDestroyMiddlewareHelper.destroy();
});

test('commits final group identity before a structural replacement is mounted', async() => {
  const tempId = 99;
  const tempFullMid = '10_99';
  const finalFullMid = '10_100';
  const tempMessage = {
    ...streamedMessage('draft'),
    id: tempId,
    mid: tempId
  };
  const finalMessage = {
    ...message(),
    date: 172_801
  };
  const oldBubble = document.createElement('div');
  const newBubble = document.createElement('div');
  oldBubble.dataset.peerId = newBubble.dataset.peerId = '' + peerId;
  oldBubble.dataset.mid = '' + tempId;
  newBubble.dataset.mid = '' + finalMessage.mid;
  document.body.append(oldBubble);

  const middlewareHelper = getMiddleware();
  oldBubble.middlewareHelper = middlewareHelper.get().create();
  newBubble.middlewareHelper = middlewareHelper.get().create();
  let snapshot: {
    sourceRevision: number,
    phase: 'streaming' | 'finalizing',
    message: Message.message
  } = {
    sourceRevision: 1,
    phase: 'streaming',
    message: tempMessage
  };
  const controller = {
    getSnapshot: () => snapshot,
    finalize: (nextMessage: Message.message, sourceRevision: number) => {
      snapshot = {sourceRevision, phase: 'finalizing', message: nextMessage};
      return true;
    }
  };
  const entry = {
    bubble: oldBubble,
    controller,
    message: tempMessage,
    revision: 1,
    structure: {kind: 'streaming-shell'},
    ownsTime: false,
    refreshPolicy: vi.fn()
  };
  type TestGroupItem = {
    bubble: HTMLElement,
    message: Message.message,
    mid: number,
    mounted: boolean,
    timestamp: number,
    dateTimestamp: number,
    fromId: PeerId,
    single: boolean,
    group?: {items: TestGroupItem[]}
  };
  const item: TestGroupItem = {
    bubble: oldBubble,
    message: tempMessage,
    mid: tempId,
    mounted: true,
    timestamp: tempMessage.date,
    dateTimestamp: 0,
    fromId: peerId,
    single: false
  };
  const group = {items: [item]};
  const finalGroup = {items: [] as TestGroupItem[]};
  item.group = group;
  const itemsByBubble = new Map<HTMLElement, typeof item>([[oldBubble, item]]);
  const changeBubbleByBubble = vi.fn((from: HTMLElement, to: HTMLElement) => {
    const currentItem = itemsByBubble.get(from);
    if(!currentItem) return;
    itemsByBubble.delete(from);
    currentItem.bubble = to;
    itemsByBubble.set(to, currentItem);
  });
  const changeBubbleMessage = vi.fn((bubble: HTMLElement, nextMessage: Message.message) => {
    const currentItem = itemsByBubble.get(bubble);
    if(!currentItem) return;
    currentItem.message = nextMessage;
    currentItem.mid = nextMessage.mid;
  });
  const bubbleGroups = {
    groups: [group],
    getItemByBubble: (bubble: HTMLElement) => itemsByBubble.get(bubble),
    changeBubbleByBubble,
    changeBubbleMessage,
    mountUnmountGroups: vi.fn((groups: typeof finalGroup[]) => {
      if(!groups.includes(finalGroup)) return;
      item.mounted = true;
      document.body.append(newBubble);
    })
  };
  const bubbles: Record<string, HTMLElement> = {[tempFullMid]: oldBubble};
  const bubblesToReplace = new Map<HTMLElement, {
    source: HTMLElement,
    fullMid: string,
    rollbackFullMidBubble?: HTMLElement,
    previousFullMidSkipped: boolean,
    regroupMessage?: Message.message
  }>([[newBubble, {
    source: oldBubble,
    fullMid: finalFullMid,
    rollbackFullMidBubble: undefined,
    previousFullMidSkipped: false
  }]]);
  const safeRenderMessage = vi.fn(() => {
    bubbles[finalFullMid] = newBubble;
    changeBubbleByBubble(oldBubble, newBubble);
    return Promise.resolve({bubble: newBubble});
  });
  const repositionMessageBubble = vi.fn((bubble: HTMLElement, nextMessage: Message.message) => {
    expect(oldBubble.isConnected).toBe(false);
    expect(bubble).toBe(newBubble);
    group.items = group.items.filter((current) => current !== item);
    item.message = nextMessage;
    item.mid = nextMessage.mid;
    item.timestamp = nextMessage.date;
    item.dateTimestamp = 172_800;
    item.fromId = nextMessage.fromId;
    item.single = false;
    item.group = finalGroup;
    finalGroup.items.push(item);
    item.mounted = false;
    return [finalGroup];
  });
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    bubbles,
    skippedMids: new Set<string>(),
    solidMessageBodies: new Map([[oldBubble, new Map([[tempId, entry]])]]),
    bubblesToReplace,
    hiddenLinksPendingBubbles: new Set<HTMLElement>(),
    bubbleGroups,
    getMiddleware: () => middlewareHelper.get(),
    getBubble: (fullMid: string) => bubbles[fullMid],
    makeFullMid: (currentMessage: Message.message) => `10_${currentMessage.mid}`,
    safeRenderMessage,
    repositionMessageBubble
  }) as any;

  expect(harness.finalizeTypingMessage(finalMessage, tempId)).toBe(true);
  await Promise.resolve();

  expect(bubbles[tempFullMid]).toBeUndefined();
  expect(bubbles[finalFullMid]).toBe(newBubble);
  expect(item.bubble).toBe(newBubble);
  expect(item.message).toBe(finalMessage);
  expect(item.mid).toBe(finalMessage.mid);
  expect(harness.getRenderedHistory('desc')).toEqual([finalFullMid]);
  expect(changeBubbleByBubble.mock.invocationCallOrder[0])
  .toBeLessThan(changeBubbleMessage.mock.invocationCallOrder[0]);
  expect(item.timestamp).toBe(tempMessage.date);
  expect(item.dateTimestamp).toBe(0);
  expect(item.group).toBe(group);
  expect(bubblesToReplace.get(newBubble).regroupMessage).toBe(finalMessage);
  expect(newBubble.isConnected).toBe(false);

  // The real batch ejects the visible temp DOM first, then applies the pending regroup in the same
  // turn. The regroup contributes its destination group to the existing batch and does not mount
  // independently; processBatch mounts it exactly once below.
  const batchGroups: typeof finalGroup[] = [];
  harness.commitBubbleReplacements(new Set([newBubble]), undefined, batchGroups);
  expect(repositionMessageBubble).toHaveBeenCalledOnce();
  expect(repositionMessageBubble).toHaveBeenCalledWith(newBubble, finalMessage, false);
  expect(item.timestamp).toBe(finalMessage.date);
  expect(item.dateTimestamp).toBe(172_800);
  expect(item.fromId).toBe(finalMessage.fromId);
  expect(item.single).toBe(false);
  expect(item.group).toBe(finalGroup);
  expect(group.items).toHaveLength(0);
  expect(finalGroup.items).toEqual([item]);
  expect(item.mounted).toBe(false);
  expect(newBubble.isConnected).toBe(false);
  expect(batchGroups).toEqual([finalGroup]);
  expect(bubblesToReplace.size).toBe(0);

  // Mirrors the single mount at the end of processBatch.
  bubbleGroups.mountUnmountGroups(batchGroups);
  expect(bubbleGroups.mountUnmountGroups).toHaveBeenCalledOnce();
  expect(item.mounted).toBe(true);
  expect(newBubble.isConnected).toBe(true);

  middlewareHelper.destroy();
});

test('does not render a delayed pending append after its acknowledgement and server echo', async() => {
  const randomId = '42';
  const tempId = 3.0001;
  const serverId = 100;
  const messagesStorageKey = '10_history';
  const eventOrder: string[] = [];
  const listeners = new Map<string, Set<Function>>();
  const rootScope = moduleMocks.rootScope as any;
  const originalRootScopeMethods = {
    addEventListener: rootScope.addEventListener,
    removeEventListener: rootScope.removeEventListener,
    dispatchEvent: rootScope.dispatchEvent,
    dispatchEventSingle: rootScope.dispatchEventSingle
  };
  const dispatch = (event: string, ...args: any[]) => {
    eventOrder.push(event);
    listeners.get(event)?.forEach((listener) => listener(...args));
  };
  Object.assign(rootScope, {
    addEventListener: (event: string, listener: Function) => {
      let eventListeners = listeners.get(event);
      if(!eventListeners) listeners.set(event, eventListeners = new Set());
      eventListeners.add(listener);
    },
    removeEventListener: (event: string, listener: Function) => listeners.get(event)?.delete(listener),
    dispatchEvent: dispatch,
    dispatchEventSingle: dispatch
  });

  const history = {
    mids: [] as number[],
    unshift(mid: number) { this.mids.unshift(mid); },
    delete(mid: number) { this.mids = this.mids.filter((value) => value !== mid); }
  };
  const storage = {key: messagesStorageKey, history};
  const tempMessage = {
    id: tempId,
    mid: tempId,
    peerId,
    random_id: randomId,
    message: 'hello from a delayed optimistic render',
    date: 100,
    _: 'message',
    pFlags: {is_outgoing: true},
    send: () => eventOrder.push('send_rpc_request')
  } as any;
  const serverMessage = {
    ...tempMessage,
    id: serverId,
    mid: serverId,
    message: 'hello from a delayed optimistic render',
    pFlags: {is_outgoing: true}
  } as any;
  const storedMessages = new Map<number, any>();
  const dialog = {_: 'dialog', top_message: 0};
  const chat = {
    log: Object.assign(vi.fn(), {bindPrefix: () => vi.fn()}),
    messagesStorageKey,
    type: ChatType.Chat,
    peerId,
    threadId: undefined,
    selection: {isSelecting: false},
    isForum: false,
    isBotforum: false,
    appImManager: {chats: []},
    container: document.createElement('div'),
    setMessageId: vi.fn()
  } as any;
  const TestChatBubbles = class extends (ChatBubbles as any) {
    constructor(chat: any) {
      super(chat, {});
    }

    createChatInner() {
      return document.createElement('div');
    }

    setScroll() {
      this.scrollable = {
        container: document.createElement('div'),
        loadedAll: {bottom: true},
        ignoreNextScrollEvent: vi.fn(),
        onScroll: vi.fn()
      };
    }
  };
  const bubbles: Record<string, HTMLElement> = {};
  const middlewareHelper = getMiddleware();
  const chatDestroyMiddlewareHelper = getMiddleware();
  const chatInnerMiddlewareHelper = chatDestroyMiddlewareHelper.get().create();
  let releasePendingRender: () => void = () => undefined;
  const pendingRenderGate = new Promise<void>((resolve) => releasePendingRender = resolve);
  const historyRenderPromises: Promise<unknown>[] = [];
  const renderQueue: Promise<unknown>[] = [];
  const renderNewMessage = vi.fn((message: any) => {
    if(message.mid === tempId) {
      eventOrder.push('pending_render_scheduled');
      const promise = pendingRenderGate.then(() => {
        eventOrder.push('pending_render_resumed');
        return bubbleHarness.safeRenderMessage({message});
      });
      historyRenderPromises.push(promise);
      return promise;
    }

    const promise = bubbleHarness.safeRenderMessage({message});
    historyRenderPromises.push(promise);
    return promise;
  });
  const bubbleHarness = Object.assign(new TestChatBubbles(chat), {
    bubbles,
    changedMids: new Map<number, number>(),
    renderingMessages: new Set<string>(),
    needUpdate: [],
    unreadOut: new Set<number>(),
    updateLocalOnEdit: new Map<HTMLElement, Function>(),
    contexts: new Map<HTMLElement, unknown>(),
    streamedMessageFinals: new Map<string, unknown>(),
    renderNewPromises: new Set<Promise<unknown>>(),
    chatInner: document.createElement('div'),
    chatInnerMiddlewareHelper,
    bubbleGroups: {changeBubbleByBubble: vi.fn(), getItemByBubble: vi.fn()},
    skippedMids: new Set<string>(),
    bubblesToReplace: new Map<HTMLElement, unknown>(),
    hiddenLinksPendingBubbles: new Set<HTMLElement>(),
    setupReadMetrics: vi.fn(),
    updateHasMessages: vi.fn(),
    getMiddleware: () => middlewareHelper.get(),
    getBubble: (fullMid: string) => bubbles[fullMid],
    makeFullMid: (message: any) => makeFullMid(message),
    renderNewMessage,
    renderMessage: vi.fn(({message, bubble}: {message: any, bubble: HTMLElement}) => {
      eventOrder.push(`render:${message.mid}`);
      bubble.classList.add('bubble');
      if(message.pFlags?.is_outgoing) bubble.classList.add('is-sending');
      bubble.textContent = message.message;
      return Promise.resolve({bubble, message, promises: []});
    }),
    renderMessagesQueue: vi.fn((promise: Promise<any>) => {
      const queued = Promise.resolve(promise).then((result) => {
        if(result) document.body.append(result.bubble);
        return result;
      });
      renderQueue.push(queued);
      return queued;
    }),
    reconcilePendingStreamedMessageUpdate: vi.fn(),
    log: {error: vi.fn()}
  }) as any;

  const manager = new AppMessagesManager() as any;
  const queuedSendCallbacks: Array<() => void> = [];
  Object.assign(manager, {
    pendingByRandomId: {},
    pendingByMessageId: {},
    appPeersManager: {isChannel: () => false},
    appMessagesIdsManager: {generateMessageId: (id: number) => id},
    getMessagePeer: () => peerId,
    getHistoryMessagesStorage: () => storage,
    getHistoryStorage: () => storage,
    getMonoforumThreadId: (): undefined => undefined,
    saveMessages: (messages: any[]) => messages.forEach((message) => storedMessages.set(message.mid, message)),
    getMessageFromStorage: (_storage: unknown, mid: number) => storedMessages.get(mid),
    deleteMessageFromStorage: (_storage: unknown, mid: number) => storedMessages.delete(mid),
    getDialogOnly: () => dialog,
    setDialogTopMessage: (message: any, target = dialog) => target.top_message = message.mid,
    updateMessageContextForInserting: vi.fn(),
    updateMessageContextForDeletion: vi.fn(),
    deletePendingTopMsg: vi.fn(),
    rootScope,
    finalizePendingMessageCallbacks: (messageStorage: any, pendingId: number, message: any) => {
      rootScope.dispatchEvent('message_sent', {
        storageKey: messageStorage.key,
        tempId: pendingId,
        tempMessage,
        mid: message.mid,
        message
      });
    },
    adoptStreamedMessageDraft: vi.fn()
  });

  try {
    bubbleHarness.constructPeerHelpers();
    manager.beforeMessageSending(tempMessage, {
      processAfter: (callback: () => void) => queuedSendCallbacks.push(callback)
    });

    expect(manager.pendingByRandomId[randomId]).toBeDefined();
    queuedSendCallbacks[0]();
    expect(renderNewMessage).toHaveBeenCalledWith(tempMessage, true);
    expect(bubbles).toEqual({});

    eventOrder.push('updateMessageID');
    manager.onUpdateMessageId({random_id: randomId, id: serverId});
    eventOrder.push('send_rpc_reply');
    storedMessages.set(serverId, serverMessage);
    eventOrder.push('updateNewMessage');
    manager.checkPendingMessage(serverMessage);
    rootScope.dispatchEvent('history_multiappend', serverMessage);

    await Promise.all(renderQueue);
    expect(bubbles[makeFullMid(peerId, serverId)]).toBeDefined();
    expect(bubbles[makeFullMid(peerId, tempId)]).toBeUndefined();

    releasePendingRender();
    await Promise.all([...renderQueue, ...historyRenderPromises]);

    expect(eventOrder.filter((event) => [
      'history_append', 'send_rpc_request', 'updateMessageID', 'send_rpc_reply', 'updateNewMessage', 'message_sent', 'history_multiappend',
      'pending_render_scheduled', 'pending_render_resumed', `render:${serverId}`, `render:${tempId}`
    ].includes(event))).toEqual([
      'history_append',
      'pending_render_scheduled',
      'send_rpc_request',
      'updateMessageID',
      'send_rpc_reply',
      'updateNewMessage',
      'message_sent',
      'history_multiappend',
      `render:${serverId}`,
      'pending_render_resumed'
    ]);
    expect(document.body.querySelectorAll('.bubble')).toHaveLength(1);
    expect((document.body.querySelector('.bubble') as HTMLElement | null)?.dataset.mid).toBe(String(serverId));
    expect(dialog.top_message).toBe(serverId);
    expect(manager.pendingByRandomId[randomId]).toBeUndefined();
  } finally {
    releasePendingRender();
    await Promise.allSettled([...renderQueue, ...historyRenderPromises]);
    bubbleHarness.listenerSetter.removeAll();
    bubbleHarness.appWindowUnsubs.forEach((unsubscribe: () => void) => unsubscribe());
    middlewareHelper.destroy();
    chatDestroyMiddlewareHelper.destroy();
    Object.assign(rootScope, originalRootScopeMethods);
    document.body.replaceChildren();
  }
});

test('keeps a sender description poll in processBatch when message_sent rekeys it during async work', async() => {
  const tempMessage = descriptionPollMessage(3.0001);
  const sentMessage = {...tempMessage, id: 101, mid: 101};
  const tempFullMid = makeFullMid(tempMessage);
  const sentFullMid = makeFullMid(sentMessage);
  const bubble = document.createElement('div');
  const bubbles: Record<string, HTMLElement> = {[tempFullMid]: bubble};
  const changedMids = new Map<number, number>();
  const bubbleGroups = {
    firstGroup: undefined as {firstMid?: string} | undefined,
    lastGroup: undefined as {lastMid?: string} | undefined,
    mountUnmountGroups: vi.fn()
  };
  let committedBubbles: ReadonlySet<HTMLElement> = new Set();
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    bubbles,
    bubblesToReplace: new Map(),
    changedMids,
    bubbleGroups,
    chat: {selection: {isSelecting: false}, setPeerPromise: false},
    preloader: {detached: true},
    lazyLoadQueue: {setAllSeen: vi.fn()},
    getBubble: (fullMid: string) => bubbles[fullMid],
    makeFullMid: (currentMessage: Message.message) => makeFullMid(currentMessage),
    groupBubbles: vi.fn(() => ({groups: [], avatarPromises: []})),
    setUnreadDelimiter: vi.fn(() => Promise.resolve()),
    prepareToSaveScroll: vi.fn(() => ({restoreScroll: vi.fn(), scrollSaver: {}})),
    commitBubbleReplacements: vi.fn((renderedBubbles: ReadonlySet<HTMLElement>) => {
      committedBubbles = renderedBubbles;
    })
  }) as any;

  // Hold processBatch in its async wait so message_sent can rekey the pending bubble mid-batch.
  let releaseMessageSent: () => void = () => undefined;
  const messageSent = new Promise<void>((resolve) => releaseMessageSent = resolve);
  let waitingForMessageSent = false;
  const runInMiddleware = (promise: Promise<unknown>) => {
    if(!waitingForMessageSent) {
      waitingForMessageSent = true;
      return messageSent.then(() => promise);
    }

    return Promise.resolve(promise);
  };
  const log = Object.assign(vi.fn(), {
    groupCollapsed: vi.fn(),
    groupEnd: vi.fn()
  });

  const processing = harness.processBatch([{
    message: tempMessage,
    bubble,
    promises: [],
    updatePosition: true
  }], runInMiddleware, log);

  expect(waitingForMessageSent).toBe(true);
  changedMids.set(tempMessage.mid, sentMessage.mid);
  delete bubbles[tempFullMid];
  bubbles[sentFullMid] = bubble;
  bubble.dataset.mid = '' + sentMessage.mid;
  releaseMessageSent();
  await processing;

  expect(changedMids.get(tempMessage.mid)).toBe(sentMessage.mid);
  expect(bubbles[tempFullMid]).toBeUndefined();
  expect(bubbles[sentFullMid]).toBe(bubble);
  expect(Array.from(committedBubbles)).toEqual([bubble]);
  expect(bubbleGroups.mountUnmountGroups).toHaveBeenCalledOnce();
});

test('passes viewport-slice group changes to its history batch', () => {
  const bubbles: HTMLElement[] = [100, 101].map((mid) => {
    const bubble = document.createElement('div');
    bubble.dataset.peerId = String(peerId);
    bubble.dataset.mid = String(mid);
    return bubble;
  });
  const fullMids = bubbles.map((bubble) => makeFullMid(peerId, Number(bubble.dataset.mid)));
  const bubblesByFullMid = new Map(fullMids.map((fullMid, index) => [fullMid, bubbles[index]]));
  const groups = bubbles.map(() => ({}));
  const deferredGroups = new Set();
  const destroyBubble = vi.fn((bubble: HTMLElement, _animate: boolean, _fullMid: string, modifiedGroups: Set<object>) => {
    modifiedGroups.add(groups[bubbles.indexOf(bubble)]);
  });
  const bubbleGroups = {mountUnmountGroups: vi.fn()};
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    bubblesToReplace: new Map(),
    chat: {
      getMessageByPeer: vi.fn(() => undefined),
      selection: {isSelecting: false}
    },
    scrollable: {
      scrollPosition: 100,
      ignoreNextScrollEvent: vi.fn()
    },
    bubbleGroups,
    log: {bindPrefix: vi.fn(() => vi.fn())},
    getBubble: (fullMid: ReturnType<typeof makeFullMid>) => bubblesByFullMid.get(fullMid),
    getRenderedHistory: vi.fn(() => fullMids),
    destroyBubble,
    setLoaded: vi.fn(),
    deleteEmptyDateGroups: vi.fn()
  }) as any;

  harness.deleteViewportSlice({
    invisibleTop: [{element: bubbles[0]}],
    visible: [],
    invisibleBottom: [{element: bubbles[1]}]
  }, true, deferredGroups);

  expect(destroyBubble).toHaveBeenCalledTimes(2);
  expect(destroyBubble.mock.calls.map((call) => call[3])).toEqual([deferredGroups, deferredGroups]);
  expect(deferredGroups).toEqual(new Set(groups));
  expect(bubbleGroups.mountUnmountGroups).not.toHaveBeenCalled();
});

test('mounts viewport-slice groups with the history batch groups once', async() => {
  const messageToRender = descriptionPollMessage(100);
  const bubble = document.createElement('div');
  const fullMid = makeFullMid(messageToRender);
  const batchGroup = {};
  const slicedGroup = {};
  const mountUnmountGroups = vi.fn();
  const log = Object.assign(vi.fn(), {
    groupCollapsed: vi.fn(),
    groupEnd: vi.fn()
  });
  let queuedGroups: Set<object>;
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    bubblesToReplace: new Map(),
    changedMids: new Map(),
    bubbleGroups: {
      firstGroup: undefined,
      lastGroup: undefined,
      mountUnmountGroups
    },
    chat: {selection: {isSelecting: false}, setPeerPromise: false},
    preloader: {detached: true},
    lazyLoadQueue: {setAllSeen: vi.fn()},
    getBubble: (currentFullMid: string) => currentFullMid === fullMid ? bubble : undefined,
    makeFullMid: (currentMessage: Message.message) => makeFullMid(currentMessage),
    groupBubbles: vi.fn(() => ({groups: [batchGroup], avatarPromises: []})),
    setUnreadDelimiter: vi.fn(() => Promise.resolve()),
    prepareToSaveScroll: vi.fn((_reverse: boolean, _sliceTop: boolean, _sliceBottom: boolean, deferredGroups: Set<object>) => {
      queuedGroups = deferredGroups;
      deferredGroups.add(slicedGroup);
      return {restoreScroll: vi.fn(), scrollSaver: {}};
    }),
    commitBubbleReplacements: vi.fn()
  }) as any;

  await harness.processBatch([{
    message: messageToRender,
    bubble,
    reverse: false,
    promises: [],
    updatePosition: true
  }], (promise: Promise<unknown>) => promise, log);

  expect(queuedGroups).toBeInstanceOf(Set);
  expect(mountUnmountGroups).toHaveBeenCalledOnce();
  expect(mountUnmountGroups).toHaveBeenCalledWith([batchGroup, slicedGroup]);
});

test('defers every affected BubbleGroup mount during an atomic replacement regroup', () => {
  const bubble = document.createElement('div');
  const group = {unmountItem: vi.fn()};
  const item: {bubble: HTMLElement, group?: typeof group, mounted: boolean} = {
    bubble,
    group,
    mounted: true
  };
  const deferredGroups = new Set<typeof group>();
  const mountUnmountGroups = vi.fn();
  const groupsHarness = {
    itemsArr: [item],
    getItemByBubble: () => item,
    getSiblingsAtIndex: (): [undefined, undefined] => [undefined, undefined],
    removeItem: vi.fn(() => item.group = undefined),
    mountUnmountGroups
  };

  (BubbleGroups.prototype.removeAndUnmountBubble as any).call(groupsHarness, bubble, deferredGroups);

  expect(group.unmountItem).toHaveBeenCalledOnce();
  expect(group.unmountItem).toHaveBeenCalledWith(item, true);
  expect(mountUnmountGroups).not.toHaveBeenCalled();
  expect(deferredGroups).toEqual(new Set([group]));
});

test('defers group class updates when a bubble is removed in a batch', () => {
  const bubble = document.createElement('div');
  const item = {bubble, mounted: true};
  const onItemUnmount = vi.fn();

  (BubbleGroup.prototype.unmountItem as any).call({onItemUnmount}, item, true);

  expect(item.mounted).toBe(false);
  expect(bubble.isConnected).toBe(false);
  expect(onItemUnmount).not.toHaveBeenCalled();
});

test('reconciles only the latest streamed revision queued during the initial async render', async() => {
  const chatInner = document.createElement('div');
  const bubbles: Record<string, HTMLElement> = {};
  const realMiddlewareHelper = getMiddleware();
  const chatDestroyMiddlewareHelper = getMiddleware();
  const chatInnerMiddlewareHelper = chatDestroyMiddlewareHelper.get().create();
  const pendingStreamedMessageUpdates = new Map();
  const updateSolidMessageBody = vi.fn(() => true);
  const onMessageEdit = vi.fn();
  let renderedBubble: HTMLElement;
  let resolveRender: () => void;
  let queuedRender: Promise<unknown>;
  document.body.append(chatInner);

  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    renderingMessages: new Set<string>(),
    pendingStreamedMessageUpdates,
    bubbles,
    skippedMids: new Set<string>(),
    bubblesToReplace: new Map<HTMLElement, HTMLElement>(),
    hiddenLinksPendingBubbles: new Set<HTMLElement>(),
    bubbleGroups: {changeBubbleByBubble: vi.fn()},
    chat: {isBotforum: false, peerId},
    chatInner,
    chatInnerMiddlewareHelper,
    managers: {},
    getMiddleware: () => realMiddlewareHelper.get(),
    getBubble: (fullMid: string) => bubbles[fullMid],
    makeFullMid: () => '10_100',
    isTransientMessageInCurrentChat: () => true,
    updateSolidMessageBody,
    renderTransientHistoryMessage: vi.fn(),
    renderMessage: vi.fn(({bubble, message, reverse}) => {
      renderedBubble = bubble;
      return new Promise<void>((resolve) => resolveRender = resolve).then(() => ({
        bubble,
        message,
        reverse,
        promises: [] as Promise<unknown>[]
      }));
    }),
    renderMessagesQueue: vi.fn((promise) => queuedRender = promise),
    log: {error: vi.fn()}
  }) as any;

  const renderPromise = harness.safeRenderMessage({message: streamedMessage('a')});
  const middle = streamedMessage('ab');
  const latest = streamedMessage('abc');
  harness.handleStreamedMessageUpdate(middle, false, onMessageEdit);
  harness.handleStreamedMessageUpdate(latest, false, onMessageEdit);

  expect(onMessageEdit).not.toHaveBeenCalled();
  expect(pendingStreamedMessageUpdates.get('10_100')).toBe(latest);

  resolveRender();
  const result = await renderPromise;
  expect(await queuedRender).toBe(result);
  expect(updateSolidMessageBody).toHaveBeenCalledOnce();
  expect(updateSolidMessageBody).toHaveBeenCalledWith(renderedBubble, latest);
  expect(pendingStreamedMessageUpdates.size).toBe(0);

  renderedBubble.remove();
  realMiddlewareHelper.destroy();
  chatDestroyMiddlewareHelper.destroy();
});

test('retries a rejected initial streamed render from the latest queued revision', async() => {
  const chatInner = document.createElement('div');
  const bubbles: Record<string, HTMLElement> = {};
  const realMiddlewareHelper = getMiddleware();
  const chatDestroyMiddlewareHelper = getMiddleware();
  const chatInnerMiddlewareHelper = chatDestroyMiddlewareHelper.get().create();
  const latest = streamedMessage('latest');
  const renderTransientHistoryMessage = vi.fn();
  let rejectRender: (error: Error) => void;
  document.body.append(chatInner);

  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    renderingMessages: new Set<string>(),
    pendingStreamedMessageUpdates: new Map(),
    bubbles,
    skippedMids: new Set<string>(),
    bubblesToReplace: new Map<HTMLElement, HTMLElement>(),
    hiddenLinksPendingBubbles: new Set<HTMLElement>(),
    bubbleGroups: {changeBubbleByBubble: vi.fn()},
    chat: {isBotforum: false, peerId},
    chatInner,
    chatInnerMiddlewareHelper,
    managers: {},
    getMiddleware: () => realMiddlewareHelper.get(),
    getBubble: (fullMid: string) => bubbles[fullMid],
    makeFullMid: () => '10_100',
    isTransientMessageInCurrentChat: () => true,
    updateSolidMessageBody: vi.fn(),
    renderTransientHistoryMessage,
    renderMessage: vi.fn(() => new Promise((_, reject) => rejectRender = reject)),
    renderMessagesQueue: vi.fn(),
    log: {error: vi.fn()}
  }) as any;

  const renderPromise = harness.safeRenderMessage({message: streamedMessage('a')});
  harness.handleStreamedMessageUpdate(latest, false, vi.fn());
  rejectRender(new Error('render failed'));
  await renderPromise;

  expect(renderTransientHistoryMessage).toHaveBeenCalledOnce();
  expect(renderTransientHistoryMessage).toHaveBeenCalledWith(latest);
  expect(harness.pendingStreamedMessageUpdates.size).toBe(0);

  realMiddlewareHelper.destroy();
  chatDestroyMiddlewareHelper.destroy();
});

test('removes a stale processResult bubble mounted into a newer chat root', async() => {
  const oldChatInner = document.createElement('div');
  const newChatInner = document.createElement('div');
  const bubbles: Record<string, HTMLElement> = {};
  const realMiddlewareHelper = getMiddleware();
  const chatDestroyMiddlewareHelper = getMiddleware();
  const chatInnerMiddlewareHelper = chatDestroyMiddlewareHelper.get().create();
  const disposed = vi.fn();
  let renderedBubble: HTMLElement;
  let resolveRender: () => void;
  let queuedRender: Promise<unknown>;
  document.body.append(oldChatInner, newChatInner);

  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    renderingMessages: new Set<string>(),
    bubbles,
    skippedMids: new Set<string>(),
    bubblesToReplace: new Map<HTMLElement, HTMLElement>(),
    hiddenLinksPendingBubbles: new Set<HTMLElement>(),
    bubbleGroups: {changeBubbleByBubble: vi.fn()},
    chat: {isBotforum: false, peerId},
    chatInner: oldChatInner,
    chatInnerMiddlewareHelper,
    managers: {},
    getMiddleware: () => realMiddlewareHelper.get(),
    getBubble: (fullMid: string) => bubbles[fullMid],
    makeFullMid: () => '10_100',
    renderMessage: vi.fn(({bubble, message, reverse}) => {
      renderedBubble = bubble;
      bubble.middlewareHelper.onDestroy(disposed);
      return new Promise<void>((resolve) => resolveRender = resolve).then(() => ({
        bubble,
        message,
        reverse,
        promises: [] as Promise<unknown>[]
      }));
    }),
    renderMessagesQueue: vi.fn((promise) => queuedRender = promise),
    log: {error: vi.fn()}
  }) as any;

  const safeRenderPromise = harness.safeRenderMessage({
    message: message(),
    processResult: async(result: Promise<{bubble: HTMLElement}>) => {
      const details = await result;
      newChatInner.prepend(details.bubble);
      return result;
    }
  });
  harness.chatInner = newChatInner;
  realMiddlewareHelper.clean();
  resolveRender();
  await safeRenderPromise;

  expect(await queuedRender).toBeUndefined();
  expect(newChatInner.contains(renderedBubble)).toBe(false);
  expect(renderedBubble.isConnected).toBe(false);
  expect(disposed).toHaveBeenCalledOnce();
  expect(bubbles['10_100']).toBeUndefined();

  realMiddlewareHelper.destroy();
  chatDestroyMiddlewareHelper.destroy();
});

test('keeps a valid nested processResult bubble under its captured chat root', async() => {
  const chatInner = document.createElement('div');
  const parentBubble = document.createElement('div');
  const bubbles: Record<string, HTMLElement> = {};
  const realMiddlewareHelper = getMiddleware();
  const chatDestroyMiddlewareHelper = getMiddleware();
  const chatInnerMiddlewareHelper = chatDestroyMiddlewareHelper.get().create();
  const disposed = vi.fn();
  let renderedBubble: HTMLElement;
  let queuedRender: Promise<unknown>;
  chatInner.append(parentBubble);
  document.body.append(chatInner);

  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    renderingMessages: new Set<string>(),
    bubbles,
    skippedMids: new Set<string>(),
    bubblesToReplace: new Map<HTMLElement, HTMLElement>(),
    hiddenLinksPendingBubbles: new Set<HTMLElement>(),
    bubbleGroups: {changeBubbleByBubble: vi.fn()},
    chat: {isBotforum: false, peerId},
    chatInner,
    chatInnerMiddlewareHelper,
    managers: {},
    getMiddleware: () => realMiddlewareHelper.get(),
    getBubble: (fullMid: string) => bubbles[fullMid],
    makeFullMid: () => '10_100',
    renderMessage: vi.fn(({bubble, message, reverse}) => {
      renderedBubble = bubble;
      bubble.middlewareHelper.onDestroy(disposed);
      return Promise.resolve({
        bubble,
        message,
        reverse,
        promises: [] as Promise<unknown>[]
      });
    }),
    renderMessagesQueue: vi.fn((promise) => queuedRender = promise),
    log: {error: vi.fn()}
  }) as any;

  const result = await harness.safeRenderMessage({
    message: message(),
    processResult: async(renderResult: Promise<{bubble: HTMLElement}>) => {
      const details = await renderResult;
      parentBubble.append(details.bubble);
      return renderResult;
    }
  });

  expect(await queuedRender).toBe(result);
  expect(parentBubble.contains(renderedBubble)).toBe(true);
  expect(disposed).not.toHaveBeenCalled();

  ejectBubble(renderedBubble);
  realMiddlewareHelper.destroy();
  chatDestroyMiddlewareHelper.destroy();
});

test('waits for physical chat generation detach instead of a superseded transition promise', async() => {
  const chatInner = document.createElement('div');
  const generationMiddlewareHelper = getMiddleware();
  const bubbleMiddlewareHelper = generationMiddlewareHelper.get().create();
  chatInner.classList.add('bubbles-inner');
  chatInner.append(document.createElement('div'));
  document.body.append(chatInner);
  let destroyed = false;
  bubbleMiddlewareHelper.onDestroy(() => destroyed = true);

  disposeChatInnerMiddlewareAfterDetach(chatInner, generationMiddlewareHelper);
  await Promise.resolve();
  expect(destroyed).toBe(false);

  chatInner.remove();
  await new Promise((resolve) => setTimeout(resolve, 0));
  // * torn down after the frame, not in the task that puts the next generation in
  expect(destroyed).toBe(false);
  await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
  expect(destroyed).toBe(true);
});

test('disposes a disconnected staging generation without waiting for any transition', () => {
  const chatInner = document.createElement('div');
  const generationMiddlewareHelper = getMiddleware();
  const bubbleMiddlewareHelper = generationMiddlewareHelper.get().create();
  let destroyed = false;
  bubbleMiddlewareHelper.onDestroy(() => destroyed = true);

  disposeChatInnerMiddlewareAfterDetach(chatInner, generationMiddlewareHelper);

  expect(destroyed).toBe(true);
});

test('keeps visible O alive, disposes superseded A, and observes only the mounted generation', async() => {
  const originalMutationObserver = globalThis.MutationObserver;
  const callbacks: Array<() => void> = [];
  const observers: Array<{
    disconnect: ReturnType<typeof vi.fn>,
    observe: ReturnType<typeof vi.fn>
  }> = [];

  class MutationObserverMock {
    disconnect = vi.fn();
    observe = vi.fn();

    constructor(callback: () => void) {
      callbacks.push(callback);
      observers.push(this);
    }

    takeRecords(): MutationRecord[] {
      return [];
    }
  }

  vi.stubGlobal('MutationObserver', MutationObserverMock);
  try {
    const chatDestroyMiddlewareHelper = getMiddleware();
    const oldGenerationMiddlewareHelper = chatDestroyMiddlewareHelper.get().create();
    const stagingGenerationMiddlewareHelper = chatDestroyMiddlewareHelper.get().create();
    const oldBubbleMiddlewareHelper = oldGenerationMiddlewareHelper.get().create();
    const stagingBubbleMiddlewareHelper = stagingGenerationMiddlewareHelper.get().create();
    const oldChatInner = document.createElement('div');
    const stagingChatInner = document.createElement('div');
    let oldBubbleDestroyed = false;
    let stagingBubbleDestroyed = false;
    oldBubbleMiddlewareHelper.onDestroy(() => oldBubbleDestroyed = true);
    stagingBubbleMiddlewareHelper.onDestroy(() => stagingBubbleDestroyed = true);
    document.body.append(oldChatInner);

    disposeChatInnerMiddlewareAfterDetach(oldChatInner, oldGenerationMiddlewareHelper);
    disposeChatInnerMiddlewareAfterDetach(stagingChatInner, stagingGenerationMiddlewareHelper);

    expect(observers).toHaveLength(1);
    expect(observers[0].observe).toHaveBeenCalledOnce();
    expect(oldBubbleDestroyed).toBe(false);
    expect(stagingBubbleDestroyed).toBe(true);
    expect(observers[0].disconnect).not.toHaveBeenCalled();

    oldChatInner.remove();
    callbacks[0]();
    expect(observers[0].disconnect).toHaveBeenCalledOnce();
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
    expect(oldBubbleDestroyed).toBe(true);
    chatDestroyMiddlewareHelper.destroy();
  } finally {
    vi.stubGlobal('MutationObserver', originalMutationObserver);
  }
});

test('ejects one bubble without destroying its chat generation or sibling', () => {
  const chatDestroyMiddlewareHelper = getMiddleware();
  const generationMiddlewareHelper = chatDestroyMiddlewareHelper.get().create();
  const generationMiddleware = generationMiddlewareHelper.get();
  const firstBubble = document.createElement('div');
  const secondBubble = document.createElement('div');
  firstBubble.middlewareHelper = generationMiddleware.create();
  secondBubble.middlewareHelper = generationMiddleware.create();
  let firstDestroyed = false;
  let secondDestroyed = false;
  firstBubble.middlewareHelper.onDestroy(() => firstDestroyed = true);
  secondBubble.middlewareHelper.onDestroy(() => secondDestroyed = true);
  document.body.append(firstBubble, secondBubble);

  ejectBubble(firstBubble);

  expect(firstBubble.isConnected).toBe(false);
  expect(firstDestroyed).toBe(true);
  expect(secondBubble.isConnected).toBe(true);
  expect(secondDestroyed).toBe(false);
  expect(generationMiddleware()).toBe(true);

  ejectBubble(secondBubble);
  chatDestroyMiddlewareHelper.destroy();
});

test('guards a delayed legacy replacement immediately without owning inert state', () => {
  const container = document.createElement('div');
  const bubble = document.createElement('div');
  const anchor = document.createElement('a');
  const phone = document.createElement('a');
  const botCommand = document.createElement('a');
  const timestamp = document.createElement('a');
  const plainControl = document.createElement('button');
  const plainText = document.createElement('span');
  anchor.href = '#';
  markGuardedMessageLink(anchor);
  phone.href = 'tel:+123';
  botCommand.href = 'tg://bot_command?command=go';
  timestamp.href = '#';
  timestamp.className = 'timestamp';
  plainControl.type = 'button';
  plainText.textContent = 'selectable';
  bubble.append(anchor, phone, botCommand, timestamp, plainControl, plainText);
  container.append(bubble);
  document.body.append(container);
  bubble.inert = false;

  const followed = vi.fn();
  const controlled = vi.fn();
  const auxiliaryControlled = vi.fn();
  anchor.addEventListener('click', followed);
  plainControl.addEventListener('click', controlled);
  plainControl.addEventListener('auxclick', auxiliaryControlled);
  (['click', 'auxclick', 'contextmenu', 'dragstart'] as const).forEach((event) => {
    container.addEventListener(event, cancelPendingHiddenLinksEvent, {capture: true});
  });

  setBubbleHiddenLinksPending(bubble, true);
  const blocked = new MouseEvent('click', {bubbles: true, cancelable: true});
  expect(anchor.dispatchEvent(blocked)).toBe(false);
  expect(blocked.defaultPrevented).toBe(true);
  expect(followed).not.toHaveBeenCalled();
  expect(bubble.inert).toBe(false);
  expect(anchor.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true}))).toBe(false);
  expect(anchor.dispatchEvent(new Event('dragstart', {bubbles: true, cancelable: true}))).toBe(false);
  expect(plainControl.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true}))).toBe(true);
  expect(plainControl.dispatchEvent(new MouseEvent('auxclick', {bubbles: true, cancelable: true}))).toBe(true);
  expect(controlled).toHaveBeenCalledOnce();
  expect(auxiliaryControlled).toHaveBeenCalledOnce();
  expect(plainControl.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true}))).toBe(true);
  expect(plainControl.dispatchEvent(new Event('dragstart', {bubbles: true, cancelable: true}))).toBe(true);
  expect(plainText.dispatchEvent(new Event('selectstart', {bubbles: true, cancelable: true}))).toBe(true);
  expectRetainedLinkEventsAllowed(phone, botCommand, timestamp);

  bubble.inert = true;
  setBubbleHiddenLinksPending(bubble, false);
  const allowed = new MouseEvent('click', {bubbles: true, cancelable: true});
  expect(anchor.dispatchEvent(allowed)).toBe(true);
  expect(followed).toHaveBeenCalledOnce();
  expect(bubble.inert).toBe(true);
});

test('guards the ultimate visible source while a hidden-link candidate is still staging', () => {
  const currentMessage = {...message(), message: 'https://example.com'};
  const source = document.createElement('div');
  const candidate = document.createElement('div');
  const anchor = document.createElement('a');
  markGuardedMessageLink(anchor);
  source.append(anchor);
  candidate.dataset.hiddenLinks = '1';
  document.body.append(source);
  const bubbles: Record<string, HTMLElement> = {'10_100': candidate};
  const safeRenderMessage = vi.fn();
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    peerSettings: {
      _: 'peerSettings',
      pFlags: {report_spam: true}
    },
    bubbles,
    bubblesToReplace: new Map([[candidate, {
      source,
      fullMid: '10_100',
      rollbackFullMidBubble: source,
      previousFullMidSkipped: false
    }]]),
    hiddenLinksPendingBubbles: new Set<HTMLElement>(),
    solidMessageBodies: new Map(),
    bubbleGroups: {getItemByBubble: () => ({message: currentMessage})},
    chat: {peerId, getMessageByPeer: () => currentMessage},
    getRenderedHistory: () => ['10_100'],
    getBubble: (fullMid: string) => bubbles[fullMid],
    shouldForceHideNonContactLinks: () => false,
    safeRenderMessage
  }) as any;

  source.addEventListener('click', cancelPendingHiddenLinksEvent, {capture: true});
  harness.refreshHiddenLinks(true);

  expect(safeRenderMessage).not.toHaveBeenCalled();
  expect(harness.hiddenLinksPendingBubbles).toEqual(new Set([source]));
  const click = new MouseEvent('click', {bubbles: true, cancelable: true});
  expect(anchor.dispatchEvent(click)).toBe(false);
  expect(click.defaultPrevented).toBe(true);
});

test('keeps the old legacy bubble inert while its async replacement is delayed', () => {
  const message = {
    _: 'message',
    pFlags: {},
    id: 100,
    mid: 100,
    peer_id: {_: 'peerUser', user_id: peerId},
    peerId,
    date: 1,
    message: 'https://example.com'
  } as Message.message;
  const bubble = document.createElement('div');
  document.body.append(bubble);
  const replacement = new Promise(() => {});
  const safeRenderMessage = vi.fn(() => replacement);
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    peerSettings: {
      _: 'peerSettings',
      pFlags: {report_spam: true}
    },
    bubblesToReplace: new Map(),
    hiddenLinksPendingBubbles: new Set<HTMLElement>(),
    solidMessageBodies: new Map(),
    bubbleGroups: {getItemByBubble: () => ({message})},
    chat: {peerId, getMessageByPeer: () => message},
    getRenderedHistory: () => ['10_100'],
    getBubble: () => bubble,
    shouldForceHideNonContactLinks: () => false,
    safeRenderMessage
  }) as any;

  harness.refreshHiddenLinks(true);
  expect(safeRenderMessage).toHaveBeenCalledOnce();
  expect(bubble.dataset.hiddenLinks).toBe('1');
  const anchor = document.createElement('a');
  markGuardedMessageLink(anchor);
  bubble.append(anchor);
  const click = new MouseEvent('click', {bubbles: true, cancelable: true});
  bubble.addEventListener('click', cancelPendingHiddenLinksEvent, {capture: true});
  expect(anchor.dispatchEvent(click)).toBe(false);

  harness.peerSettings = {_: 'peerSettings', pFlags: {}};
  harness.refreshHiddenLinks(false);
  expect(bubble.dataset.hiddenLinks).toBeUndefined();
  expect(anchor.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true}))).toBe(true);
});

test('does not rerender an already hidden replacement after the pending batch settles', async() => {
  const currentMessage = message();
  const oldBubble = document.createElement('div');
  const replacementBubble = document.createElement('div');
  replacementBubble.dataset.hiddenLinks = '1';
  document.body.append(oldBubble);
  let currentBubble = oldBubble;
  let resolvePendingRender: () => void;
  const messagesQueuePromise = new Promise<void>((resolve) => resolvePendingRender = resolve);
  const safeRenderMessage = vi.fn(() => {
    currentBubble = replacementBubble;
    return Promise.resolve({bubble: replacementBubble});
  });
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    peerSettings: {
      _: 'peerSettings',
      pFlags: {report_spam: true}
    },
    batchProcessor: {queuePromise: messagesQueuePromise},
    bubblesToReplace: new Map(),
    hiddenLinksPendingBubbles: new Set<HTMLElement>(),
    solidMessageBodies: new Map(),
    bubbleGroups: {getItemByBubble: () => ({message: currentMessage})},
    chat: {peerId, isBot: false, getMessageByPeer: () => currentMessage},
    getRenderedHistory: () => ['10_100'],
    getBubble: () => currentBubble,
    shouldForceHideNonContactLinks: () => false,
    safeRenderMessage
  }) as any;

  harness.handleMessageLinkPolicyChange(false, true);
  await Promise.resolve();
  expect(safeRenderMessage).toHaveBeenCalledOnce();

  resolvePendingRender();
  await messagesQueuePromise;
  await Promise.resolve();
  expect(safeRenderMessage).toHaveBeenCalledOnce();
});

test.each(['cancelled', 'rejected'] as const)(
  'falls back to a link-only guard when replacement is %s',
  async(outcome) => {
    const currentMessage = message();
    const bubble = document.createElement('div');
    const anchor = document.createElement('a');
    const phone = document.createElement('a');
    const botCommand = document.createElement('a');
    const timestamp = document.createElement('a');
    const plainControl = document.createElement('button');
    markGuardedMessageLink(anchor);
    phone.href = 'tel:+123';
    botCommand.href = 'tg://bot_command?command=go';
    timestamp.href = '#';
    timestamp.className = 'timestamp';
    plainControl.type = 'button';
    bubble.append(anchor, phone, botCommand, timestamp, plainControl);
    document.body.append(bubble);
    bubble.inert = false;
    const harness = Object.assign(Object.create(ChatBubbles.prototype), {
      peerSettings: {
        _: 'peerSettings',
        pFlags: {report_spam: true}
      },
      bubblesToReplace: new Map(),
      hiddenLinksPendingBubbles: new Set<HTMLElement>(),
      solidMessageBodies: new Map(),
      bubbleGroups: {getItemByBubble: () => ({message: currentMessage})},
      chat: {peerId, getMessageByPeer: () => currentMessage},
      getRenderedHistory: () => ['10_100'],
      getBubble: () => bubble,
      shouldForceHideNonContactLinks: () => false,
      safeRenderMessage: vi.fn(() => outcome === 'cancelled' ?
        Promise.resolve(undefined) :
        Promise.reject(new Error('render failed')))
    }) as any;
    const plainControlClick = vi.fn();
    const plainControlContextMenu = vi.fn();
    plainControl.addEventListener('click', plainControlClick);
    plainControl.addEventListener('contextmenu', plainControlContextMenu);
    (['click', 'auxclick', 'contextmenu', 'dragstart'] as const).forEach((event) => {
      bubble.addEventListener(event, cancelPendingHiddenLinksEvent, {capture: true});
    });

    harness.refreshHiddenLinks(true);
    await Promise.resolve();

    expect(anchor.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true}))).toBe(false);
    expect(plainControl.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true}))).toBe(true);
    expect(plainControlClick).toHaveBeenCalledOnce();
    expect(anchor.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true}))).toBe(false);
    expect(anchor.dispatchEvent(new Event('dragstart', {bubbles: true, cancelable: true}))).toBe(false);
    expect(plainControl.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true}))).toBe(true);
    expect(plainControlContextMenu).toHaveBeenCalledOnce();
    expectRetainedLinkEventsAllowed(phone, botCommand, timestamp);
    expect(bubble.inert).toBe(false);
  }
);

test('preserves same-peer policy and drops it for another peer', () => {
  const peerSettings = {
    _: 'peerSettings',
    pFlags: {report_spam: true}
  } as PeerSettings;
  const testPeerNonContactState = {userId: 1 as UserId, isNonContact: true};

  expect(retainMessageLinkPolicyOnCleanup(
    true,
    peerSettings,
    testPeerNonContactState
  )).toEqual({peerSettings, testPeerNonContactState});
  expect(retainMessageLinkPolicyOnCleanup(
    false,
    peerSettings,
    testPeerNonContactState
  )).toEqual({});
});

test('keeps retained chat generations on their captured link policy after a peer switch', () => {
  const trustedPeerId = 11 as PeerId;
  const suspiciousSettings = {
    _: 'peerSettings',
    pFlags: {report_spam: true}
  } as PeerSettings;
  const oldPolicy = {
    peerId,
    peerSettings: suspiciousSettings,
    forceHide: false,
    callbacks: new Set<() => void>()
  };
  const currentPolicy = {
    peerId: trustedPeerId,
    peerSettings: undefined as PeerSettings,
    forceHide: false,
    callbacks: new Set<() => void>()
  };
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    chat: {peerId: trustedPeerId, isBot: false},
    peerSettings: undefined,
    testPeerNonContactState: undefined,
    messageLinkPolicyState: oldPolicy,
    messageLinkPolicyStates: new Set([oldPolicy, currentPolicy])
  }) as any;
  const retainedHideLinks = harness.createMessageLinkPolicyAccessor(message());

  harness.messageLinkPolicyState = currentPolicy;
  harness.syncCurrentMessageLinkPolicyState();

  expect(retainedHideLinks()).toBe(true);
  expect(harness.createMessageLinkPolicyAccessor(message())()).toBe(false);
  expect(oldPolicy.peerSettings).toBe(suspiciousSettings);
});

test('updates and guards a retained same-peer generation when link policy tightens', () => {
  const middlewareHelper = getMiddleware();
  const bubble = document.createElement('div');
  const anchor = document.createElement('a');
  markGuardedMessageLink(anchor);
  bubble.append(anchor);
  const retainedState = {
    peerId,
    peerSettings: undefined as PeerSettings,
    forceHide: false,
    callbacks: new Set<() => void>()
  };
  const currentState = {
    peerId,
    peerSettings: undefined as PeerSettings,
    forceHide: false,
    callbacks: new Set<() => void>()
  };
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    chat: {peerId, isBot: false},
    peerSettings: undefined,
    testPeerNonContactState: undefined,
    messageLinkPolicyState: currentState,
    messageLinkPolicyStates: new Set([retainedState, currentState])
  }) as any;
  const hideLinks = harness.createMessageLinkPolicyAccessor(message(), retainedState);
  const refreshPolicy = vi.fn();
  harness.registerRetainedMessageLinkPolicy(
    retainedState,
    bubble,
    middlewareHelper.get(),
    hideLinks,
    refreshPolicy
  );

  harness.peerSettings = {
    _: 'peerSettings',
    pFlags: {block_contact: true}
  } as PeerSettings;
  harness.syncCurrentMessageLinkPolicyState();

  const blocked = makeTargetedEvent('click', anchor);
  expect(cancelPendingHiddenLinksEvent(blocked)).toBe(true);
  expect(bubble.dataset.hiddenLinks).toBe('1');
  expect(refreshPolicy).toHaveBeenCalledOnce();

  harness.peerSettings = undefined;
  harness.syncCurrentMessageLinkPolicyState();
  const allowed = makeTargetedEvent('click', anchor);
  expect(cancelPendingHiddenLinksEvent(allowed)).toBe(false);
  expect(bubble.dataset.hiddenLinks).toBeUndefined();
  expect(refreshPolicy).toHaveBeenCalledTimes(2);
  middlewareHelper.destroy();
});

test('classifies preview contacts, self and bots without accepting stale replies', () => {
  const myId = (1 as UserId).toPeerId(false);
  const contactId = (2 as UserId).toPeerId(false);
  const nonContactId = (3 as UserId).toPeerId(false);
  const groupId = (4 as ChatId).toPeerId(true);

  expect(shouldForceHideNonContactLinkTest(myId, myId, false)).toBe(false);
  expect(shouldForceHideNonContactLinkTest(contactId, myId, true)).toBe(false);
  expect(shouldForceHideNonContactLinkTest(groupId, myId, false)).toBe(false);
  expect(shouldForceHideNonContactLinkTest(contactId, myId, false, {
    userId: contactId.toUserId(),
    isNonContact: false
  })).toBe(false);
  expect(shouldForceHideNonContactLinkTest(nonContactId, myId, false, {
    userId: nonContactId.toUserId(),
    isNonContact: true
  })).toBe(true);
  expect(shouldForceHideNonContactLinkTest(nonContactId, myId, false)).toBe(true);

  expect(isTestPeerNonContactRequestCurrent(2, 2, contactId, contactId)).toBe(true);
  expect(isTestPeerNonContactRequestCurrent(1, 2, contactId, contactId)).toBe(false);
  expect(isTestPeerNonContactRequestCurrent(2, 2, contactId, nonContactId)).toBe(false);
});

test('tracks rekeyed streamed bubbles and rejects stale translation or summary callbacks', () => {
  const middlewareHelper = getMiddleware();
  const middleware = middlewareHelper.get();
  const bubble = document.createElement('div');
  const replacement = document.createElement('div');
  bubble.dataset.peerId = '' + peerId;
  bubble.dataset.mid = '100';
  const bubbles = new Map([['10_100', bubble]]);
  const getBubble = (fullMid: string) => bubbles.get(fullMid);

  expect(isBubbleUiCurrent(middleware, bubble, getBubble)).toBe(true);

  bubbles.delete('10_100');
  bubble.dataset.mid = '101';
  bubbles.set('10_101', bubble);
  expect(isBubbleUiCurrent(middleware, bubble, getBubble)).toBe(true);

  bubbles.set('10_101', replacement);
  expect(isBubbleUiCurrent(middleware, bubble, getBubble)).toBe(false);

  middlewareHelper.clean();
  bubbles.set('10_101', bubble);
  expect(isBubbleUiCurrent(middleware, bubble, getBubble)).toBe(false);
});

test('a throwing bubble modification never wedges later Solid body updates', () => {
  // The batch handle is what gates scheduling the next flush. Before this was made fail-soft a
  // single throwing callback left it set, and every later `modifyBubble` in the chat just
  // queued behind a flush that would never run again.
  const scrollSaver = {save: vi.fn(), restore: vi.fn()};
  const error = vi.fn();
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    log: {error},
    createScrollSaver: () => scrollSaver
  }) as any;

  const survivor = vi.fn();
  harness.batchingModifying = [
    () => {
      throw new Error('bad revision');
    },
    survivor
  ];
  harness.flushBubbleModifications();

  // The rest of the frame still runs, the failure is reported, and the batch is released.
  expect(survivor).toHaveBeenCalledTimes(1);
  expect(error).toHaveBeenCalledTimes(1);
  expect(scrollSaver.restore).toHaveBeenCalledTimes(1);
  expect(harness.batchingModifying).toBeUndefined();

  const later = vi.fn();
  harness.batchingModifying = [later];
  harness.flushBubbleModifications();
  expect(later).toHaveBeenCalledTimes(1);
  expect(harness.batchingModifying).toBeUndefined();
});

test('a modification queued from inside a flush starts a new batch instead of being dropped', () => {
  const scrollSaver = {save: vi.fn(), restore: vi.fn()};
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    log: {error: vi.fn()},
    createScrollSaver: () => scrollSaver
  }) as any;

  const reentrant = vi.fn();
  harness.batchingModifying = [() => {
    harness.batchingModifying = [reentrant];
  }];
  harness.flushBubbleModifications();

  expect(reentrant).not.toHaveBeenCalled();
  expect(harness.batchingModifying).toEqual([reentrant]);
});

test('prepareToSaveScroll waits for ResizeObserver before restoring and reporting scroll state', async() => {
  const resizeObserver = captureChatResizeObserver();
  const {harness, scrollContainer, restore, onRenderScrollSet} = makeScrollRestoreHarness();
  const {restoreScroll} = harness.prepareToSaveScroll(true, false, false);
  let settled = false;
  const restoring = restoreScroll();
  void restoring.then(() => settled = true);

  await Promise.resolve();

  expect(settled).toBe(false);
  expect(restore).not.toHaveBeenCalled();
  expect(onRenderScrollSet).not.toHaveBeenCalled();

  resizeObserver.flush(scrollContainer);
  await restoring;

  expect(restore).toHaveBeenCalledOnce();
  expect(onRenderScrollSet).toHaveBeenCalledOnce();
});

test('prepareToSaveScroll skips onRenderScrollSet after its chat generation is disposed', async() => {
  const resizeObserver = captureChatResizeObserver();
  const {harness, chatInnerMiddlewareHelper, scrollContainer, restore, onRenderScrollSet} = makeScrollRestoreHarness();
  const {restoreScroll} = harness.prepareToSaveScroll(true, false, false);
  const restoring = restoreScroll();

  chatInnerMiddlewareHelper.destroy();
  await restoring;
  resizeObserver.flush(scrollContainer);

  expect(restore).not.toHaveBeenCalled();
  expect(onRenderScrollSet).not.toHaveBeenCalled();
});

test('preserves a scroll restore after the queue wait deadline until layout is delivered', async() => {
  vi.useFakeTimers();
  const resizeObserver = captureChatResizeObserver();
  const {
    harness,
    scrollContainer,
    bubble,
    restore,
    onRenderScrollSet,
    prependBubble,
    setBubblePosition,
    setScrollHeight,
    setLayoutDirty,
    getScrollTop
  } = makeScrollRestoreHarness();
  const {restoreScroll} = harness.prepareToSaveScroll(true, false, false);
  prependBubble({top: 60, bottom: 100});
  setBubblePosition({top: 170, bottom: 210});
  setScrollHeight(1050);
  setLayoutDirty(true);
  const restoring = restoreScroll();

  await vi.advanceTimersByTimeAsync(10_000);
  await restoring;

  expect(restore).not.toHaveBeenCalled();
  expect(onRenderScrollSet).not.toHaveBeenCalled();
  expect(resizeObserver.disconnect).not.toHaveBeenCalled();

  setLayoutDirty(false);
  resizeObserver.flush(scrollContainer);
  await Promise.resolve();

  expect(restore).toHaveBeenCalledOnce();
  expect(onRenderScrollSet).toHaveBeenCalledOnce();
  expect(getScrollTop()).toBe(150);
  expect(bubble.getBoundingClientRect().top).toBe(120);
  expect(resizeObserver.disconnect).toHaveBeenCalledOnce();
});

test('coalesces scroll restores when two batches mount before layout delivery', async() => {
  vi.useFakeTimers();
  const resizeObserver = captureChatResizeObserver();
  const {
    harness,
    scrollContainer,
    bubble,
    restore,
    onRenderScrollSet,
    createScrollSaver,
    setBubblePosition,
    setScrollHeight,
    setLayoutDirty,
    getScrollTop,
    prependBubble
  } = makeScrollRestoreHarness();

  const firstBatch = harness.prepareToSaveScroll(true, false, false);
  prependBubble({top: 60, bottom: 100});
  setBubblePosition({top: 160, bottom: 200});
  setScrollHeight(1040);
  setLayoutDirty(true);
  const firstRestore = firstBatch.restoreScroll();

  await vi.advanceTimersByTimeAsync(10_000);
  await firstRestore;

  setLayoutDirty(false);
  const secondBatch = harness.prepareToSaveScroll(true, false, false);
  prependBubble({top: 20, bottom: 60});
  setBubblePosition({top: 190, bottom: 230});
  setScrollHeight(1070);
  setLayoutDirty(true);
  const secondRestore = secondBatch.restoreScroll();

  await vi.advanceTimersByTimeAsync(10_000);
  await secondRestore;
  setLayoutDirty(false);
  resizeObserver.flushAll(scrollContainer);
  await Promise.resolve();

  expect(getScrollTop()).toBe(170);
  expect(bubble.getBoundingClientRect().top).toBe(120);
  expect(createScrollSaver).toHaveBeenCalledOnce();
  expect(resizeObserver.observerCount).toBe(1);
  expect(restore).toHaveBeenCalledOnce();
  expect(onRenderScrollSet).toHaveBeenCalledOnce();
});

test.each([
  ['rights stay the same', true],
  ['send-message rights change', false]
])('handles chat updates when the chat input disappears during permission checks (%s)', async(_scenario, canSendMessages) => {
  const chatId = 777 as ChatId;
  const groupPeerId = chatId.toPeerId(true);
  const input = {canSendPlain: () => true, willSendWebPage: undefined as unknown};
  const chat: any = {
    peerId: groupPeerId,
    type: 'chat',
    input,
    peer: {_: 'chat', pFlags: {}},
    isForum: false,
    canSend: async(permission: string) => {
      chat.input = undefined;
      return permission === 'send_messages' ? canSendMessages : true;
    }
  };
  let chatUpdate: (chatId: ChatId) => Promise<void>;
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    chat,
    chatInner: document.createElement('div'),
    scrollable: {container: document.createElement('div')},
    listenerSetter: {
      add: () => (event: string, callback: (chatId: ChatId) => Promise<void>) => {
        if(event === 'chat_update') chatUpdate = callback;
      }
    },
    viewsMids: new Set(),
    managers: {},
    getMiddleware: () => () => true,
    setupReadMetrics: vi.fn()
  }) as any;
  harness.chatInner.classList.add('has-rights');
  harness.constructPeerHelpers();

  expect(chatUpdate).toBeTypeOf('function');
  await expect(chatUpdate(chatId)).resolves.toBeUndefined();
});

test.each([
  ['a channel', {broadcast: true}],
  ['a gigagroup', {gigagroup: true}]
])('rebuilds the bottom bar of %s once it is joined, though posting rights stay as they were', async(_scenario, pFlags) => {
  const chatId = 777 as ChatId;
  const listeners: {[event: string]: (payload: any) => unknown} = {};
  const finishInput = vi.fn(async() => () => {});
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    chat: {
      peerId: chatId.toPeerId(true),
      type: 'chat',
      input: {canSendPlain: () => false, willSendWebPage: undefined, finishPeerChange: finishInput},
      peer: {_: 'channel', pFlags},
      isForum: false,
      canSend: async() => false
    },
    chatInner: document.createElement('div'),
    scrollable: {container: document.createElement('div')},
    listenerSetter: {add: () => (event: string, callback: (payload: any) => unknown) => listeners[event] = callback},
    viewsMids: new Set(),
    managers: {},
    getMiddleware: () => () => true,
    finishPeerChange: async() => () => {},
    setupReadMetrics: vi.fn()
  }) as any;
  harness.constructPeerHelpers();

  // * in the order a join saves the chat
  await listeners.chat_update(chatId);
  listeners.chat_participation?.({chatId, left: false});
  listeners.chat_participation?.({chatId: 778 as ChatId, left: false});

  expect(finishInput).toHaveBeenCalledTimes(1);
});

test('handles a cancelled quick-reaction sticker render after hover teardown', async() => {
  vi.useFakeTimers();
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  bubble.dataset.peerId = String(peerId);
  bubble.dataset.mid = '1';
  const content = document.createElement('div');
  content.className = 'bubble-content';
  const target = document.createElement('span');
  content.append(target);
  bubble.append(content);

  const message = {_:'message', peerId, id: 1} as any;
  const doc = {id: '42', sticker: 2, attributes: [], thumbs: [], w: 18, h: 18} as any;
  const rejectDownload = (() => {
    let reject!: (error: unknown) => void;
    const promise = new Promise<never>((_resolve, rejectPromise) => {
      reject = rejectPromise;
    });
    return {promise, reject: (error: unknown) => reject(error)};
  })();
  (moduleMocks.apiManagerProxy as any).getCacheContext.mockReturnValue({downloaded: false, url: undefined});
  moduleMocks.downloadMedia.mockReset().mockReturnValue(rejectDownload.promise);

  const middlewareHelper = getMiddleware();
  const harness = Object.assign(Object.create(ChatBubbles.prototype), {
    chat: {
      peerId,
      type: ChatType.Chat,
      selection: {isSelecting: false, canSelectBubble: vi.fn(() => true)},
      getMessage: vi.fn(() => message),
      animationGroup: 'chat'
    },
    managers: {
      appMessagesManager: {getGroupsFirstMessage: vi.fn(async() => message)},
      appReactionsManager: {getAvailableReactionsByMessage: vi.fn(async() => ({reactions: [{_: 'reactionCustomEmoji', document_id: '42'}]}))},
      appEmojiManager: {getCustomEmojiDocument: vi.fn(async() => doc)}
    },
    getMiddleware: () => middlewareHelper.get()
  }) as any;
  const event = new MouseEvent('mousemove');
  Object.defineProperty(event, 'target', {value: target});
  await harness.onBubblesMouseMove(event);
  await vi.advanceTimersByTimeAsync(400);

  expect(moduleMocks.downloadMedia).toHaveBeenCalledOnce();
  const hoverReaction = content.querySelector<HTMLElement>('.bubble-hover-reaction');
  expect(hoverReaction).not.toBeNull();

  const addEventListener = vi.spyOn(HTMLElement.prototype, 'addEventListener');
  const unhandled: unknown[] = [];
  const onUnhandledRejection = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandledRejection);

  try {
    harness.unhoverPrevious();
    vi.useRealTimers();
    rejectDownload.reject({type: 'MIDDLEWARE'});
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(addEventListener).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
  } finally {
    process.off('unhandledRejection', onUnhandledRejection);
    addEventListener.mockRestore();
    vi.useRealTimers();
  }
});

describe('first history page asked for during a peer change', () => {
  const topMid = 100;
  const topFullMid = makeFullMid(peerId, topMid);
  const user = {_: 'user', id: peerId, pFlags: {}};
  const setPeerMirror = (peer: unknown) => {
    (moduleMocks.apiManagerProxy as any).getPeer = vi.fn(() => peer);
  };

  const createHarness = (overrides: Record<string, unknown> = {}) => {
    const getHistory = vi.fn(async() => ({cached: false, result: Promise.resolve({history: [99, 98]})}));
    const harness = Object.assign(Object.create(ChatBubbles.prototype), {
      setPeerTempId: 1,
      isFirstLoad: true,
      bubbleGroups: {groups: []},
      managers: {acknowledged: {appMessagesManager: {getHistory}, appProfileManager: {getPeerSettings: vi.fn(async() => ({cached: false, result: undefined}))}}},
      chat: {
        peerId,
        type: ChatType.Chat,
        isBroadcast: false,
        requestHistoryOptionsPart: {peerId},
        getHistoryStorage: () => ({maxId: topMid, history: {slice: {isEnd: () => false}, findSliceOffset: (): undefined => undefined}}),
        getMessage: vi.fn(() => ({}))
      },
      log: Object.assign(vi.fn(), {warn: vi.fn(), error: vi.fn()}),
      ...overrides
    }) as any;
    return {harness, getHistory, loadCount: getInitialHistoryLoadCount(windowSize.height)};
  };

  beforeEach(() => setPeerMirror(user));
  afterAll(() => setPeerMirror(undefined));

  test('requests the page the open will ask for and hands it to getHistory once', async() => {
    const {harness, getHistory, loadCount} = createHarness();
    harness.prefetchOpenHistory(1, peerId, 0, undefined);

    expect(getHistory).toHaveBeenCalledTimes(1);
    expect(getHistory).toHaveBeenCalledWith(expect.objectContaining({peerId, offsetId: topMid, limit: loadCount, backLimit: 0}));

    harness.performHistoryResult = vi.fn(async() => undefined);
    await harness.getHistory(topFullMid, true, false, topFullMid);
    expect(getHistory).toHaveBeenCalledTimes(1);

    // a later page of the same peer change is a different request
    await harness.getHistory(topFullMid, true, false, topFullMid);
    expect(getHistory).toHaveBeenCalledTimes(2);
  });

  test('plans from the opened peer, not from state the previous peer left behind', () => {
    const {harness, getHistory, loadCount} = createHarness({isFirstLoad: false});
    harness.chat.isBroadcast = true;
    harness.prefetchOpenHistory(1, peerId, 0, undefined);

    expect(getHistory).toHaveBeenCalledWith(expect.objectContaining({limit: loadCount, backLimit: 0}));
  });

  test('does not hand a prefetch to another peer change or another page', () => {
    const {harness, getHistory, loadCount} = createHarness();
    harness.prefetchOpenHistory(1, peerId, 0, undefined);
    const prefetched = harness.historyPrefetch.request;
    getHistory.mockClear();

    // A -> B -> A: the second A is a new peer change with its own tempId
    harness.setPeerTempId = 3;
    harness.requestHistory(topFullMid, loadCount, 0);
    harness.setPeerTempId = 1;
    harness.requestHistory(topFullMid, loadCount + 1, 0);
    harness.requestHistory(makeFullMid(peerId, 50), loadCount, 0);
    expect(getHistory).toHaveBeenCalledTimes(3);
    expect(harness.historyPrefetch.request).toBe(prefetched);

    expect(harness.requestHistory(topFullMid, loadCount, 0)).toBe(prefetched);
    expect(harness.historyPrefetch).toBeUndefined();
  });

  test('asks for nothing once the peer change is superseded', () => {
    const {harness, getHistory} = createHarness({setPeerTempId: 2});
    harness.prefetchOpenHistory(1, peerId, 0, undefined);
    expect(getHistory).not.toHaveBeenCalled();
  });

  test('leaves restricted peers, groups and a missing top message to the regular request', () => {
    const {harness, getHistory} = createHarness();
    setPeerMirror({...user, pFlags: {restricted: true}, restriction_reason: [{_: 'restrictionReason', platform: 'all', reason: 'porn', text: ''}]});
    harness.prefetchOpenHistory(1, peerId, 0, undefined);
    setPeerMirror(undefined);
    harness.prefetchOpenHistory(1, peerId, 0, undefined);
    setPeerMirror(user);
    harness.prefetchOpenHistory(1, (-5) as PeerId, 0, undefined);
    harness.chat.getMessage = vi.fn(() => undefined);
    harness.prefetchOpenHistory(1, peerId, 0, undefined);

    expect(getHistory).not.toHaveBeenCalled();
  });

  test('leaves an open at the unread position to the regular request', () => {
    const {harness, getHistory} = createHarness();
    harness.prefetchOpenHistory(1, peerId, 90, undefined);

    expect(getHistory).not.toHaveBeenCalled();
  });

  test('a prefetch that throws leaves the open to the regular request', () => {
    const failure = new Error('plan failed');
    const {harness, getHistory} = createHarness();
    harness.chat.getMessage = vi.fn(() => { throw failure; });

    expect(() => harness.prefetchOpenHistory(1, peerId, 0, undefined)).not.toThrow();
    expect(harness.log.error).toHaveBeenCalledWith('history prefetch failed:', peerId, failure);
    expect(harness.historyPrefetch).toBeUndefined();
    expect(getHistory).not.toHaveBeenCalled();
  });

  test('a prefetch nobody takes does not leave an unhandled rejection, and says why it failed', async() => {
    const failure = new Error('worker gone');
    const {harness} = createHarness({managers: {acknowledged: {appMessagesManager: {getHistory: vi.fn(() => Promise.reject(failure))}, appProfileManager: {getPeerSettings: vi.fn(async() => ({cached: false, result: undefined}))}}}});
    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandledRejection);
    try {
      harness.prefetchOpenHistory(1, peerId, 0, undefined);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).toEqual([]);
      expect(harness.log.warn).toHaveBeenCalledWith('history prefetch failed:', peerId, expect.anything(), failure);
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });
});

describe('peer changes racing over the prefetched first page', () => {
  const peerA = peerId;
  const peerB = 11 as PeerId;
  const user = (id: PeerId) => ({_: 'user', id, pFlags: {}});

  const createRace = () => {
    const {harness, chat, getHistory1} = makeMountableSetPeerHarness();
    // the real history chain runs: getHistory1 -> getHistory -> requestHistory (prefetched or not)
    delete harness.getHistory1;
    void getHistory1;
    (moduleMocks.apiManagerProxy as any).getPeer = vi.fn((id: PeerId) => user(id));

    const responses: Array<{peer: PeerId, resolve: (mids: number[]) => void, fail: (error: Error) => void}> = [];
    const getHistory = vi.fn((options: {peerId: PeerId}) => new Promise((resolve, reject) => {
      responses.push({
        peer: options.peerId,
        resolve: (mids) => resolve({cached: false, result: Promise.resolve({history: mids})}),
        fail: reject
      });
    }));
    const historyStorage = {maxId: 100, history: {length: 1, slice: {isEnd: () => false}, findSliceOffset: (): undefined => undefined}};
    const peerChanges: Array<() => void> = [];
    const rendered: Array<{peer: PeerId, mids: number[]}> = [];

    Object.assign(chat, {
      type: ChatType.Chat,
      getHistoryStorage: () => historyStorage,
      getDialogOrTopic: vi.fn(async() => undefined),
      getMessage: vi.fn(() => ({})),
      onChangePeer: vi.fn(() => new Promise<void>((resolve) => peerChanges.push(resolve)))
    });
    Object.defineProperty(chat, 'requestHistoryOptionsPart', {get: () => ({peerId: chat.peerId})});
    Object.assign(harness, {
      bubbleGroups: {groups: []},
      historyRetries: [],
      loadMoreHistory: vi.fn(),
      isFirstLoad: false,
      getMiddleware: (extra?: () => boolean) => {
        const generation = harness.setPeerTempId;
        return () => harness.setPeerTempId === generation && (!extra || extra());
      },
      performHistoryResult: vi.fn(async(historyResult: {history: number[]}) => {
        rendered.push({peer: chat.peerId, mids: [...historyResult.history]});
      })
    });
    harness.log.warn = vi.fn();
    harness.log.error = vi.fn();
    harness.managers.acknowledged = {appMessagesManager: {getHistory}, appProfileManager: {getPeerSettings: vi.fn(async() => ({cached: false, result: undefined}))}};
    harness.managers.appMessagesManager.getReadMaxIdIfUnread = vi.fn(async() => 0);

    const open = (peer: PeerId, samePeer = false) => {
      chat.peerId = peer;
      const promise = harness.setPeer({peerId: peer, samePeer, sameSearch: false});
      promise.catch(noopCatch);
      return promise;
    };
    return {harness, chat, getHistory, responses, peerChanges, rendered, open};
  };
  const noopCatch = (): undefined => undefined;
  afterAll(() => {
    (moduleMocks.apiManagerProxy as any).getPeer = vi.fn();
  });

  test('B then A again: only the current A renders, and nothing is asked for twice', async() => {
    const {harness, getHistory, responses, peerChanges, rendered, open} = createRace();

    const firstA = open(peerA);
    await vi.waitFor(() => expect(responses).toHaveLength(1));
    const toB = open(peerB);
    await vi.waitFor(() => expect(responses).toHaveLength(2));
    const secondA = open(peerA);
    await vi.waitFor(() => expect(responses).toHaveLength(3));
    expect(responses.map(({peer}) => peer)).toEqual([peerA, peerB, peerA]);

    // the stale prefetches answer first, the current one last
    responses[0].resolve([901]);
    responses[1].resolve([902]);
    peerChanges.forEach((resolve) => resolve());
    await Promise.all([firstA, toB]).catch(noopCatch);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(rendered).toEqual([]);

    responses[2].resolve([903]);
    await secondA;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(rendered).toEqual([{peer: peerA, mids: [100, 903]}]);
    expect(getHistory).toHaveBeenCalledTimes(3);
    expect(harness.historyPrefetch).toBeUndefined();
  });

  test('a switch while the old peer is still cleaning up renders only the new peer', async() => {
    const {getHistory, responses, peerChanges, rendered, open} = createRace();

    const toA = open(peerA);
    await vi.waitFor(() => expect(responses).toHaveLength(1));
    // A's change finishes and its response is in flight when the user moves to B
    peerChanges[0]();
    const toB = open(peerB);
    await vi.waitFor(() => expect(responses).toHaveLength(2));

    responses[0].resolve([901]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    responses[1].resolve([902]);
    peerChanges[1]();
    await Promise.all([toA.catch(noopCatch), toB]);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(rendered).toEqual([{peer: peerB, mids: [100, 902]}]);
    expect(getHistory).toHaveBeenCalledTimes(2);
  });

  test('a synchronous prefetch failure falls back to the regular history request', async() => {
    const {harness, peerChanges, rendered, open} = createRace();
    const failure = new Error('request failed');
    const requestHistory = vi.fn()
      .mockImplementationOnce(() => { throw failure; })
      .mockImplementation(() => ({cached: false, result: Promise.resolve({history: [903]})}));
    harness.requestHistory = requestHistory;

    const opening = open(peerA);
    await vi.waitFor(() => expect(requestHistory).toHaveBeenCalledTimes(1));
    expect(harness.log.error).toHaveBeenCalledWith('history prefetch failed:', peerA, failure);
    expect(harness.historyPrefetch).toBeUndefined();

    peerChanges[0]();
    await vi.waitFor(() => expect(requestHistory).toHaveBeenCalledTimes(2));
    await opening;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(requestHistory).toHaveBeenCalledTimes(2);
    expect(rendered).toEqual([{peer: peerA, mids: [100, 903]}]);
  });

  test('a second open of the same peer never takes the first open\'s request', async() => {
    const {getHistory, responses, peerChanges, rendered, open} = createRace();

    const first = open(peerA);
    await vi.waitFor(() => expect(responses).toHaveLength(1));
    // the second open cannot be predicted (the mirror has no peer), so it asks for itself
    (moduleMocks.apiManagerProxy as any).getPeer = vi.fn();
    const second = open(peerA);
    peerChanges.forEach((resolve) => resolve());
    await vi.waitFor(() => expect(responses).toHaveLength(2));
    expect(getHistory).toHaveBeenCalledTimes(2);

    responses[0].resolve([901]);
    await Promise.all([first.catch(noopCatch)]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(rendered).toEqual([]);

    responses[1].resolve([903]);
    await second;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(rendered).toEqual([{peer: peerA, mids: [100, 903]}]);
  });
  test.each([['prefetched', true], ['plain', false]])('a failed %s page fails the open the same way and renders nothing', async(_, predictable) => {
    const {harness, responses, peerChanges, rendered, open} = createRace();
    if(!predictable) (moduleMocks.apiManagerProxy as any).getPeer = vi.fn();
    const failure = new Error('history failed');

    const opening = open(peerA);
    peerChanges.forEach((resolve) => resolve());
    await vi.waitFor(() => expect(responses).toHaveLength(1));
    responses[0].fail(failure);

    await expect(opening).rejects.toBe(failure);
    expect(rendered).toEqual([]);
    expect(harness.log.error).toHaveBeenCalledWith('history load failed:', peerA, true, failure);
  });

  test('an open of the same peer asks for the page once and never prefetches', async() => {
    const {harness, getHistory, responses, rendered, open} = createRace();
    harness.getBubbleByPoint = vi.fn(() => undefined);

    const opening = open(peerA, true);
    await vi.waitFor(() => expect(responses).toHaveLength(1));
    expect(harness.historyPrefetch).toBeUndefined();
    responses[0].resolve([901]);
    await opening;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(getHistory).toHaveBeenCalledTimes(1);
    expect(rendered).toEqual([{peer: peerA, mids: [100, 901]}]);
  });
});

describe('building the chat parts ahead of the first open', () => {
  const createChat = () => {
    const init = vi.fn();
    const chat = Object.assign(Object.create(Chat.prototype), {
      init,
      container: document.createElement('div'),
      isPreview: false
    }) as any;
    return {chat, init};
  };

  const runIdle = () => {
    const callbacks: Array<() => void> = [];
    vi.stubGlobal('requestIdleCallback', vi.fn((callback: () => void) => callbacks.push(callback)));
    Object.defineProperty(window, 'requestIdleCallback', {configurable: true, value: (globalThis as any).requestIdleCallback});
    return () => callbacks.splice(0).forEach((callback) => callback());
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    delete (window as any).requestIdleCallback;
  });

  test('builds once when idle, stays hidden and does not count as an opened chat', () => {
    const flush = runIdle();
    const {chat, init} = createChat();
    const preparedPart = document.createElement('div');
    init.mockImplementation(() => chat.container.append(preparedPart));
    document.body.append(chat.container);
    const nodeCount = document.body.querySelectorAll('*').length;
    chat.buildPartsWhenIdle();

    expect(init).not.toHaveBeenCalled();
    expect(chat.container.hidden).toBe(true);
    flush();
    expect(init).toHaveBeenCalledTimes(1);
    expect(chat.init).toBeNull();
    expect(chat.inited).toBeFalsy();
    expect(chat.container.childNodes).toHaveLength(0);
    expect(preparedPart.isConnected).toBe(false);
    expect(document.body.querySelectorAll('*')).toHaveLength(nodeCount);

    chat.buildParts();
    expect(init).toHaveBeenCalledTimes(1);
    expect(chat.container.firstChild).toBe(preparedPart);
    expect(document.body.querySelectorAll('*')).toHaveLength(nodeCount + 1);
  });

  test('keeps the real ChatInput video overlay detached until the first open', () => {
    const flush = runIdle();
    const {chat, init} = createChat();
    const newMessageWrapper = document.createElement('div');
    const btnSendContainer = document.createElement('div');
    newMessageWrapper.append(btnSendContainer);
    const input = new ChatInput(chat, {} as any, {} as any, 'chat-input-main');
    Object.assign(input, {newMessageWrapper, btnSendContainer});
    chat.input = input;
    init.mockImplementation(() => (input as any).constructRecorder());
    const overlayRoot = getOverlayRoot();
    document.body.append(chat.container);
    const documentNodeCount = document.body.querySelectorAll('*').length;
    const overlayChildCount = overlayRoot.childNodes.length;
    nativeVideoRecorderMock.supported = true;

    try {
      chat.buildPartsWhenIdle();
      flush();

      expect(document.body.querySelectorAll('*')).toHaveLength(documentNodeCount);
      expect(overlayRoot.childNodes).toHaveLength(overlayChildCount);
      expect(overlayRoot.querySelector('.video-recording-stage')).toBeNull();

      chat.buildParts();

      expect(overlayRoot.childNodes).toHaveLength(overlayChildCount + 1);
      expect(overlayRoot.querySelector('.video-recording-stage')).not.toBeNull();
    } finally {
      (input as any).recordingController?.destroy();
      nativeVideoRecorderMock.supported = false;
    }
  });

  test('does not build twice when the first open comes before the idle moment', () => {
    const flush = runIdle();
    const {chat, init} = createChat();
    chat.buildPartsWhenIdle();
    chat.buildParts();
    flush();

    expect(init).toHaveBeenCalledTimes(1);
  });

  test('a failing idle build is logged and left to the first open to retry', () => {
    const flush = runIdle();
    const failure = new Error('init failed');
    const {chat, init} = createChat();
    init.mockImplementation(() => { throw failure; });
    chat.log = {error: vi.fn()};
    chat.buildPartsWhenIdle();

    expect(flush).not.toThrow();
    expect(chat.log.error).toHaveBeenCalledWith('could not build the chat parts ahead of the open:', failure);
    expect(chat.init).toBe(init);
    expect(() => chat.buildParts()).toThrow(failure);
    expect(init).toHaveBeenCalledTimes(2);
  });

  test('a preview chat is left alone', () => {
    const flush = runIdle();
    const {chat, init} = createChat();
    chat.isPreview = true;
    chat.buildPartsWhenIdle();
    flush();

    expect(init).not.toHaveBeenCalled();
    expect(chat.container.hidden).toBe(false);
  });
});

describe('looking up where a peer migrated to', () => {
  const lookup = (peer: PeerId) => {
    const getPeerMigratedTo = vi.fn(async() => undefined as PeerId | undefined);
    const result = (AppImManager.prototype as any).getMigratedPeerId.call({managers: {appPeersManager: {getPeerMigratedTo}}}, peer);
    return {result, getPeerMigratedTo};
  };

  test('skips the worker for a user and for no peer', async() => {
    expect(await lookup(peerId).result).toBeUndefined();
    expect(lookup(peerId).getPeerMigratedTo).not.toHaveBeenCalled();
    expect(lookup(0 as PeerId).getPeerMigratedTo).not.toHaveBeenCalled();
  });

  test('still asks for a group', async() => {
    const group = (-20) as PeerId;
    const {result, getPeerMigratedTo} = lookup(group);
    await result;
    expect(getPeerMigratedTo).toHaveBeenCalledWith(group);
  });
});

describe('typing anywhere', () => {
  const canTypeIntoChat = (chat: unknown, isTargetAnInput = false) =>
    (AppImManager.prototype as any).canTypeIntoChat.call({tabId: 1}, chat, document.body, isTargetAnInput) as boolean;
  const makeChat = (chatPeerId: PeerId | 0) => ({
    peerId: chatPeerId,
    input: {messageInput: {isContentEditable: true}, recording: false},
    selection: {isSelecting: false}
  });

  test('goes to the input of a chat with an open peer', () => {
    expect(canTypeIntoChat(makeChat(peerId))).toBe(true);
  });

  test('does not go to a chat that was built but never opened', () => {
    expect(canTypeIntoChat(makeChat(0))).toBe(false);
  });

  test('keeps the other conditions', () => {
    expect(canTypeIntoChat(makeChat(peerId), true)).toBe(false);
    expect(canTypeIntoChat({...makeChat(peerId), selection: {isSelecting: true}})).toBe(false);
    expect(canTypeIntoChat({...makeChat(peerId), input: {messageInput: {isContentEditable: true}, recording: true}})).toBe(false);
    expect(canTypeIntoChat({peerId, selection: {isSelecting: false}})).toBe(false);
  });
});

describe('a custom emoji the server does not have', () => {
  test('opens no emoji pack', () => {
    const emoji = document.createElement('span');
    emoji.dataset.docId = '42';
    // * a thenable that answers at once, so that a throw reaches the caller
    const getCustomEmojiDocument = () => ({then: (callback: (doc: undefined) => void) => callback(undefined)});

    expect(() => (ChatBubbles.prototype as any).openEmojiPackByTarget.call({
      managers: {appEmojiManager: {getCustomEmojiDocument}},
      chat: {}
    }, emoji)).not.toThrow();
  });

  test('leaves the hover reaction button empty', async() => {
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    bubble.dataset.mid = '1';
    bubble.dataset.peerId = '1';
    const content = document.createElement('div');
    content.className = 'bubble-content';
    bubble.append(content);

    const getCustomEmojiDocument = vi.fn(() => Promise.resolve(undefined));
    const context = {
      chat: {
        type: ChatType.Chat,
        selection: {isSelecting: false, canSelectBubble: () => true},
        getMessage: () => ({_: 'message', pFlags: {}, mid: 1, peerId: 1})
      },
      peerId: 1,
      unhoverPrevious: vi.fn(),
      getMiddleware: () => getMiddleware().get(),
      managers: {
        appMessagesManager: {getGroupsFirstMessage: (message: unknown) => Promise.resolve(message)},
        appReactionsManager: {getAvailableReactionsByMessage: () => Promise.resolve({
          reactions: [{_: 'reactionCustomEmoji', document_id: '42'}]
        })},
        appEmojiManager: {getCustomEmojiDocument}
      }
    } as any;

    await (ChatBubbles.prototype as any).onBubblesMouseMove.call(context, {target: content});
    await vi.waitFor(() => expect(getCustomEmojiDocument).toHaveBeenCalled(), {timeout: 10_000});
    await getCustomEmojiDocument.mock.results[0].value; // the button asked first, so it has had it

    const sticker = content.querySelector('.bubble-hover-reaction-sticker');
    expect(sticker).not.toBeNull();
    expect(sticker.hasAttribute('aria-hidden')).toBe(false);
    expect(sticker.childElementCount).toBe(0);
  });
});
