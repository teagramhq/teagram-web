import '@helpers/peerIdPolyfill';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {ApiManager} from '@appManagers/apiManager';
import {AppChatsManager} from '@appManagers/appChatsManager';
import getServerMessageId from '@appManagers/utils/messageId/getServerMessageId';
import DialogsStorage from '@lib/storages/dialogs';
import {PerformanceRpcTrace} from '@appManagers/performanceTrace';
import {AppMessagesManager, HistoryType} from '@appManagers/appMessagesManager';

const mocks = vi.hoisted(() => ({
  managers: {} as any,
  appImManager: {} as any,
  toastNew: vi.fn()
}));

vi.mock('@lib/appImManager', () => ({default: mocks.appImManager}));
vi.mock('@lib/rootScope', () => ({default: {myId: 1, managers: mocks.managers}}));
// too much of the app to load here: its private post handler does no more than this
vi.mock('@lib/internalLinkProcessor', () => ({default: {
  processPrivatePostLink: (link: any) => import('@/lib/openPrivatePostLink')
  .then(({openPrivatePostLink}) => openPrivatePostLink(link))
}}));
vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));

import {INTERNAL_LINK_TYPE} from '@/lib/internalLink';
import {openFragmentHash, openFragmentPostClick} from '@/lib/fragmentLinkOpen';
import {openPrivatePostLink, openPrivatePostLinkOrThrow} from '@/lib/openPrivatePostLink';
import {setAccountSwitchingTo, setCurrentAccount} from '@lib/accounts/getCurrentAccount';
import appNavigationController from '@components/appNavigationController';
import {encodeFragmentLink} from '@/tests/helpers/fragmentLink';
import addAnchorListener from '@helpers/addAnchorListener';

const CHANNEL_ID = 42;
const PEER_ID = CHANNEL_ID.toPeerId(true);
const OFFSET = 0x100000000;
const POST_MID = OFFSET + 2;
const GROUP_ID = 43;

const channel = {_: 'channel', id: CHANNEL_ID};
const forbidden = {_: 'channelForbidden', id: CHANNEL_ID};

// * what the server says to each method, behind the real API client: it retries a 500 for as long as
// * it is answered with one, and a request on a cut connection never settles
type Reply = (params?: any) => Promise<any>;
const server: {[method: string]: Reply} = {};
const answer = (value: unknown): Reply => () => Promise.resolve(value);
const fail = (type: string, code = 400): Reply => () => Promise.reject({code, type});
// * the connection is cut: a request waits, and is sent when the connection is back
const cut: Reply = () => new Promise(() => {});
let waiting: (() => void)[];
const serverFault = fail('INTERNAL', 500);
// * a page of the list of chats; `more` says that another one follows it
let pages = 0;
const page = (chats: unknown[], more?: boolean) => more ?
  {_: 'messages.dialogsSlice', count: 1000, dialogs: [{_: 'dialog', peer: ++pages, top_message: 1}], messages: [] as unknown[], chats, users: [] as unknown[]} :
  {_: 'messages.dialogs', dialogs: [] as unknown[], messages: [] as unknown[], chats, users: [] as unknown[]};
const requests = (method: string) => wire.mock.calls.filter(([name]) => name === method).length;

let wire: ReturnType<typeof vi.fn>;
let apiManager: any;
let chats: Map<number, any>;
let held: Set<number>;
let listeners: Map<string, Set<(...args: any[]) => void>>;
const inputPeer = (peerId: PeerId) => ({peer_id: peerId});
let dispatch: (name: string, ...args: any[]) => void;

function createApiManager() {
  const apiManager = Object.create(ApiManager.prototype);
  Object.assign(apiManager, {
    baseDcId: 2,
    performanceRpcTrace: new PerformanceRpcTrace(false),
    // identical requests in flight are one request, as in the app
    apiPromisesSingle: {},
    apiPromisesSingleProcess: {},
    log: Object.assign(() => {}, {error: () => {}, warn: () => {}})
  });
  wire = vi.fn((method: string, params: any) => {
    if(server[method] !== cut) return server[method](params);
    return new Promise((resolve) => waiting.push(() => resolve(server[method](params))));
  });
  vi.spyOn(apiManager, 'getNetworker' as any).mockImplementation(async() => ({wrapApiCall: wire, attachPromise: () => {}, isStopped: () => false}));
  return apiManager;
}

function setUpManagers() {
  apiManager = createApiManager();
  const save = (result: any) => {
    result.chats?.forEach((chat: any) => chats.set(chat.id, chat));
    return result;
  };
  const single = (method: any, params: any, fresh?: boolean) => apiManager.invokeApiSingleProcess({method, params, options: {fresh}});
  // the worker's own methods for the channel and the list of chats, so their requests are its requests
  const appChatsManager = {apiManager, saveApiChats: (list: any[]) => save({chats: list}), getChannelInput: () => ({})};
  const dialogsStorage = {
    apiManager,
    appPeersManager: {saveApiPeers: save, mirrorApiPeers: () => {}, getInputPeerById: () => ({}), getPeerId: (peer: any) => peer},
    appChatsManager: {isInChat: () => false},
    rootScope: {collectBroadcastEvents: (_: unknown, callback: () => void) => callback()},
    getDialogOnly: (): undefined => undefined,
    log: {error: () => {}}
  };

  Object.assign(mocks.managers, {
    appChatsManager: {
      getChat: vi.fn(async(chatId: number) => chats.get(chatId)),
      resolveChannel: vi.fn(AppChatsManager.prototype.resolveChannel.bind(appChatsManager as any)),
      getChannels: vi.fn(AppChatsManager.prototype.getChannels.bind(appChatsManager as any))
    },
    appUsersManager: {
      isBotforum: vi.fn(async() => false),
      getUser: vi.fn(async(): Promise<any> => undefined)
    },
    appMessagesIdsManager: {generateMessageId: vi.fn(async(id: number) => OFFSET + id)},
    appMessagesManager: {
      getMessageByPeer: vi.fn(async(_peerId: number, mid: number) => held.has(mid) ? {mid} : undefined),
      requestHistory: vi.fn(({fresh, ...options}: any) => {
        const method = options.threadId ? 'messages.getReplies' : 'messages.getHistory';
        // * named as they go on the wire
        return single(method, {
          ...options,
          peer: inputPeer(options.peerId),
          msg_id: options.threadId ? getServerMessageId(options.threadId) : undefined,
          offset_id: getServerMessageId(options.offsetId) || 0,
          add_offset: options.addOffset || 0
        }, fresh).then(save);
      }),
      getDiscussionMessage: vi.fn((_peerId: PeerId, _mid: number, _overwrite?: boolean, _attempt?: number, fresh?: boolean) => {
        return single('messages.getDiscussionMessage', {}, fresh).then(save).then((result: any) => result.message);
      })
    },
    dialogsStorage: {
      getServerChannelsMissingLocally: vi.fn((DialogsStorage.prototype as any).getServerChannelsMissingLocally.bind(dialogsStorage))
    }
  });
}

