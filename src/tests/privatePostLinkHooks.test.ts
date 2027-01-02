import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {encodeFragmentLink} from '@/tests/helpers/fragmentLink';
import Chat from '@components/chat/chat';
import DialogsStorage from '@lib/storages/dialogs';
import internalLinkProcessor from '@lib/internalLinkProcessor';
import appImManager, {AppImManager} from '@lib/appImManager';
import deferredPromise from '@helpers/cancellablePromise';
import rootScope from '@lib/rootScope';
import {openBotAddToChatLink} from '@lib/openChatInvitePopup';
import {PEER_CHANGED_ERROR} from '@components/chat/peerChangedError';
import {setCurrentAccount} from '@lib/accounts/getCurrentAccount';
import {openPrivatePostLink} from '@lib/openPrivatePostLink';
import {CROSS_SERVER_PROFILE_CONTEXT_KEY} from '@config/serverHost';
import * as code from '@lib/fragmentLinkOpen';
import * as fragmentLinks from '@lib/fragmentLinks';
import appNavigationController from '@components/appNavigationController';
import appSidebarRight from '@components/sidebarRight';
import wrapRichText from '@lib/richTextProcessor/wrapRichText';
import mediaSizes from '@helpers/mediaSizes';
import {navigateAuth} from '@/pages/authFlow';

/** What opening a private post link relies on in the chat list's storage, the chat and the link processor */

const mocks = vi.hoisted(() => ({toastNew: vi.fn(), loadFragmentLinks: vi.fn(), showAddBotToChat: vi.fn(), showStickers: vi.fn()}));
vi.mock('@components/popups/stickers', () => ({default: mocks.showStickers}));
vi.mock('@components/popups/addBotToChat', () => ({default: mocks.showAddBotToChat}));
vi.mock('@components/toast', () => ({toast: mocks.toastNew, toastNew: mocks.toastNew}));
vi.mock('@helpers/loadFragmentLinks', async(importOriginal) => ({
  ...await importOriginal<typeof import('@helpers/loadFragmentLinks')>(),
  loadFragmentLinks: mocks.loadFragmentLinks
}));

beforeEach(() => vi.clearAllMocks());

describe('the server\'s list of chats', () => {
  function storage(invokeApi: (...args: any[]) => Promise<any>) {
    return Object.assign(Object.create(DialogsStorage.prototype), {
      // saved on an earlier run: it must not stand for the server's answer
      allDialogsLoaded: {0: true, 1: true},
      apiManager: {invokeApi},
      appPeersManager: {saveApiPeers: vi.fn(), mirrorApiPeers: vi.fn(), getInputPeerById: vi.fn()},
      rootScope: {collectBroadcastEvents: (_: unknown, callback: () => void) => callback()},
      log: Object.assign(vi.fn(), {error: vi.fn()})
    }) as DialogsStorage;
  }

  const page = {_: 'messages.dialogs', dialogs: [] as unknown[], messages: [] as unknown[], chats: [{_: 'channel', id: 42}], users: [] as unknown[]};

  // a member added while the app was closed is only there
  it('is asked of the server even when all chats were saved as loaded, and its chats are saved', async() => {
    const invoke = vi.fn(async() => page);
    const dialogs = storage(invoke);

    await dialogs.getServerChannelsMissingLocally(true);

    expect(invoke).toHaveBeenCalledWith('messages.getDialogs', expect.objectContaining({offset_id: 0}));
    expect((dialogs as any).appPeersManager.saveApiPeers).toHaveBeenCalledWith(page, undefined, expect.anything(), expect.anything());
  });
});

describe('a chat that fails to open', () => {
  async function failToOpen(quiet?: boolean) {
    const chat = Object.assign(Object.create(Chat.prototype), {
      peerId: -42,
      container: document.createElement('div'),
      input: {finishPeerChange: async(): Promise<undefined> => undefined, failPeerChange: vi.fn()},
      handleBackgrounds: async(): Promise<undefined> => undefined,
      cleanup: vi.fn(),
      log: Object.assign(vi.fn(), {error: vi.fn(), warn: vi.fn()})
    }) as Chat;
    const prepared = await chat.finishPeerChange({peerId: chat.peerId, middleware: () => true, deferUiCallbacks: true, quiet});
    (prepared as any).failPeerChange();
    await new Promise((resolve) => setTimeout(resolve, 50));
    return chat;
  }

  it('says so itself', async() => {
    await failToOpen();

    expect(mocks.toastNew).toHaveBeenCalledTimes(1);
  });

  it('says nothing of its own when the caller reports the failure', async() => {
    const chat = await failToOpen(true);

    expect(chat.peerChangeFailed).toBe(true);
    expect(mocks.toastNew).not.toHaveBeenCalled();
  });
});

