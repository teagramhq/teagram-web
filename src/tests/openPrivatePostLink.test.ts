import '@helpers/peerIdPolyfill';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {ApiManager} from '@appManagers/apiManager';
import {PerformanceRpcTrace} from '@appManagers/performanceTrace';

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
import {openFragmentHash} from '@/lib/fragmentLinkOpen';
import {openPrivatePostLink, openPrivatePostLinkOrThrow} from '@/lib/openPrivatePostLink';
import {setCurrentAccount} from '@lib/accounts/getCurrentAccount';
import appNavigationController from '@components/appNavigationController';
import {encodeFragmentLink} from '@/tests/helpers/fragmentLink';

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
const requests = (method: string) => wire.mock.calls.filter(([name]) => name === method).length;

let wire: ReturnType<typeof vi.fn>;
let chats: Map<number, any>;
let held: Set<number>;
let listeners: Map<string, Set<(...args: any[]) => void>>;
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
  const apiManager = createApiManager();
  const save = (result: any) => {
    result.chats?.forEach((chat: any) => chats.set(chat.id, chat));
    return result;
  };
  const single = (method: string, params: any, overwrite?: boolean) => apiManager.invokeApiSingleProcess({method, params, options: {overwrite}});

  Object.assign(mocks.managers, {
    appChatsManager: {
      getChat: vi.fn(async(chatId: number) => chats.get(chatId)),
      resolveChannel: vi.fn(() => apiManager.invokeApiSingle('channels.getChannels', {}).then(save)),
      getChannels: vi.fn(() => apiManager.invokeApi('channels.getChannels', {id: [{}]}).then(save))
    },
    appUsersManager: {
      isBotforum: vi.fn(async() => false),
      getUser: vi.fn(async(): Promise<any> => undefined)
    },
    appMessagesIdsManager: {generateMessageId: vi.fn(async(id: number) => OFFSET + id)},
    appMessagesManager: {
      getMessageByPeer: vi.fn(async(_peerId: number, mid: number) => held.has(mid) ? {mid} : undefined),
      requestHistory: vi.fn((options: any, overwrite?: boolean) => single('messages.getHistory', options, overwrite)),
      getDiscussionMessage: vi.fn((_peerId: PeerId, _mid: number, overwrite?: boolean) => {
        return single('messages.getDiscussionMessage', {}, overwrite).then(save).then((result: any) => result.message);
      })
    },
    dialogsStorage: {
      // the worker's walk of the server's list, page by page
      getServerChannelsMissingLocally: vi.fn(async() => {
        for(let isEnd = false; !isEnd;) {
          isEnd = save(await single('messages.getDialogs', {})).isEnd;
        }
        return [] as PeerId[];
      })
    }
  });
}