// * a chat as far as the opening knows it: its peer, and the number that says which change is current
const createChat = (peerId: PeerId = 0 as PeerId) => ({peerId, peerChangeFailed: false, bubbles: {
  peerChangeId: 0,
  cancelPeerChange() {
    ++this.peerChangeId;
  },
  // * every post asked for is there, unless a test says otherwise
  getMountedBubble: vi.fn(async(_fullMid: string): Promise<unknown> => ({bubble: {}}))
}});

function setUpApp() {
  listeners = new Map();
  dispatch = (name, ...args) => listeners.get(name)?.forEach((listener) => listener(...args));
  const app = mocks.appImManager;
  Object.assign(app, {
    chat: createChat(),
    tabId: 1,
    // the chat takes the peer as the app's own does: told first, then moved
    op: vi.fn(async(options: any) => {
      dispatch('peer_changing', app.chat);
      app.chat.peerId = options.peer.id.toPeerId(true);
    }),
    // closing is told about a moment later, and takes the address with it
    setPeer: vi.fn(async() => {
      app.chat.peerId = 0;
      app.chat.peerChangeFailed = false;
      setTimeout(() => {
        appNavigationController.overrideHash('');
        dispatch('peer_changed', app.chat);
      }, 100);
    }),
    setInnerPeer: vi.fn(async() => {
      app.chat.peerChangeFailed = false;
      dispatch('peer_changed', app.chat);
    }),
    addEventListener: (name: string, listener: any) => (listeners.get(name) || listeners.set(name, new Set()).get(name)).add(listener),
    removeEventListener: (name: string, listener: any) => listeners.get(name)?.delete(listener)
  });
}

const link = {_: INTERNAL_LINK_TYPE.PRIVATE_POST, channel: '42', post: '2'} as any;
const fragment = encodeFragmentLink({type: 3, channelId: BigInt(42), messageId: BigInt(2)});
// * the two ways in: the address bar, and a click on a link in a chat. Neither is awaited here: an
// * opening can outlast its requests, so the clock is moved instead
const openFromAddressBar = () => {
  appNavigationController.overrideHash(fragment);
  history.replaceState(null, '', fragment);
  return openFragmentHash(fragment, true);
};
const click = () => openPrivatePostLink(link);
function clickLink(href: string, peerId?: PeerId, threadId?: number) {
  const anchor = document.createElement('a');
  anchor.href = href;
  if(peerId) anchor.dataset.peerId = '' + peerId;
  if(threadId) anchor.dataset.threadId = '' + threadId;
  anchor.addEventListener('click', (e) => e.preventDefault());
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}
const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const toasts = () => mocks.toastNew.mock.calls.map(([options]) => options.langPackKey);
const opened = () => mocks.appImManager.op.mock.calls.map(([options]: any) => options);