it.each([[true, 0], [false, 1]])('opens nothing for a caller that has given up: %s', async(dropped, opened) => {
  const manager = Object.assign(Object.create(AppImManager.prototype), {
    chats: [{inited: false}],
    getPeerMigratedTo: (): undefined => undefined,
    isSamePeer: () => true,
    spliceChats: vi.fn(),
    setPeer: vi.fn()
  }) as AppImManager;

  const ask = vi.fn(() => dropped);

  await manager.setInnerPeer({peerId: -42 as PeerId, dropped: ask});

  expect(ask).toHaveBeenCalledWith(expect.objectContaining({peerId: -42}));
  expect(manager.setPeer).toHaveBeenCalledTimes(opened);
});

// * the only chat of a narrow screen stays as it was when its link is given up
it.each([
  ['while the background gets ready', 'background', [0, 0]],
  ['between the two changes of screen', 'tab', [1, 0]]
])('shows no chat for a caller that gives up %s', async(_, when, changes) => {
  const background = deferredPromise<void>();
  const chat = {setPeer: async() => ({cached: false, promise: Promise.resolve()})};
  let given = false;
  const manager = Object.assign(Object.create(AppImManager.prototype), {
    chats: [chat],
    managers: {},
    appChatBackground: {getReadyPromise: () => background},
    getPeerMigratedTo: async(): Promise<void> => undefined,
    isSamePeer: () => false,
    selectTab: vi.fn(() => {
      if(when === 'tab') given = true;
    }),
    chatsSelectTab: vi.fn(),
    log: Object.assign(vi.fn(), {error: vi.fn()})
  }) as any;

  const shown = manager.setPeer({peerId: -42 as PeerId, waitForRender: true, dropped: () => given});
  await new Promise((resolve) => setTimeout(resolve, 10));
  if(when === 'background') given = true;
  background.resolve();
  await shown;

  expect([manager.selectTab.mock.calls.length, manager.chatsSelectTab.mock.calls.length]).toEqual(changes);
});

it('does not replay a jump that waited for the chat to open once its link has been given up', async() => {
  const opening = deferredPromise<void>();
  const chat = Object.assign(Object.create(Chat.prototype), {
    inited: true,
    peerId: -42,
    setPeerPromise: opening,
    setPeerPromiseStartedAt: Date.now(),
    openingPeer: true,
    appImManager: {isSamePeer: () => true},
    log: Object.assign(vi.fn(), {error: vi.fn(), warn: vi.fn()})
  }) as Chat;
  Object.defineProperty(chat, 'openingPeer', {value: true});
  let given = false;
  const queued = chat.setPeer({peerId: -42 as PeerId, lastMsgId: 2, waitForRender: true, dropped: () => given} as any);
  const replay = vi.spyOn(chat, 'setPeer');

  given = true;
  opening.resolve();

  await expect(queued).rejects.toBe(PEER_CHANGED_ERROR);
  expect(replay).not.toHaveBeenCalled();
});