function setUpApp() {
  listeners = new Map();
  dispatch = (name, ...args) => listeners.get(name)?.forEach((listener) => listener(...args));
  const app = mocks.appImManager;
  Object.assign(app, {
    chat: {peerId: 0, peerChangeFailed: false},
    // the chat takes the peer as the app's own does: told first, then moved
    op: vi.fn(async(options: any) => {
      dispatch('peer_changing', app.chat);
      app.chat.peerId = options.peer.id.toPeerId(true);
    }),
    setPeer: vi.fn(async() => {
      app.chat.peerId = 0;
      app.chat.peerChangeFailed = false;
      appNavigationController.overrideHash('');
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
    server['messages.getDialogs'] = answer({chats: [], isEnd: true});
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

      expect(opened()).toEqual([expect.objectContaining({peer: channel, lastMsgId: 2, waitForRender: true, quiet: true})]);
      expect(toasts()).toEqual([]);
      expect(location.hash).toBe('');
    };

    it('lands on the post of a loaded channel after the server read it', async() => {
      chats.set(CHANNEL_ID, channel);

      await lands();

      expect(mocks.managers.appMessagesManager.requestHistory).toHaveBeenCalledWith(
        expect.objectContaining({peerId: PEER_ID, offsetId: POST_MID}), true);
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
        server['messages.getDialogs'] = answer({chats: [channel], isEnd: true});

        await lands();
      });

      it.each([
        ['stalls', cut],
        ['fails', fail('TIMEOUT')],
        ['keeps failing with a 500', serverFault]
      ])('lands when the loading of further chats %s after the channel arrived', async(_, rest) => {
        let pages = 0;
        server['messages.getDialogs'] = () => pages++ ? rest() : Promise.resolve({chats: [channel], isEnd: false});

        openFromAddressBar();
        await wait(500);

        expect(opened()).toHaveLength(1);
        await wait(20_000);
        expect(toasts()).toEqual([]);
        expect(location.hash).toBe('');
      });

      it('shares one loading between links opened at once, and asks again for a later one', async() => {
        click();
        click();
        await wait();
        expect(requests('messages.getDialogs')).toBe(1);

        click();
        await wait();
        expect(requests('messages.getDialogs')).toBe(2);
      });

      it('lands on the channel that arrives while its page is still the only one', async() => {
        let release: (value: unknown) => void;
        server['messages.getDialogs'] = () => new Promise((resolve) => release = resolve);

        openFromAddressBar();
        await wait(1000);
        expect(opened()).toEqual([]);

        release({chats: [channel], isEnd: true});
        await wait();
        expect(opened()).toHaveLength(1);
      });

      it('is not refused when the chats do not load, and lands on the next try', async() => {
        server['messages.getDialogs'] = fail('PEER_ID_INVALID');

        openFromAddressBar();
        await wait();

        expect(toasts()).toEqual(['Error.AnError']);
        expect(location.hash).toBe(fragment);

        server['messages.getDialogs'] = answer({chats: [channel], isEnd: true});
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

  // the last value is how long the client may still take to repeat a request that is under way, which
  // a later opening waits for rather than asking again
  const failures: [string, () => void, () => void, number][] = [];
  for(const [how, reply] of [['the connection is cut', cut], ['the server answers 500 each time', serverFault]] as const) {
    const loaded = () => {
      chats.set(CHANNEL_ID, channel);
    };
    const heal = () => {
      server['channels.getChannels'] = answer({chats: [channel]});
      server['messages.getHistory'] = answer({});
      server['messages.getDialogs'] = answer({chats: [channel], isEnd: true});
      waiting.splice(0).forEach((send) => send());
    };
    failures.push(
      [how + ' on the history read', () => {
        loaded();
        server['messages.getHistory'] = reply;
      }, heal, 0],
      [how + ' on the request for the channel', () => {
        server['channels.getChannels'] = reply;
      }, heal, reply === serverFault ? 60_000 : 0],
      [how + ' on the request for a forbidden channel', () => {
        chats.set(CHANNEL_ID, forbidden);
        server['channels.getChannels'] = reply;
      }, heal, 0]
    );
  }
  failures.push(['the request fails for another reason', () => {
    chats.set(CHANNEL_ID, channel);
    server['messages.getHistory'] = fail('FLOOD_WAIT_X', 420);
  }, () => {
    server['messages.getHistory'] = answer({});
  }, 0]);

  describe.each(failures)('when %s', (_, arrange, heal, backoff) => {
    beforeEach(arrange);

    it('shows the general message once within 15 seconds and keeps the link, which works later', async() => {
      openFromAddressBar();
      await wait(15_000);

      expect(toasts()).toEqual(['Error.AnError']);
      expect(location.hash).toBe(fragment);
      expect(opened()).toEqual([]);

      await wait(60_000);
      expect(toasts()).toEqual(['Error.AnError']);
      expect(opened()).toEqual([]);

      heal();
      await wait(backoff);
      openFragmentHash(fragment, true);
      await wait(1000);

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

  it('opens the thread of a link that names both a thread and a comment', async() => {
    server['channels.getChannels'] = answer({chats: [channel]});

    openPrivatePostLink({...link, comment: '5', thread: '3'});
    await wait();

    expect(requests('messages.getDiscussionMessage')).toBe(0);
    expect(opened()).toEqual([expect.objectContaining({peer: channel, threadId: 3, lastMsgId: 2})]);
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
    let render: () => void;

    beforeEach(() => {
      const app = mocks.appImManager;
      chats.set(CHANNEL_ID, channel);
      app.op = vi.fn((options: any) => {
        dispatch('peer_changing', app.chat);
        app.chat.peerId = options.peer.id.toPeerId(true);
        // showing the column takes the address
        appNavigationController.overrideHash('' + app.chat.peerId);
        return new Promise<void>((resolve, reject) => {
          render = resolve;
          fail = (error) => {
            app.chat.peerChangeFailed = true;
            reject(error);
          };
        });
      });
    });

    it('takes a refusal that comes then as any other: one message, and the failed chat is closed', async() => {
      openFromAddressBar();
      await wait();

      fail({type: 'PEER_ID_INVALID'});
      await wait();

      expect(toasts()).toEqual(['LinkNotFound']);
      expect(mocks.appImManager.setPeer).toHaveBeenCalledTimes(1);
      expect(location.hash).toBe('');
    });

    it('keeps the link when the post does not show', async() => {
      openFromAddressBar();
      await wait();

      fail({type: 'NETWORK_BAD_RESPONSE'});
      await wait();

      expect(toasts()).toEqual(['Error.AnError']);
      expect(location.hash).toBe(fragment);
    });

    it('keeps the link when the post is not shown in time', async() => {
      openFromAddressBar();
      await wait(15_000);

      expect(toasts()).toEqual(['Error.AnError']);
      expect(location.hash).toBe(fragment);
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
      ['the previous chat is returned to', () => {
        dispatch('chat_changing', {from: mocks.appImManager.chat, to: {peerId: 7}});
      }],
      ['a link is clicked', () => {
        const anchor = document.createElement('a');
        anchor.href = '#elsewhere';
        anchor.addEventListener('click', (e) => e.preventDefault());
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
      }],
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
});