describe('open private post links', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    chats = new Map();
    held = new Set();
    waiting = [];
    server['channels.getChannels'] = fail('PEER_ID_INVALID');
    server['messages.getDialogs'] = answer(page([]));
    server['messages.getHistory'] = answer({});
    server['messages.getDiscussionMessage'] = fail('PEER_ID_INVALID');
    setUpManagers();
    setUpApp();
    mocks.toastNew.mockReset();
    history.replaceState(null, '', '/');
    appNavigationController.overrideHash('');
  });

  afterEach(async() => {
    // let what is still pending run out, so that it cannot reach the next test
    await wait(60_000);
    setAccountSwitchingTo(undefined);
    setCurrentAccount(1);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('rejects an unsafe post ID before resolving or navigating to the channel', async() => {
    await expect(openPrivatePostLinkOrThrow({...link, post: '9007199254740993'})).rejects.toThrow(/cannot be represented/);

    expect(wire).not.toHaveBeenCalled();
    expect(opened()).toEqual([]);
  });

  const refusedAs = (type: string) => () => {
    server['channels.getChannels'] = fail(type);
  };
  const refusals: [string, () => void][] = [
    // the server names a channel only to someone who already holds its access hash, so a channel
    // that does not exist is refused the same way
    ['a non-member, or a channel that does not exist', refusedAs('PEER_ID_INVALID')],
    ['a channel refused as private', refusedAs('CHANNEL_PRIVATE')],
    ['a channel refused as invalid', refusedAs('CHANNEL_INVALID')],
    ['a reply that names no channel', () => {
      server['channels.getChannels'] = answer({chats: []});
    }],
    ['a former member whose browser holds the channel as joined', () => {
      chats.set(CHANNEL_ID, channel);
      server['messages.getHistory'] = fail('PEER_ID_INVALID');
    }],
    ['a former member whose browser holds the channel as forbidden', () => {
      chats.set(CHANNEL_ID, forbidden);
      server['channels.getChannels'] = answer({chats: [forbidden]});
      server['messages.getHistory'] = fail('CHANNEL_PRIVATE');
    }],
    ['a former member of a forbidden channel whose device holds the post', () => {
      chats.set(CHANNEL_ID, forbidden);
      held.add(POST_MID);
      server['channels.getChannels'] = answer({chats: [forbidden]});
      server['messages.getHistory'] = fail('PEER_ID_INVALID');
    }]
  ];

  describe.each(refusals)('for %s', (_, arrange) => {
    beforeEach(arrange);

    it('shows only the members-only message and takes the link out of the address bar', async() => {
      openFromAddressBar();
      await wait();

      expect(toasts()).toEqual(['LinkNotFound']);
      expect(location.hash).toBe('');
      expect(opened()).toEqual([]);

      await wait(20_000);
      expect(toasts()).toEqual(['LinkNotFound']);
    });

    it('shows only the members-only message on a click', async() => {
      click();
      await wait();

      expect(toasts()).toEqual(['LinkNotFound']);
      expect(opened()).toEqual([]);
    });
  });

  it('refuses a comment link by the server\'s answer for the post\'s comments', async() => {
    chats.set(CHANNEL_ID, channel);

    openPrivatePostLink({...link, comment: '5'});
    await wait();

    expect(toasts()).toEqual(['LinkNotFound']);
    expect(opened()).toEqual([]);
  });

  describe('for a member', () => {
    beforeEach(() => {
      server['channels.getChannels'] = answer({chats: [channel]});
    });

    const lands = async() => {
      openFromAddressBar();
      await wait();

      expect(opened()).toEqual([expect.objectContaining({peer: channel, lastMsgId: 2, waitForRender: true, quiet: true, fresh: true})]);
      expect(toasts()).toEqual([]);
      expect(location.hash).toBe('');
    };

    it('lands on the post of a loaded channel after the server read it', async() => {
      chats.set(CHANNEL_ID, channel);

      await lands();

      expect(mocks.managers.appMessagesManager.requestHistory).toHaveBeenCalledWith(
        expect.objectContaining({peerId: PEER_ID, offsetId: POST_MID, fresh: true}));
    });

    it('shows a post the device holds without asking', async() => {
      chats.set(CHANNEL_ID, channel);
      held.add(POST_MID);
      server['messages.getHistory'] = cut;

      await lands();

      expect(requests('messages.getHistory')).toBe(0);
    });

    it('lands on a public channel they have not joined by the history read alone', async() => {
      chats.set(CHANNEL_ID, {...channel, pFlags: {left: true}});

      openFromAddressBar();
      await wait();

      expect(requests('messages.getHistory')).toBe(1);
      expect(opened()).toHaveLength(1);
      expect(toasts()).toEqual([]);
    });

    it('lands after being let back in while the browser holds the channel as forbidden', async() => {
      chats.set(CHANNEL_ID, forbidden);

      await lands();

      expect(mocks.managers.appChatsManager.getChannels).toHaveBeenCalledWith([CHANNEL_ID]);
    });

    describe('whose channel is not loaded', () => {
      beforeEach(() => {
        // without its access hash the server refuses a member too, and the hash comes with the chats
        server['channels.getChannels'] = fail('PEER_ID_INVALID');
      });

      it('lands once the server has listed it, such as one they were added to while the app was closed', async() => {
        server['messages.getDialogs'] = answer(page([channel]));

        await lands();
      });

      it.each([
        ['stalls', cut],
        ['fails', fail('TIMEOUT')],
        ['keeps failing with a 500', serverFault]
      ])('lands when the loading of further chats %s after the channel arrived', async(_, rest) => {
        let asked = 0;
        server['messages.getDialogs'] = () => asked++ ? rest() : Promise.resolve(page([channel], true));

        openFromAddressBar();
        await wait(500);

        expect(opened()).toHaveLength(1);
        await wait(20_000);
        expect(toasts()).toEqual([]);
        expect(location.hash).toBe('');
      });

      it('loads the list once a run, for links opened at once and later ones', async() => {
        click();
        click();
        await wait();
        expect(requests('messages.getDialogs')).toBe(1);

        click();
        await wait();
        expect(requests('messages.getDialogs')).toBe(1);
        expect(toasts()).toEqual(['LinkNotFound', 'LinkNotFound']);
      });

      it('keeps the loaded list when a later opening runs out of time', async() => {
        click();
        await wait();

        server['channels.getChannels'] = cut;
        click();
        await wait(15_000);
        server['channels.getChannels'] = fail('PEER_ID_INVALID');
        click();
        await wait();

        expect(requests('messages.getDialogs')).toBe(1);
        expect(toasts()).toEqual(['LinkNotFound', 'Error.AnError', 'LinkNotFound']);
      });

      it('loads the list again after a loading that failed', async() => {
        server['messages.getDialogs'] = fail('TIMEOUT');
        click();
        await wait();

        server['messages.getDialogs'] = answer(page([channel]));
        click();
        await wait();

        expect(requests('messages.getDialogs')).toBe(2);
        expect(opened()).toHaveLength(1);
      });

      // a long list outlasts the limit: the next try asks anew, and the first list still counts
      it('takes the list that was under way when it finishes first, after a try that ran out of time', async() => {
        let release: (value: unknown) => void;
        server['messages.getDialogs'] = () => new Promise((resolve) => release = resolve);
        click();
        await wait(15_000);
        expect(toasts()).toEqual(['Error.AnError']);
        const releaseFirst = release;

        server['messages.getDialogs'] = serverFault;
        click();
        await wait();
        expect(requests('messages.getDialogs')).toBe(2);

        releaseFirst(page([]));
        await wait(1000);
        expect(toasts()).toEqual(['Error.AnError', 'LinkNotFound']);
      });

      it('lands on the channel that arrives while its page is still the only one', async() => {
        let release: (value: unknown) => void;
        server['messages.getDialogs'] = () => new Promise((resolve) => release = resolve);

        openFromAddressBar();
        await wait(1000);
        expect(opened()).toEqual([]);

        release(page([channel]));
        await wait();
        expect(opened()).toHaveLength(1);
      });

      it('is not refused when the chats do not load, and lands on the next try', async() => {
        server['messages.getDialogs'] = fail('PEER_ID_INVALID');

        openFromAddressBar();
        await wait();

        expect(toasts()).toEqual(['Error.AnError']);
        expect(location.hash).toBe(fragment);

        server['messages.getDialogs'] = answer(page([channel]));
        openFragmentHash(fragment, true);
        await wait();

        expect(opened()).toHaveLength(1);
        expect(location.hash).toBe('');
      });
    });

    it('lands on a comment in the discussion group', async() => {
      const group = {_: 'channel', id: GROUP_ID};
      chats.set(CHANNEL_ID, channel);
      server['messages.getDiscussionMessage'] = answer({chats: [group], message: {peerId: GROUP_ID.toPeerId(true), mid: OFFSET + 7}});

      openPrivatePostLink({...link, comment: '5'});
      await wait();

      expect(opened()).toEqual([expect.objectContaining({peer: group, threadId: OFFSET + 7, lastMsgId: 5})]);
      expect(toasts()).toEqual([]);
    });

    it('lands in the group that took the discussion group\'s place', async() => {
      const group = {_: 'channel', id: GROUP_ID};
      const successor = (GROUP_ID + 1).toPeerId(true);
      chats.set(CHANNEL_ID, channel);
      server['messages.getDiscussionMessage'] = answer({chats: [group], message: {peerId: GROUP_ID.toPeerId(true), mid: OFFSET + 7}});
      const app = mocks.appImManager;
      let render: () => void;
      // * the app follows the migration, says where it is about to open, then the chat takes it
      app.op = vi.fn((options: any) => new Promise<void>((resolve) => {
        render = resolve;
        if(options.dropped({peerId: successor, threadId: options.threadId})) return;
        dispatch('peer_changing', app.chat);
        Object.assign(app.chat, {peerId: successor, threadId: options.threadId});
      }));
      const landed = vi.fn(), ended = vi.fn();

      openPrivatePostLinkOrThrow({...link, comment: '5'}).then(landed, ended);
      await wait();
      render();
      await wait();

      expect(ended).not.toHaveBeenCalled();
      expect(landed).toHaveBeenCalled();
      expect(toasts()).toEqual([]);
    });

    it('opens a botforum, which has no chat, without resolving a channel', async() => {
      const user = {_: 'user', id: CHANNEL_ID};
      mocks.managers.appUsersManager.isBotforum.mockResolvedValue(true);
      mocks.managers.appUsersManager.getUser.mockResolvedValue(user);
      mocks.appImManager.op = vi.fn(async() => {});

      click();
      await wait();

      expect(wire).not.toHaveBeenCalled();
      expect(opened()).toEqual([expect.objectContaining({peer: user})]);
      expect(toasts()).toEqual([]);
    });
  });

  it('is answered with a 500 that the API client retries, not one that reaches the opening', async() => {
    chats.set(CHANNEL_ID, channel);
    server['messages.getHistory'] = serverFault;

    click();
    await wait(14_000);

    expect(requests('messages.getHistory')).toBeGreaterThan(2);
    expect(toasts()).toEqual([]);
  });

  const failures: [string, () => void, () => void][] = [];
  for(const [how, reply] of [['the connection is cut', cut], ['the server answers 500 each time', serverFault]] as const) {
    const heal = () => {
      server['channels.getChannels'] = answer({chats: [channel]});
      server['messages.getHistory'] = answer({});
      server['messages.getDialogs'] = answer(page([channel]));
      waiting.splice(0).forEach((send) => send());
    };
    failures.push(
      [how + ' on the history read', () => {
        chats.set(CHANNEL_ID, channel);
        server['messages.getHistory'] = reply;
      }, heal],
      [how + ' on the request for the channel', () => {
        server['channels.getChannels'] = reply;
      }, heal],
      [how + ' on the request for a forbidden channel', () => {
        chats.set(CHANNEL_ID, forbidden);
        server['channels.getChannels'] = reply;
      }, heal],
      [how + ' on the loading of chats', () => {
        server['messages.getDialogs'] = reply;
      }, () => {
        heal();
        // the member is still refused without the hash: it can only come from the list
        server['channels.getChannels'] = fail('PEER_ID_INVALID');
      }]
    );
  }
  failures.push(['the request fails for another reason', () => {
    chats.set(CHANNEL_ID, channel);
    server['messages.getHistory'] = fail('FLOOD_WAIT_X', 420);
  }, () => {
    server['messages.getHistory'] = answer({});
  }]);

  describe.each(failures)('when %s', (_, arrange, heal) => {
    beforeEach(arrange);

    it('shows the general message once within 15 seconds and keeps the link, which works at once when that is over', async() => {
      openFromAddressBar();
      await wait(15_000);

      expect(toasts()).toEqual(['Error.AnError']);
      expect(location.hash).toBe(fragment);
      expect(opened()).toEqual([]);

      await wait(60_000);
      expect(toasts()).toEqual(['Error.AnError']);
      expect(opened()).toEqual([]);

      heal();
      openFragmentHash(fragment, true);
      await wait();

      expect(opened()).toHaveLength(1);
      expect(toasts()).toEqual(['Error.AnError']);
      expect(location.hash).toBe('');
    });

    it('shows the general message once on a click', async() => {
      click();
      await wait(15_000);

      expect(toasts()).toEqual(['Error.AnError']);
      expect(opened()).toEqual([]);
    });
  });

  it('gives the whole opening 15 seconds, and an answer that comes later moves nobody', async() => {
    let release: (value: unknown) => void;
    chats.set(CHANNEL_ID, channel);
    server['messages.getHistory'] = () => new Promise((resolve) => release = resolve);

    openFromAddressBar();
    await wait(14_999);
    expect(toasts()).toEqual([]);
    await wait(1);
    expect(toasts()).toEqual(['Error.AnError']);

    release({});
    await wait();
    expect(opened()).toEqual([]);
    expect(toasts()).toEqual(['Error.AnError']);
    expect(location.hash).toBe(fragment);
  });

  describe('once the chat has started to open', () => {
    let fail: (error: unknown) => void;
    // * the chat does not mark itself failed for a history that fails after its answer has started
    let failUnmarked: (error: unknown) => void;
    let render: () => void;
    let landed: number[];

    beforeEach(() => {
      const app = mocks.appImManager;
      chats.set(CHANNEL_ID, channel);
      landed = [];
      app.op = vi.fn((options: any) => {
        dispatch('peer_changing', app.chat);
        app.chat.peerId = options.peer.id.toPeerId(true);
        const tempId = ++app.chat.bubbles.peerChangeId;
        // showing the column takes the address
        appNavigationController.overrideHash('' + app.chat.peerId);
        return new Promise<void>((resolve, reject) => {
          // the chat's render lands only while it is still the current change, as the bubbles' own does
          render = () => {
            if(app.chat.bubbles.peerChangeId !== tempId) return reject(new Error('peer changed'));
            landed.push(options.lastMsgId);
            resolve();
          };
          fail = (error) => {
            app.chat.peerChangeFailed = true;
            reject(error);
          };
          failUnmarked = reject;
        });
      });
    });

    it('takes a refusal that comes then as any other: one message, and the failed chat is closed', async() => {
      openFromAddressBar();
      await wait();

      // * let go of between the two reads
      fail({type: 'PEER_ID_INVALID', historyOf: {peerId: PEER_ID}});
      await wait(1000);

      expect(toasts()).toEqual(['LinkNotFound']);
      expect(mocks.appImManager.setPeer).toHaveBeenCalledTimes(1);
      expect(location.hash).toBe('');
    });

    it('shows the general message once and keeps the link when closing the chat throws', async() => {
      mocks.appImManager.setPeer = vi.fn(() => {
        throw new Error('the chat could not be closed');
      });
      openFromAddressBar();
      await wait(15_000);
      await wait(1000);

      expect(toasts()).toEqual(['Error.AnError']);
      expect(location.hash).toBe(fragment);
    });

    it('stops listening when the link cannot be put back into the address', async() => {
      openFromAddressBar();
      await wait();
      const override = appNavigationController.overrideHash.bind(appNavigationController);
      vi.spyOn(appNavigationController, 'overrideHash').mockImplementation((hash) => {
        if(hash === fragment) throw new Error('the address could not be set');
        override(hash);
      });

      fail({type: 'NETWORK_BAD_RESPONSE'});
      await wait(1000);

      expect([listeners.get('peer_changing').size, listeners.get('chat_changing').size]).toEqual([0, 0]);
    });

    it('keeps the reason of a failure that is not an object', async() => {
      const opening = openPrivatePostLinkOrThrow(link);
      const failed = expect(opening).rejects.toBe(null);
      await wait();

      fail(null);
      await wait(1000);

      await failed;
    });

    it('keeps the link when the post does not show', async() => {
      openFromAddressBar();
      await wait();

      fail({type: 'NETWORK_BAD_RESPONSE'});
      await wait(1000);

      expect(toasts()).toEqual(['Error.AnError']);
      expect(mocks.appImManager.setPeer).toHaveBeenCalledTimes(1);
      expect(location.hash).toBe(fragment);
    });

    it('closes the chat that failed without saying so, and keeps the link', async() => {
      openFromAddressBar();
      await wait(1000);

      failUnmarked({type: 'NETWORK_BAD_RESPONSE'});
      await wait(1000);

      expect(toasts()).toEqual(['Error.AnError']);
      expect(mocks.appImManager.setPeer).toHaveBeenCalledTimes(1);
      expect(location.hash).toBe(fragment);
    });

    it('stays in the chat the user was in when a jump within it fails', async() => {
      mocks.appImManager.chat.peerId = PEER_ID;
      click();
      await wait();

      failUnmarked({type: 'NETWORK_BAD_RESPONSE'});
      await wait(1000);

      expect(toasts()).toEqual(['Error.AnError']);
      expect(mocks.appImManager.setPeer).not.toHaveBeenCalled();
      expect(mocks.appImManager.setInnerPeer).not.toHaveBeenCalled();
    });

    it('lands nowhere when the render comes after 15 seconds: the chat is closed and the link kept', async() => {
      openFromAddressBar();
      await wait(15_000);
      expect(toasts()).toEqual(['Error.AnError']);

      render();
      await wait(1000);

      expect(landed).toEqual([]);
      expect(mocks.appImManager.setPeer).toHaveBeenCalledTimes(1);
      expect(toasts()).toEqual(['Error.AnError']);
      expect(location.hash).toBe(fragment);
    });

    it('opens the chat again, rather than closing it, when the jump was within the chat the user was in', async() => {
      mocks.appImManager.chat.peerId = PEER_ID;

      click();
      await wait(15_000);
      render();
      await wait(1000);

      expect(landed).toEqual([]);
      expect(mocks.appImManager.setPeer).not.toHaveBeenCalled();
      expect(mocks.appImManager.setInnerPeer).toHaveBeenCalledWith(expect.objectContaining({peerId: PEER_ID}));
    });

    it.each([
      ['a link is clicked', () => clickLink('#elsewhere')],
      // * as a bot's button follows its link, with no click on an anchor in the page
      ['an in-app link is followed by other means', () => {
        addAnchorListener({name: 'addstickers', callback: () => {}});
        (window as any).addstickers(Object.assign(document.createElement('a'), {href: 'https://t.me/addstickers/pack'}));
      }],
      ['another link is opened from the address bar', () => {
        mocks.managers.appUsersManager.resolveUsername = vi.fn(() => new Promise(() => {}));
        openFragmentHash(encodeFragmentLink({type: 1, username: 'somebody'}), true).catch(() => {});
      }]
    ])('lands nowhere, without a word, when %s before the render', async(_, cancel) => {
      openFromAddressBar();
      await wait();

      cancel();
      await wait();
      render();
      await wait(20_000);

      expect(landed).toEqual([]);
      expect(toasts()).toEqual([]);
      expect(mocks.appImManager.setPeer).toHaveBeenCalledTimes(1);
    });

    it('goes on when the clicked link is the row of the chat that is opening', async() => {
      openFromAddressBar();
      await wait();

      clickLink('#' + PEER_ID, PEER_ID);
      render();
      await wait();

      expect(landed).toEqual([2]);
    });

    it('counts the link as opened only when the post is shown', async() => {
      const done = vi.fn();
      openPrivatePostLinkOrThrow(link).then(done);
      await wait();
      expect(done).not.toHaveBeenCalled();

      render();
      await wait();
      expect(done).toHaveBeenCalled();
      expect(toasts()).toEqual([]);
    });

    it('says nothing when another chat is opened before the post shows', async() => {
      openFromAddressBar();
      await wait();

      dispatch('peer_changing', mocks.appImManager.chat);
      mocks.appImManager.chat.peerId = 7;
      await wait();
      fail(new Error('peer changed'));
      await wait(20_000);

      expect(toasts()).toEqual([]);
      expect(mocks.appImManager.setPeer).not.toHaveBeenCalled();
    });
  });

  // * a forum topic or a thread is looked up before the chat takes the peer
  it.each([
    ['the 15 seconds are over', async() => {
      await wait(15_000);
    }],
    ['a link is clicked', async() => {
      clickLink('#elsewhere');
      await wait();
    }]
  ])('leaves the chat alone, and tells the app to drop it, when %s before the chat is reached', async(_, end) => {
    const app = mocks.appImManager;
    chats.set(CHANNEL_ID, channel);
    app.chat.peerId = PEER_ID;
    app.op = vi.fn(() => new Promise(() => {}));

    click();
    await wait();
    expect(opened()[0].dropped({peerId: PEER_ID})).toBe(false);
    await end();

    expect(opened()[0].dropped({peerId: PEER_ID})).toBe(true);
    expect(app.chat.bubbles.peerChangeId).toBe(0);
    expect(app.setPeer).not.toHaveBeenCalled();
    expect(app.setInnerPeer).not.toHaveBeenCalled();
  });

  // * the tab still shows the account that opened the link, and the app would open the post there
  it('drops the chat, without a word, when an account switch gets under way while it is looked up', async() => {
    chats.set(CHANNEL_ID, channel);
    let reach: () => void;
    let dropped: boolean;
    mocks.appImManager.op = vi.fn((options: any) => new Promise<void>((resolve) => reach = () => {
      dropped = options.dropped({peerId: PEER_ID});
      resolve();
    }));

    openFromAddressBar();
    await wait();
    setAccountSwitchingTo(2);
    reach();
    await wait(20_000);

    expect(dropped).toBe(true);
    expect(toasts()).toEqual([]);
    expect(location.hash).toBe(fragment);
  });

  describe('a post in a forum topic', () => {
    const TOPIC = OFFSET + 5;
    const OTHER_TOPIC = OFFSET + 9;
    // * the topic is looked up, then the chat takes it, then it renders
    let reach: () => void;
    let render: () => void;
    let dropped: boolean;
    let done: () => void;

    beforeEach(() => {
      const app = mocks.appImManager;
      chats.set(CHANNEL_ID, channel);
      dropped = undefined;
      app.chat.peerId = PEER_ID;
      app.op = vi.fn((options: any) => new Promise<void>((resolve) => {
        render = resolve;
        reach = () => {
          dropped = options.dropped({peerId: PEER_ID, threadId: TOPIC});
          if(dropped) return resolve();
          // * a topic has a chat of its own
          app.chat = {...createChat(PEER_ID), threadId: TOPIC};
          dispatch('peer_changing', app.chat);
        };
      }));
      done = vi.fn();
      openPrivatePostLinkOrThrow(link).then(done, () => {});
    });

    // * the last number is how often the chat still opening is closed: a click comes before the app
    // * has moved anywhere, as for a link clicked to another chat
    const switches: [string, () => void, number][] = [
      ['another topic is opened', () => {
        const {chat} = mocks.appImManager;
        dispatch('peer_changing', chat);
        chat.threadId = OTHER_TOPIC;
      }, 0],
      ['another topic is returned to', () => {
        const app = mocks.appImManager;
        const from = app.chat;
        app.chat = {...createChat(PEER_ID), threadId: OTHER_TOPIC};
        dispatch('chat_changing', {from, to: app.chat});
      }, 0],
      ['the row of another topic is clicked', () => clickLink('#' + PEER_ID, PEER_ID, OTHER_TOPIC), 1]
    ];

    it.each(switches)('is not opened when %s while the topic is looked up', async(_, change) => {
      await wait();

      change();
      await wait();
      reach();
      await wait(20_000);

      expect(dropped).toBe(true);
      expect(done).not.toHaveBeenCalled();
      expect(toasts()).toEqual([]);
      expect(mocks.appImManager.setPeer).not.toHaveBeenCalled();
      expect(mocks.appImManager.setInnerPeer).not.toHaveBeenCalled();
    });

    it.each(switches)('lands nowhere, without a word, when %s before the render', async(_, change, closed) => {
      await wait();
      reach();
      await wait();

      change();
      await wait();
      render();
      await wait(20_000);

      expect(done).not.toHaveBeenCalled();
      expect(toasts()).toEqual([]);
      expect(mocks.appImManager.setPeer).toHaveBeenCalledTimes(closed);
      expect(mocks.appImManager.setInnerPeer).not.toHaveBeenCalled();
    });

    it('is not called off by its own change to that topic', async() => {
      await wait();
      reach();
      await wait();
      render();
      await wait();

      expect(dropped).toBe(false);
      expect(done).toHaveBeenCalled();
    });
  });

  describe('a pending opening', () => {
    let release: () => void;

    beforeEach(() => {
      chats.set(CHANNEL_ID, channel);
      server['messages.getHistory'] = () => new Promise((resolve) => release = () => resolve({}));
    });

    const cancellations: [string, () => void][] = [
      ['another chat is opened', () => {
        const {chat} = mocks.appImManager;
        dispatch('peer_changing', chat);
        chat.peerId = 7;
      }],
      ['a topic of the chat is opened', () => {
        const {chat} = mocks.appImManager;
        dispatch('peer_changing', chat);
        chat.peerId = PEER_ID;
        chat.threadId = OFFSET + 9;
      }],
      ['the previous chat is returned to', () => {
        dispatch('chat_changing', {from: mocks.appImManager.chat, to: {peerId: 7}});
      }],
      ['a link is clicked', () => clickLink('#elsewhere')],
      ['another link is opened from the address bar', () => {
        openFragmentHash(encodeFragmentLink({type: 1, username: 'somebody'}), true).catch(() => {});
      }],
      ['the account is switched', () => {
        setCurrentAccount(2);
      }]
    ];

    it.each(cancellations)('is dropped without a word when %s', async(_, cancel) => {
      mocks.managers.appUsersManager.resolveUsername = vi.fn(() => new Promise(() => {}));
      const clicked = vi.fn();
      openFromAddressBar();
      click().then(clicked);
      await wait();

      cancel();
      await wait();
      release();
      await wait(20_000);

      expect(opened()).toEqual([]);
      expect(toasts()).toEqual([]);
    });

    it('leaves the address to the link that took its place', async() => {
      openFromAddressBar();
      await wait();
      server['messages.getHistory'] = cut;
      openFragmentHash(fragment, true);
      await wait();

      expect(location.hash).toBe(fragment);
      expect(toasts()).toEqual([]);

      await wait(15_000);
      expect(toasts()).toEqual(['Error.AnError']);
      expect(location.hash).toBe(fragment);
    });
  });

  // * the lookup without an access hash can be refused long after nobody waits for it
  it.each([
    ['the zero-hash lookup is refused', 'channels.getChannels', undefined],
    ['a forbidden channel is asked for again', 'channels.getChannels', forbidden],
    ['the history read is still to come', 'channels.getChannels', channel]
  ])('asks for nothing more when %s after the 15 seconds', async(_, method, cached) => {
    const late: (() => void)[] = [];
    if(cached) chats.set(CHANNEL_ID, cached === channel ? forbidden : cached);
    server[method] = () => new Promise((resolve, reject) => late.push(() => cached ?
      resolve({chats: [channel]}) :
      reject({code: 400, type: 'PEER_ID_INVALID'})));

    // * two links, one after the other, each with its reply still on the way
    click();
    await wait(1000);
    click();
    await wait(15_000);
    expect(toasts()).toEqual(['Error.AnError']);

    for(const reply of late) {
      reply();
      await wait(1000);
    }

    expect(requests('messages.getDialogs')).toBe(0);
    expect(requests('messages.getHistory')).toBe(0);
    expect(toasts()).toEqual(['Error.AnError']);
  });

  // * a same-server post clicked in a chat while the address bar's link waits for its history
  describe('a post link clicked while another waits in the address bar', () => {
    const clickPost = () => {
      addAnchorListener({name: 'fragmentPost', noPathnameParams: true, noUriParams: true,
        callback: ({element}) => openFragmentPostClick(element.href)});
      const anchor = document.createElement('a');
      anchor.href = 'https://web.teagram.io/' + encodeFragmentLink({type: 3, channelId: BigInt(42), messageId: BigInt(3)});
      anchor.addEventListener('click', (e) => {
        e.preventDefault();
        (window as any).fragmentPost(anchor);
      });
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
    };

    it.each([
      ['refused', fail('PEER_ID_INVALID'), 'LinkNotFound'],
      ['not answered in time', cut, 'Error.AnError']
    ])('takes that link out of the address when it is %s', async(_, reply, toast) => {
      chats.set(CHANNEL_ID, channel);
      server['messages.getHistory'] = (params) => params.offset_id === 2 ? cut(params) : reply(params);
      openFromAddressBar();
      await wait();

      clickPost();
      await wait(20_000);

      expect(requests('messages.getHistory')).toBe(2);
      expect(toasts()).toEqual([toast]);
      expect(location.hash).toBe('');
    });
  });

  // * the chat's render asks for more than the opening's own read, and shares a request already under way
  describe('when the chat reads the history to render the post', () => {
    const render = (peerId: PeerId, fresh?: boolean) =>
      mocks.managers.appMessagesManager.requestHistory({peerId, offsetId: POST_MID, limit: 50, fresh});

    beforeEach(() => {
      const app = mocks.appImManager;
      chats.set(CHANNEL_ID, channel);
      app.op = vi.fn(async(options: any) => {
        const peerId = options.peer.id.toPeerId(true);
        if(options.dropped({peerId})) return;
        dispatch('peer_changing', app.chat);
        app.chat.peerId = peerId;
        try {
          await render(app.chat.peerId, options.fresh);
        } catch(error) {
          app.chat.peerChangeFailed = true;
          throw error;
        }
      });
    });

    it('asks anew on the next try, while the first request waits out its retries', async() => {
      server['messages.getHistory'] = (params) => params.limit === 1 ? Promise.resolve({}) : serverFault();
      openFromAddressBar();
      await wait(15_000);
      expect(toasts()).toEqual(['Error.AnError']);
      // the client waits a minute between retries by now
      await wait(300_000);

      server['messages.getHistory'] = answer({});
      const landed = vi.fn();
      openPrivatePostLinkOrThrow(link).then(landed, () => {});
      await wait(1000);

      expect(landed).toHaveBeenCalled();
      expect(toasts()).toEqual(['Error.AnError']);
    });

    const OTHER_PEER = (GROUP_ID + 2).toPeerId(true);
    const TOPIC = OFFSET + 9;
    type Read = {threadId?: number, offsetId?: number, addOffset?: number, limit?: number};
    // * a read of another caller's, told apart from the opening's own by its size
    const read = (peerId: PeerId, options?: Read) =>
      mocks.managers.appMessagesManager.requestHistory({peerId, offsetId: POST_MID, limit: 30, ...options});
    const sent = (limit = 30) => wire.mock.calls.filter(([, params]) => params.limit === limit).length;

    it.each<[string, PeerId, Read]>([
      ['the history of another chat', OTHER_PEER, {}],
      ['the replies of a topic of the same chat', PEER_ID, {threadId: TOPIC}],
      ['another page of the same chat', PEER_ID, {offsetId: OFFSET + 900}],
      ['a page of another size around the post', PEER_ID, {}],
      ['the newest page in another size', PEER_ID, {offsetId: 0}],
      ['the rest of an album elsewhere in the chat', PEER_ID, {offsetId: OFFSET + 900, addOffset: -11, limit: 22}]
    ])('leaves %s that is under way to be shared', async(_, peerId, options) => {
      const limit = options.limit ?? 30;
      const hangs = (params: any) => params.limit === limit ? cut() : Promise.resolve({});
      server['messages.getHistory'] = server['messages.getReplies'] = hangs;
      read(peerId, options);
      await wait();

      click();
      await wait(1000);
      read(peerId, options);
      await wait();

      expect(sent(limit)).toBe(1);
      expect(toasts()).toEqual([]);
    });

    // * the chat's read as the worker makes it: its error says which history failed
    const workerRead = (options: {peerId: PeerId, threadId?: number}) => AppMessagesManager.prototype.requestHistory.call(
      Object.assign(Object.create(AppMessagesManager.prototype), {
        apiManager,
        appPeersManager: {getInputPeerById: inputPeer},
        appChatsManager: {forbidChannel: () => {}},
        getMessageByPeer: (): undefined => undefined,
        getChannelAvailableMinIdGeneration: () => 0,
        getHistoryType: () => options.threadId ? HistoryType.Thread : HistoryType.Chat
      }),
      {...options, offsetId: POST_MID, limit: 50, fresh: true}
    );

    const chatReads = (from?: PeerId) => {
      const app = mocks.appImManager;
      app.op = vi.fn(async(options: any) => {
        const peerId = options.peer.id.toPeerId(true);
        if(options.dropped({peerId, threadId: options.threadId})) return;
        app.chat.peerId = peerId;
        app.chat.threadId = options.threadId;
        await workerRead({peerId: from ?? peerId, threadId: options.threadId});
      });
    };

    // * an upgraded group's older messages are read from the group it was, which may refuse
    it('keeps the link when what is refused is not the post asked for', async() => {
      chatReads(-7 as PeerId);
      server['messages.getHistory'] = (params) => params.peer.peer_id === -7 ? fail('PEER_ID_INVALID')() : Promise.resolve({});

      openFromAddressBar();
      await wait(1000);

      expect(toasts()).toEqual(['Error.AnError']);
      expect(location.hash).toBe(fragment);
    });

    it('refuses the link at once when the post is refused by then, though the connection drops just after', async() => {
      chatReads();
      let read = 0;
      // * the opening's own read, the chat's, and from then on nothing answers
      const answers = [answer({}), fail('CHANNEL_PRIVATE')];
      server['messages.getHistory'] = () => (answers[read++] || cut)();

      openFromAddressBar();
      await wait(1000);

      expect(toasts()).toEqual(['LinkNotFound']);
      expect(location.hash).toBe('');
      expect(read).toBe(2);

      await wait(20_000);
      expect(toasts()).toEqual(['LinkNotFound']);
    });

    it('refuses a comment link when the replies it renders are refused, though the group\'s history is not', async() => {
      chatReads();
      const group = {_: 'channel', id: GROUP_ID};
      server['messages.getDiscussionMessage'] = answer({chats: [group], message: {peerId: GROUP_ID.toPeerId(true), mid: TOPIC}});
      server['messages.getHistory'] = answer({});
      server['messages.getReplies'] = fail('CHANNEL_PRIVATE');

      openPrivatePostLink({...link, comment: '5'});
      await wait(1000);

      expect(toasts()).toEqual(['LinkNotFound']);
    });
  });

  // * the chat then goes to a neighbour of it, or stays where it was
  it('does not count a post that is not there as opened', async() => {
    chats.set(CHANNEL_ID, channel);
    mocks.appImManager.chat.bubbles.getMountedBubble.mockResolvedValue(undefined);

    openFromAddressBar();
    await wait(1000);

    expect(opened()).toHaveLength(1);
    expect(toasts()).toEqual(['MessageNotFound']);
    expect(location.hash).toBe(fragment);

    await wait(20_000);
    expect(toasts()).toEqual(['MessageNotFound']);
    expect(mocks.appImManager.setPeer).not.toHaveBeenCalled();
  });

  // * closing the chat that failed takes a moment, and the address is restored after it
  describe.each([
    ['a second link is opened', () => {
      server['messages.getHistory'] = cut;
      openFragmentHash(encodeFragmentLink({type: 3, channelId: BigInt(42), messageId: BigInt(3)}), true);
    }],
    ['another chat\'s row is clicked', () => clickLink('#7', 7 as PeerId)],
    ['another chat is opened', () => {
      const {chat} = mocks.appImManager;
      chat.peerId = 7;
      dispatch('peer_changing', chat);
    }],
    ['the account is switched', () => setCurrentAccount(2)]
  ])('when %s before a failed chat has closed', (_, act) => {
    it('does not put the failed link back', async() => {
      chats.set(CHANNEL_ID, channel);
      const app = mocks.appImManager;
      app.op = vi.fn(async(options: any) => {
        app.chat.peerId = options.peer.id.toPeerId(true);
        app.chat.peerChangeFailed = true;
        throw {type: 'NETWORK_BAD_RESPONSE'};
      });
      openFromAddressBar();
      await wait();
      expect(app.setPeer).toHaveBeenCalledTimes(1);

      act();
      await wait(1000);

      expect(location.hash).not.toBe(fragment);
    });
  });

  // * a caller that asked first is answered by its own request, not by one of the link's that still waits
  describe.each<[string, string, (worker: any, fresh: boolean) => Promise<unknown>]>([
    ['the comments', 'messages.getDiscussionMessage', (worker, fresh) =>
      worker.getDiscussionMessage(PEER_ID, POST_MID, false, 0, fresh)],
    ['the history', 'messages.getHistory', (worker, fresh) =>
      worker.requestHistory({peerId: PEER_ID, offsetId: POST_MID, limit: 1, fresh})]
  ])('when the link reads %s another caller is reading', (_, method, read) => {
    it('leaves that caller its own answer', async() => {
      const worker = Object.assign(Object.create(AppMessagesManager.prototype), {
        apiManager,
        appPeersManager: {getInputPeerById: inputPeer},
        getMessageByPeer: (): undefined => undefined,
        getChannelAvailableMinIdGeneration: () => 0,
        getHistoryType: () => HistoryType.Chat,
        saveApiResult: () => {},
        log: () => {}
      });
      let answerFirst: (value: unknown) => void;
      server[method] = () => new Promise((resolve) => answerFirst = resolve);
      const answered = vi.fn();
      read(worker, false).then(answered);
      await wait();
      const first = answerFirst;

      server[method] = serverFault;
      read(worker, true).catch(() => {});
      await wait();
      // * the link sent one of its own, which is the one the API client retries
      expect(requests(method)).toBe(2);
      first({messages: [], chats: [], users: []});
      await wait();

      expect(answered).toHaveBeenCalledTimes(1);
    });
  });

  // * only the link's own requests are sent anew
  it('leaves other callers sharing a channel lookup and a list of chats under way', async() => {
    server['channels.getChannels'] = cut;
    server['messages.getDialogs'] = cut;
    const {appChatsManager, dialogsStorage} = mocks.managers;

    appChatsManager.resolveChannel(CHANNEL_ID);
    appChatsManager.resolveChannel(CHANNEL_ID);
    dialogsStorage.getServerChannelsMissingLocally();
    dialogsStorage.getServerChannelsMissingLocally();
    await wait();
    expect([requests('channels.getChannels'), requests('messages.getDialogs')]).toEqual([1, 1]);

    appChatsManager.resolveChannel(CHANNEL_ID, true);
    dialogsStorage.getServerChannelsMissingLocally(true);
    await wait();
    expect([requests('channels.getChannels'), requests('messages.getDialogs')]).toEqual([2, 2]);
  });

  it('counts the 15 seconds from the link, not from when its code arrived', async() => {
    chats.set(CHANNEL_ID, channel);
    server['messages.getHistory'] = cut;
    mocks.appImManager.linkAskedAt = Date.now() - 10_000;

    click();
    await wait(5000);
    expect(toasts()).toEqual(['Error.AnError']);
  });

  it('is not refused while a later page of the list of chats is still on its way', async() => {
    const slice = (count: number, length: number) => answer({
      _: 'messages.dialogsSlice', count, messages: [], chats: [], users: [],
      dialogs: Array.from({length}, () => ({_: 'dialog', peer: ++pages, top_message: 1}))
    });
    // * the server counts the channels on the first page alone
    const list = [slice(202, 101), slice(201, 100), cut];
    let asked = 0;
    server['messages.getDialogs'] = () => list[asked++]();

    openFromAddressBar();
    await wait(15_000);

    expect(requests('messages.getDialogs')).toBe(3);
    expect(toasts()).toEqual(['Error.AnError']);
    expect(location.hash).toBe(fragment);
  });
});