// * the first link of a run loads the code for private posts, which can stall or fail
describe('a private post link whose code is still loading', () => {
  const link = {_: 'internalLinkTypePrivatePost', channel: '42', post: '2'} as any;
  // * a type 3 fragment link: channel 42, post 2
  const fragment = encodeFragmentLink({type: 3, channelId: BigInt(42), messageId: BigInt(2)});
  let load: ReturnType<typeof deferredPromise<any>>;
  let open: ReturnType<typeof vi.fn>;
  let code: any;
  let chat: {bubbles: {peerChangeId: number}};

  const ways: [string, () => void][] = [
    ['a click', () => void internalLinkProcessor.processPrivatePostLink(link)],
    ['the address bar', () => {
      const manager = appImManager as any;
      manager.startupLink = {phase: 'starting', sequence: 0};
      manager.onFragmentLinksStartupReady();
      manager.loadFragmentRoute(fragment, true);
    }]
  ];

  // * the app's own handlers for its links
  beforeAll(() => internalLinkProcessor.construct({
    apiManager: {getConfig: async() => ({me_url_prefix: 'https://t.me/'})}
  } as any));

  beforeEach(() => {
    vi.useFakeTimers();
    setCurrentAccount(1);
    load = deferredPromise();
    open = vi.fn();
    code = {openPrivatePostLink: open, routeFragmentHash: open};
    mocks.loadFragmentLinks.mockReturnValue(load);
    chat = {bubbles: {peerChangeId: 0}};
    Object.assign(appImManager as any, {chats: [chat], log: {error: vi.fn()}});
  });

  afterEach(() => {
    setCurrentAccount(1);
    vi.useRealTimers();
  });

  describe.each(ways)('from %s', (_, ask) => {
    // * at boot the first chat builds its parts when the app is idle
    it('opens when the chat built its parts while the code was on its way', async() => {
      const bare: {bubbles?: {peerChangeId: number}} = {};
      (appImManager as any).chats = [bare];
      ask();
      bare.bubbles = {peerChangeId: 0};
      load.resolve(code);
      await vi.advanceTimersByTimeAsync(0);

      expect(open).toHaveBeenCalledTimes(1);
    });

    it('opens once the code is there, and tells it when the link was asked for', async() => {
      const askedAt = Date.now();
      let told: number;
      open.mockImplementation(() => told = (appImManager as any).linkAskedAt);
      ask();
      await vi.advanceTimersByTimeAsync(10_000);
      load.resolve(code);
      await vi.advanceTimersByTimeAsync(0);

      expect(open).toHaveBeenCalledTimes(1);
      expect(mocks.toastNew).not.toHaveBeenCalled();
      expect(told).toBe(askedAt);
      // * a link opened by other means later has a time of its own
      expect((appImManager as any).linkAskedAt).toBeUndefined();
    });

    it.each([
      ['the account is switched', () => setCurrentAccount(2)],
      ['another chat is opened', () => void ++chat.bubbles.peerChangeId],
      // * it changes no chat
      ['a link that only shows a popup is opened', () => {
        appImManager.openUrl('https://t.me/addstickers/pack');
        expect(mocks.showStickers).toHaveBeenCalled();
      }]
    ])('does and says nothing when %s before the code arrives, or fails to', async(_, leave) => {
      ask();
      leave();
      load.resolve(code);
      await vi.advanceTimersByTimeAsync(0);

      load = deferredPromise();
      mocks.loadFragmentLinks.mockReturnValue(load);
      setCurrentAccount(1);
      ask();
      leave();
      load.reject(new TypeError('Failed to fetch dynamically imported module'));
      await vi.advanceTimersByTimeAsync(20_000);

      expect(open).not.toHaveBeenCalled();
      expect(mocks.toastNew).not.toHaveBeenCalled();
      expect((appImManager as any).log.error).toHaveBeenCalledWith(expect.anything(), expect.any(TypeError));
    });

    it.each([
      ['arrives', () => load.resolve(code)],
      ['fails', () => load.reject(new TypeError('Failed to fetch dynamically imported module'))]
    ])('shows the general message once at 15 seconds, and nothing when the code %s later', async(_, late) => {
      ask();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(mocks.toastNew.mock.calls).toEqual([[{langPackKey: 'Error.AnError'}]]);

      late();
      await vi.advanceTimersByTimeAsync(20_000);

      expect(open).not.toHaveBeenCalled();
      expect(mocks.toastNew).toHaveBeenCalledTimes(1);
    });

    it('shows the general message when the code cannot load', async() => {
      ask();
      load.reject(new TypeError('Failed to fetch dynamically imported module'));
      await vi.advanceTimersByTimeAsync(0);

      expect(mocks.toastNew.mock.calls).toEqual([[{langPackKey: 'Error.AnError'}]]);
    });
  });

  describe('in the address bar of a page that is starting', () => {
    const manager = appImManager as any;
    const general = [[{langPackKey: 'Error.AnError'}]];
    const start = () => manager.onFragmentLinksStartupReady();
    const ask = (code = fragment) => {
      history.replaceState(null, '', '/' + code);
      manager.onHashChange(true);
    };

    beforeEach(() => {
      manager.startupLink = {phase: 'starting', sequence: 0};
      manager.startupReady = deferredPromise<void>();
    });

    afterEach(() => history.replaceState(null, '', '/'));

    it.each([
      ['its code never arrives', () => {}],
      ['the app does not start', () => load.resolve(code)]
    ])('shows the general message once at 15 seconds and keeps the link when %s', async(_, arrive) => {
      ask();
      arrive();
      await vi.advanceTimersByTimeAsync(14_999);
      expect(mocks.toastNew).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(mocks.toastNew.mock.calls).toEqual(general);

      start();
      load.resolve(code);
      await vi.advanceTimersByTimeAsync(20_000);

      expect(open).not.toHaveBeenCalled();
      expect(mocks.toastNew).toHaveBeenCalledTimes(1);
      expect(location.hash).toBe(fragment);
    });

    it('opens once the app has started, with its 15 seconds counted from the start', async() => {
      const askedAt = Date.now();
      let told: number;
      open.mockImplementation(() => told = manager.linkAskedAt);
      ask();
      load.resolve(code);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(open).not.toHaveBeenCalled();

      start();
      await vi.advanceTimersByTimeAsync(0);

      expect(open).toHaveBeenCalledTimes(1);
      expect(told).toBe(askedAt);
      expect(mocks.toastNew).not.toHaveBeenCalled();
    });

    it('shows the general message at once when its code cannot load', async() => {
      ask();
      load.reject(new TypeError('Failed to fetch dynamically imported module'));
      await vi.advanceTimersByTimeAsync(0);

      expect(mocks.toastNew.mock.calls).toEqual(general);
    });

    // * the waits before the app was loaded are part of the link's time
    it('counts what the start took for the link before the app', async() => {
      (globalThis as any).__TEAGRAM_LINK_ASKED_AT__ = Date.now() - 10_000;
      ask();
      await vi.advanceTimersByTimeAsync(4_999);
      expect(mocks.toastNew).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(mocks.toastNew.mock.calls).toEqual(general);

      // * only the link the start was made for
      mocks.toastNew.mockClear();
      ask(encodeFragmentLink({type: 3, channelId: BigInt(42), messageId: BigInt(3)}));
      await vi.advanceTimersByTimeAsync(14_999);
      expect(mocks.toastNew).not.toHaveBeenCalled();
    });

    it('shows the general message and opens nothing when the start used up the link\'s time', async() => {
      (globalThis as any).__TEAGRAM_LINK_ASKED_AT__ = Date.now() - 20_000;
      load.resolve(code);
      start();
      ask();
      await vi.advanceTimersByTimeAsync(20_000);

      expect(open).not.toHaveBeenCalled();
      expect(mocks.toastNew.mock.calls).toEqual(general);
      expect(location.hash).toBe(fragment);
    });

    // * signing in takes the user's time, not the link's
    it('does not count a sign-in for the link', () => {
      (globalThis as any).__TEAGRAM_LINK_ASKED_AT__ = Date.now();

      navigateAuth({name: 'signIn'});

      // * 0 is no time: the app gives the link its own
      expect((globalThis as any).__TEAGRAM_LINK_ASKED_AT__).toBe(0);
      delete (globalThis as any).__TEAGRAM_LINK_ASKED_AT__;
    });

    // * a tab opened for a linked server looks up first whether it may route the link
    describe('and holds a linked server\'s profile', () => {
      let lookup: ReturnType<typeof deferredPromise<void>>;

      beforeEach(() => {
        lookup = deferredPromise();
        sessionStorage.setItem(CROSS_SERVER_PROFILE_CONTEXT_KEY, JSON.stringify({host: 'linked.example', ready: true}));
        vi.resetModules();
        vi.doMock('@lib/crossServerFragment', async(importOriginal) => {
          const original = await importOriginal();
          await lookup;
          return original;
        });
      });

      afterEach(async() => {
        lookup.resolve();
        await vi.dynamicImportSettled();
        vi.doUnmock('@lib/crossServerFragment');
        sessionStorage.clear();
      });

      it('counts the 15 seconds from the link while that lookup stalls', async() => {
        ask();
        await vi.advanceTimersByTimeAsync(15_000);
        expect(mocks.toastNew.mock.calls).toEqual(general);

        start();
        load.resolve(code);
        lookup.resolve();
        await vi.dynamicImportSettled();
        await vi.advanceTimersByTimeAsync(20_000);

        expect(open).not.toHaveBeenCalled();
        expect(mocks.toastNew).toHaveBeenCalledTimes(1);
        expect(location.hash).toBe(fragment);
      });

      it('hands what is left of them on once that lookup is done', async() => {
        const askedAt = Date.now();
        let told: number;
        open.mockImplementation(() => told = manager.linkAskedAt);
        start();
        ask();
        await vi.advanceTimersByTimeAsync(10_000);
        lookup.resolve();
        await vi.waitFor(() => expect(mocks.loadFragmentLinks).toHaveBeenCalled());
        load.resolve(code);
        await vi.advanceTimersByTimeAsync(0);

        expect(open).toHaveBeenCalledTimes(1);
        expect(told).toBe(askedAt);
        expect(mocks.toastNew).not.toHaveBeenCalled();
      });

      it('gives its code no more than what is left of them', async() => {
        const askedAt = Date.now();
        start();
        ask();
        await vi.advanceTimersByTimeAsync(10_000);
        lookup.resolve();
        await vi.waitFor(() => expect(mocks.loadFragmentLinks).toHaveBeenCalled());
        // * the wait above moves the clock a little itself
        await vi.advanceTimersByTimeAsync(askedAt + 15_000 - Date.now());

        expect(mocks.toastNew.mock.calls).toEqual(general);
      });
    });

    it('does and says nothing for a link the start has already told of', async() => {
      (globalThis as any).__TEAGRAM_LINK_ASKED_AT__ = -1;
      ask();
      start();
      load.resolve(code);
      await vi.advanceTimersByTimeAsync(20_000);

      expect(open).not.toHaveBeenCalled();
      expect(mocks.toastNew).not.toHaveBeenCalled();
      expect(location.hash).toBe(fragment);
      expect((globalThis as any).__TEAGRAM_LINK_ASKED_AT__).toBeUndefined();
    });

    // * the time is a private post's: a link that names a server takes none of it over
    it.each([
      ['a time', () => Date.now() - 20_000],
      ['a time already told of', () => -1]
    ])('gives a link that names a server its own 15 seconds, not %s left behind', async(_, left) => {
      (globalThis as any).__TEAGRAM_LINK_ASKED_AT__ = left();
      const askedAt = Date.now();
      let told: number;
      open.mockImplementation(() => told = manager.linkAskedAt);
      start();
      ask(encodeFragmentLink({type: 3, host: 'chat.example', channelId: BigInt(42), messageId: BigInt(3)}));
      load.resolve(code);
      await vi.advanceTimersByTimeAsync(0);

      expect(open).toHaveBeenCalledTimes(1);
      expect(told).toBe(askedAt);
      expect(mocks.toastNew).not.toHaveBeenCalled();
      expect((globalThis as any).__TEAGRAM_LINK_ASKED_AT__).toBeUndefined();
    });

    it('speaks for the newer of two links alone', async() => {
      ask();
      await vi.advanceTimersByTimeAsync(5_000);
      ask(encodeFragmentLink({type: 3, channelId: BigInt(42), messageId: BigInt(3)}));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(mocks.toastNew).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(5_000);
      expect(mocks.toastNew.mock.calls).toEqual(general);
    });
  });
});

describe('a private post link still being read', () => {
  const manager = appImManager as any;
  let read: ReturnType<typeof deferredPromise<void>>;
  let op: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    setCurrentAccount(1);
    read = deferredPromise();
    manager.startupLink = {phase: 'ready', sequence: 0};
    Object.assign(manager, {chats: [{peerId: 0, bubbles: {peerChangeId: 0}}], log: Object.assign(vi.fn(), {error: vi.fn()})});
    op = vi.spyOn(manager, 'op').mockResolvedValue(undefined);
    // * the route that takes its place takes long to resolve
    vi.spyOn(manager, 'openUsername').mockImplementation(() => new Promise(() => {}));
    rootScope.managers = {
      appUsersManager: {isBotforum: async() => false, getUser: async(): Promise<void> => undefined},
      appChatsManager: {getChat: async() => ({_: 'channel', id: 42})},
      appMessagesIdsManager: {generateMessageId: async(id: number) => id},
      appMessagesManager: {
        getMessageByPeer: async(): Promise<void> => undefined,
        requestHistory: () => read
      }
    } as any;
  });

  afterEach(async() => {
    read.resolve();
    await vi.advanceTimersByTimeAsync(20_000);
    history.replaceState(null, '', '/');
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function openThenType(hash: string) {
    void openPrivatePostLink({_: 'internalLinkTypePrivatePost', channel: '42', post: '2'} as any);
    await vi.advanceTimersByTimeAsync(0);
    history.replaceState(null, '', '/' + hash);
    manager.onHashChange();
    read.resolve();
    await vi.advanceTimersByTimeAsync(0);
  }

  // * it does so only for a channel it may read
  it('opens the post of a channel that was held as forbidden but whose history the server gives', async() => {
    const OFFSET = 0x100000000;
    let held: any = {_: 'channelForbidden', id: 42};
    const getMountedBubble = vi.fn(async() => ({}));
    const setInnerPeer = vi.spyOn(manager, 'setInnerPeer').mockResolvedValue(undefined);
    op.mockRestore();
    manager.chats[0].bubbles.getMountedBubble = getMountedBubble;
    Object.assign(rootScope.managers.appChatsManager, {getChat: async() => held, getChannels: async(): Promise<void> => undefined});
    Object.assign(rootScope.managers.appMessagesIdsManager, {
      generateMessageId: async(id: number, channelId?: number) => channelId && id < OFFSET ? OFFSET + id : id
    });
    Object.assign(rootScope.managers.appMessagesManager, {requestHistory: async() => held = {_: 'channel', id: 42, pFlags: {}}});
    manager.managers = rootScope.managers;
    manager.chats[0].peerId = -42;

    await openPrivatePostLink({_: 'internalLinkTypePrivatePost', channel: '42', post: '2'} as any);

    expect(setInnerPeer).toHaveBeenCalledWith(expect.objectContaining({peerId: -42, lastMsgId: OFFSET + 2}));
    expect(getMountedBubble).toHaveBeenCalledWith(`-42_${OFFSET + 2}`);
    expect(mocks.toastNew).not.toHaveBeenCalled();
  });

  it.each(['#/im?p=@somebody', '#@somebody'])('moves nobody once %s is in the address bar', async(hash) => {
    await openThenType(hash);

    expect(manager.openUsername).toHaveBeenCalledTimes(1);
    expect(op).not.toHaveBeenCalled();
    expect(mocks.toastNew).not.toHaveBeenCalled();
  });

  // * neither is a route: an empty address, and an in-page anchor such as the skip link's
  it.each(['', '#column-center', '#/im'])('goes on when the address changes to "%s"', async(hash) => {
    await openThenType(hash);

    expect(op).toHaveBeenCalledTimes(1);
  });
});

// * giving up the first closes its chat, which moves the app a moment later
describe('a second private post link opened while the first renders in a stacked chat', () => {
  const manager = appImManager as any;
  const post = (postId: number) => encodeFragmentLink({type: 3, channelId: BigInt(42), messageId: BigInt(postId)});
  let op: ReturnType<typeof vi.fn>;
  let previous: any;
  const createChat = (peerId: number) => ({
    peerId,
    inited: true,
    bubbles: {peerChangeId: 0, cancelPeerChange() { ++this.peerChangeId; }, getMountedBubble: async() => ({})},
    publishBackground: vi.fn(),
    beforeDestroy: vi.fn(),
    destroy: vi.fn()
  });
  // * the app takes the address for the chat it goes back to
  const takeAddress = ({peerId}: {peerId: number}) => manager.overrideHash(peerId);

  beforeEach(() => {
    vi.useFakeTimers();
    setCurrentAccount(1);
    previous = {myId: rootScope.myId, managers: rootScope.managers, appManagers: manager.managers, tabId: manager.tabId};
    rootScope.myId = (1).toPeerId();
    rootScope.managers = {
      appUsersManager: {isBotforum: async() => false, getUser: async(): Promise<void> => undefined},
      appChatsManager: {getChat: async() => ({_: 'channel', id: 42})},
      appMessagesIdsManager: {generateMessageId: async(id: number) => id},
      appMessagesManager: {getMessageByPeer: async() => ({})}
    } as any;
    Object.assign(manager, {
      managers: rootScope.managers,
      tabId: 1,
      chats: [createChat(1)],
      startupLink: {phase: 'starting', sequence: 0},
      linkCleanup: undefined,
      log: Object.assign(vi.fn(), {error: vi.fn()})
    });
    manager.onFragmentLinksStartupReady();
    vi.spyOn(manager, 'getPeerMigratedTo').mockResolvedValue(undefined);
    vi.spyOn(manager, 'chatsSelectTab').mockImplementation(() => {});
    Object.assign(appSidebarRight, {getTab: (): undefined => undefined, replaceSharedMediaTab: () => {}, toggleSidebar: () => {}});
    manager.addEventListener('peer_changed', takeAddress);
    // * the chat of a link is stacked on the one before, and the first never renders
    op = vi.spyOn(manager, 'op').mockImplementation((options: any) => {
      const from = manager.chat;
      const chat = createChat(-42);
      manager.chats.push(chat);
      manager.dispatchEvent('chat_changing', {from, to: chat});
      return op.mock.calls.length === 1 ? new Promise(() => {}) : Promise.resolve(options);
    });
  });

  afterEach(async() => {
    await vi.advanceTimersByTimeAsync(20_000);
    manager.removeEventListener('peer_changed', takeAddress);
    rootScope.myId = previous.myId;
    rootScope.managers = previous.managers;
    Object.assign(manager, {managers: previous.appManagers, tabId: previous.tabId});
    history.replaceState(null, '', '/');
    appNavigationController.overrideHash('');
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const ask = (hash: string) => {
    appNavigationController.overrideHash(hash);
    history.replaceState(null, '', '/' + hash);
    manager.onHashChange(true);
  };

  it.each([
    ['is there already', 0],
    ['arrives after the chat has closed', 1000]
  ])('opens the second post when its code %s', async(_, delay) => {
    mocks.loadFragmentLinks.mockImplementation(() => Promise.resolve(code));
    ask(post(2));
    await vi.advanceTimersByTimeAsync(0);
    expect(op).toHaveBeenCalledTimes(1);

    const load = deferredPromise<any>();
    mocks.loadFragmentLinks.mockReturnValue(load);
    if(!delay) load.resolve(code);
    ask(post(3));
    await vi.advanceTimersByTimeAsync(delay);
    load.resolve(code);
    await vi.advanceTimersByTimeAsync(1000);

    expect(op).toHaveBeenCalledTimes(2);
    expect(op.mock.calls[1][0]).toEqual(expect.objectContaining({lastMsgId: 3}));
    expect(manager.chats.map((chat: any) => chat.peerId)).toEqual([1, -42]);
    expect(mocks.toastNew).not.toHaveBeenCalled();
    expect(location.hash).toBe('');
  });

  // * the only chat of a narrow screen closes behind the chat list, and stays as it was
  describe('on a phone', () => {
    let floating: boolean;

    beforeEach(() => {
      floating = mediaSizes.isFloatingLeftSidebar;
      mediaSizes.isFloatingLeftSidebar = true;
      vi.spyOn(manager, 'selectTab').mockImplementation((...[id]: unknown[]) => {
        manager.tabId = id;
        manager.overrideHash(id ? manager.chat.peerId : undefined);
      });
      op.mockImplementation((options: any) => {
        manager.chat.peerId = -42;
        ++manager.chat.bubbles.peerChangeId;
        return op.mock.calls.length === 1 ? new Promise(() => {}) : Promise.resolve(options);
      });
    });

    afterEach(() => {
      mediaSizes.isFloatingLeftSidebar = floating;
    });

    const openSecondWhileFirstRenders = async() => {
      mocks.loadFragmentLinks.mockImplementation(() => Promise.resolve(code));
      ask(post(2));
      await vi.advanceTimersByTimeAsync(0);
      ask(post(3));
      await vi.advanceTimersByTimeAsync(100);
    };

    it('opens the second post once the first chat has closed', async() => {
      await openSecondWhileFirstRenders();
      await vi.advanceTimersByTimeAsync(1000);

      expect(op).toHaveBeenCalledTimes(2);
    });

    it('stays in the chat chosen while the first one closes', async() => {
      await openSecondWhileFirstRenders();

      manager.chat.peerId = 7;
      ++manager.chat.bubbles.peerChangeId;
      manager.tabId = 1;
      appNavigationController.overrideHash('#7');
      await vi.advanceTimersByTimeAsync(20_000);

      expect(op).toHaveBeenCalledTimes(1);
      expect(manager.chat.peerId).toBe(7);
      expect(location.hash).toBe('#7');
      expect(mocks.toastNew).not.toHaveBeenCalled();
    });
  });

  // * a public link stays in the address until its username is resolved
  const publicLink = encodeFragmentLink({type: 1, username: 'durov'});

  describe.each([
    ['a stacked chat', () => {}],
    ['the only chat', () => {
      vi.spyOn(manager, 'selectTab').mockImplementation((...[id]: unknown[]) => {
        manager.tabId = id;
        manager.overrideHash(id ? manager.chat.peerId : undefined);
      });
      op.mockImplementation(() => {
        manager.chat.peerId = -42;
        ++manager.chat.bubbles.peerChangeId;
        return new Promise(() => {});
      });
      manager.chat.setPeer = async() => {
        manager.chat.peerId = 0;
        void Promise.resolve().then(() => manager.dispatchEvent('peer_changed', manager.chat));
        return {cached: false, promise: Promise.resolve()};
      };
      manager.appChatBackground = {getReadyPromise: async() => {}};
    }]
  ])('when a public link takes its place in %s', (_, arrange) => {
    let appChatBackground: unknown;

    beforeEach(() => {
      appChatBackground = manager.appChatBackground;
      arrange();
    });

    afterEach(() => {
      manager.appChatBackground = appChatBackground;
    });

    it.each([
      ['before the chat has closed', 0],
      ['after the chat has closed', 2000]
    ])('keeps the link when its username cannot be resolved %s', async(_, delay) => {
      const resolved = deferredPromise<void>();
      rootScope.managers.appUsersManager.resolveUsername = (() => resolved) as any;
      mocks.loadFragmentLinks.mockImplementation(() => Promise.resolve(code));
      ask(post(2));
      await vi.advanceTimersByTimeAsync(0);
      expect(op).toHaveBeenCalledTimes(1);

      ask(publicLink);
      await vi.advanceTimersByTimeAsync(delay);
      resolved.reject({type: 'NETWORK_BAD_RESPONSE'});
      await vi.advanceTimersByTimeAsync(2000);

      expect(mocks.toastNew.mock.calls).toEqual([[{langPackKey: 'Error.AnError'}]]);
      expect(location.hash).toBe(publicLink);
    });
  });

  // * the closing of the first chat takes the address
  it('keeps the second link in the address when that post cannot be opened', async() => {
    mocks.loadFragmentLinks.mockImplementation(() => Promise.resolve(code));
    ask(post(2));
    await vi.advanceTimersByTimeAsync(0);

    op.mockImplementation(() => Promise.reject({type: 'NETWORK_BAD_RESPONSE'}));
    ask(post(3));
    await vi.advanceTimersByTimeAsync(2000);

    expect(mocks.toastNew.mock.calls).toEqual([[{langPackKey: 'Error.AnError'}]]);
    expect(location.hash).toBe(post(3));
  });
});

// * the link a private post is shared by, as the chat renders it
describe('a private post link clicked in a chat', () => {
  const HOST = 'chat.example.org';
  const url = (host?: string) => 'https://web.teagram.io/' +
    encodeFragmentLink({type: 3, ...(host && {host}), channelId: BigInt(42), messageId: BigInt(2)});
  const runtime = globalThis as any;
  let op: ReturnType<typeof vi.fn>;
  let windowOpen: ReturnType<typeof vi.fn>;
  let previous: any;

  beforeAll(() => internalLinkProcessor.construct({
    apiManager: {getConfig: async() => ({me_url_prefix: 'https://t.me/'})}
  } as any));

  const managers = (readPost: () => Promise<unknown>, channel?: unknown) => ({
    appUsersManager: {isBotforum: async() => false, getUser: async(): Promise<void> => undefined},
    appChatsManager: {
      getChat: async() => channel,
      resolveChannel: async() => { throw {type: 'PEER_ID_INVALID'}; }
    },
    appMessagesIdsManager: {generateMessageId: async(id: number) => id},
    appMessagesManager: {getMessageByPeer: async(): Promise<void> => undefined, requestHistory: readPost},
    dialogsStorage: {getServerChannelsMissingLocally: async(): Promise<unknown[]> => []}
  } as any);

  beforeEach(() => {
    vi.useFakeTimers();
    setCurrentAccount(2);
    previous = rootScope.managers;
    const chat = {peerId: 1, bubbles: {peerChangeId: 0, cancelPeerChange() {}, getMountedBubble: async() => ({})}};
    Object.assign(appImManager as any, {chats: [chat], linkCleanup: undefined, log: Object.assign(vi.fn(), {error: vi.fn()})});
    op = vi.spyOn(appImManager as any, 'op').mockResolvedValue(undefined);
    windowOpen = vi.fn();
    vi.stubGlobal('open', windowOpen);
    mocks.loadFragmentLinks.mockResolvedValue(fragmentLinks);
  });

  afterEach(async() => {
    await vi.advanceTimersByTimeAsync(20_000);
    delete runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
    delete runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
    rootScope.managers = previous;
    setCurrentAccount(1);
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const render = (text: string) => {
    const fragment = wrapRichText(text, {entities: [{_: 'messageEntityUrl', offset: 0, length: text.length}]});
    const container = document.createElement('div');
    container.append(fragment);
    const anchor = container.querySelector('a');
    document.body.append(anchor);
    return anchor;
  };

  const click = async(anchor: HTMLAnchorElement) => {
    anchor.click();
    anchor.remove();
    await vi.advanceTimersByTimeAsync(0);
  };

  const onCustomServer = () => {
    runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = 'custom-' + 'a'.repeat(64);
    runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = HOST;
  };

  describe.each([
    ['the default server', () => {}, undefined],
    ['a server of its own', onCustomServer, HOST]
  ])('on %s', (_, arrange, host) => {
    beforeEach(arrange);

    it('opens in the tab for a member, in the account it shows', async() => {
      rootScope.managers = managers(async() => ({}), {_: 'channel', id: 42});
      const anchor = render(url(host));
      expect(anchor.target).toBe('');

      await click(anchor);

      expect(op.mock.calls).toEqual([[expect.objectContaining({lastMsgId: expect.any(Number)})]]);
      expect(windowOpen).not.toHaveBeenCalled();
      expect(mocks.toastNew).not.toHaveBeenCalled();
    });

    it('says that it is for members to one who is not', async() => {
      rootScope.managers = managers(async() => ({}));

      await click(render(url(host)));

      expect(mocks.toastNew.mock.calls).toEqual([[{langPackKey: 'LinkNotFound'}]]);
      expect(op).not.toHaveBeenCalled();
    });

    it('shows the general message with the connection cut', async() => {
      rootScope.managers = managers(() => new Promise(() => {}), {_: 'channel', id: 42});

      await click(render(url(host)));
      await vi.advanceTimersByTimeAsync(15_000);

      expect(mocks.toastNew.mock.calls).toEqual([[{langPackKey: 'Error.AnError'}]]);
      expect(op).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['another server, seen from the default one', () => {}, HOST],
    ['the default server, seen from another one', onCustomServer, undefined]
  ])('leaves a link of %s to a tab of its own', (_, arrange, host) => {
    arrange();

    const anchor = render(url(host));

    expect(anchor.target).toBe('_blank');
    anchor.remove();
  });

  it('opens a link of a third server in a tab of its own, from a server of its own', async() => {
    onCustomServer();
    rootScope.managers = managers(async() => ({}));

    await click(render(url('other.example.org')));

    expect(windowOpen).toHaveBeenCalledWith(url('other.example.org'), '_blank', 'noreferrer');
    expect(op).not.toHaveBeenCalled();
    expect(mocks.toastNew).not.toHaveBeenCalled();
  });
});

// * its code loads with the other link code, so that startup does not carry it
it('asks where to add the bot for a startgroup link, once its code is loaded', async() => {
  Object.assign(appImManager as any, {chats: [{bubbles: {peerChangeId: 0}}]});
  rootScope.managers = {appUsersManager: {resolveUsername: vi.fn(async() => ({_: 'user', id: 7, pFlags: {bot: true}}))}} as any;
  mocks.loadFragmentLinks.mockResolvedValue({openBotAddToChatLink});

  await internalLinkProcessor.processMessageLink({_: 'internalLinkTypeMessage', domain: 'somebot', startgroup: 'payload'} as any);

  expect(mocks.showAddBotToChat).toHaveBeenCalledWith(expect.objectContaining({botId: 7, scope: 'all', startParam: 'payload'}));
});

// * the code of these links can arrive late, or not at all
describe('a startgroup link whose code is still loading', () => {
  let load: ReturnType<typeof deferredPromise<any>>;
  let chat: {bubbles: {peerChangeId: number}};
  const ask = () => internalLinkProcessor.processMessageLink({_: 'internalLinkTypeMessage', domain: 'somebot', startgroup: 'payload'} as any);

  beforeEach(() => {
    setCurrentAccount(1);
    load = deferredPromise();
    mocks.loadFragmentLinks.mockReturnValue(load);
    chat = {bubbles: {peerChangeId: 0}};
    Object.assign(appImManager as any, {chats: [chat], log: {error: vi.fn()}});
  });

  it('is dropped when another chat is opened meanwhile', async() => {
    const asked = ask();
    ++chat.bubbles.peerChangeId;
    load.resolve({openBotAddToChatLink});
    await asked;

    expect(mocks.showAddBotToChat).not.toHaveBeenCalled();
    expect(mocks.toastNew).not.toHaveBeenCalled();
  });

  it('shows the general message when the code cannot load', async() => {
    const asked = ask();
    load.reject(new TypeError('Failed to fetch dynamically imported module'));
    await asked;

    expect(mocks.toastNew.mock.calls).toEqual([[{langPackKey: 'Error.AnError'}]]);
  });
});
