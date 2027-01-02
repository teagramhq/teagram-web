import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {ApiManager} from '@appManagers/apiManager';
import {AppMessagesManager} from '@appManagers/appMessagesManager';
import {PerformanceRpcTrace} from '@appManagers/performanceTrace';
import DialogsStorage from '@lib/storages/dialogs';
import appImManager from '@lib/appImManager';
import rootScope from '@lib/rootScope';
import {openPrivatePostLink} from '@lib/openPrivatePostLink';
import {setCurrentAccount} from '@lib/accounts/getCurrentAccount';

/** A private post link in a forum, opened by the app's own `op` */

const mocks = vi.hoisted(() => ({toastNew: vi.fn()}));
vi.mock('@components/toast', () => ({toast: mocks.toastNew, toastNew: mocks.toastNew}));

const CHANNEL_ID = 42;
const PEER_ID = CHANNEL_ID.toPeerId(true);
const OFFSET = 0x100000000;
const POST_MID = OFFSET + 5;
const channel = {_: 'channel', id: CHANNEL_ID, pFlags: {forum: true}};
// * the link to a topic: its post is the topic's first message
const link = {_: 'internalLinkTypePrivatePost', channel: '42', post: '5'} as any;

type Reply = () => Promise<any>;
const server: {[method: string]: Reply} = {};
const answer = (value: unknown): Reply => () => Promise.resolve(value);
const fail = (type: string, code = 400): Reply => () => Promise.reject({code, type});
const serverFault = fail('INTERNAL', 500);
const topics = (...list: unknown[]) => answer({_: 'messages.forumTopics', topics: list, messages: [], chats: [], users: [], count: list.length});
const posts = (...messages: unknown[]) => answer({_: 'messages.channelMessages', messages, chats: [], users: []});

const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const toasts = () => mocks.toastNew.mock.calls.map(([options]) => options.langPackKey);

let held: Map<number, any>;

function setUp() {
  const apiManager = Object.create(ApiManager.prototype);
  Object.assign(apiManager, {
    baseDcId: 2,
    performanceRpcTrace: new PerformanceRpcTrace(false),
    apiPromisesSingle: {},
    apiPromisesSingleProcess: {},
    log: Object.assign(() => {}, {error: () => {}, warn: () => {}})
  });
  vi.spyOn(apiManager, 'getNetworker' as any).mockImplementation(async() => ({
    wrapApiCall: (method: string) => server[method](),
    attachPromise: () => {},
    isStopped: () => false
  }));

  const generateMessageId = (id: number) => id < OFFSET ? OFFSET + id : id;
  // * the app's own reading of single messages and topics, with their batches
  const messagesManager = Object.assign(Object.create(AppMessagesManager.prototype), {
    apiManager,
    needSingleMessages: new Map(),
    inFlightSingleMessages: new Map(),
    deletedMessages: new Set(),
    missingMessages: new Set(),
    middleware: {get: () => () => true},
    rootScope: {dispatchEvent: () => {}},
    appPeersManager: {isChannel: () => true},
    appChatsManager: {getChannelInput: () => ({})},
    appMessagesIdsManager: {generateMessageId},
    getMessageByPeer: (_peerId: PeerId, mid: number) => held.get(mid),
    isEphemeralMessage: () => false,
    isMessageIdUnavailableByChannelCutoff: () => false,
    getChannelAvailableMinIdGeneration: () => 0,
    saveApiResult: ({messages}: any) => messages.forEach((message: any) => {
      if(message._ !== 'messageEmpty') held.set(generateMessageId(message.id), message);
    })
  });
  const dialogsStorage = Object.assign(Object.create(DialogsStorage.prototype), {
    apiManager,
    forumTopics: new Map(),
    appPeersManager: {isForum: () => true, isBotforum: () => false, getInputPeerById: () => ({})},
    appMessagesManager: messagesManager,
    createSearchIndex: () => ({}),
    getFolder: () => ({count: 1}),
    log: Object.assign(() => {}, {error: () => {}}),
    applyDialogs: ({topics}: any) => topics.forEach((topic: any) => {
      if(topic._ === 'forumTopic') {
        dialogsStorage.getForumTopicsCache(PEER_ID).topics.set(generateMessageId(topic.id), topic);
        topic.id = generateMessageId(topic.id);
      }
    })
  });

  const managers = {
    appChatsManager: {getChat: async() => channel, isForum: async() => true},
    appUsersManager: {isBotforum: async() => false, getUser: async(): Promise<undefined> => undefined},
    appPeersManager: {isBotforum: async() => false},
    appMessagesIdsManager: {generateMessageId: async(id: number) => generateMessageId(id)},
    appMessagesManager: {
      getMessageByPeer: async(peerId: PeerId, mid: number) => messagesManager.getMessageByPeer(peerId, mid),
      // * the opening's own read of the history before the post, which does not hold it
      requestHistory: async(): Promise<void> => {},
      reloadMessage: async(...args: Parameters<AppMessagesManager['reloadMessage']>) => messagesManager.reloadMessage(...args)
    },
    dialogsStorage: {
      getForumTopic: async(peerId: PeerId, id: number) => dialogsStorage.getForumTopic(peerId, id),
      getForumTopicOrReload: async(...args: Parameters<DialogsStorage['getForumTopicOrReload']>) =>
        dialogsStorage.getForumTopicOrReload(...args),
      getForumTopicById: async(...args: Parameters<DialogsStorage['getForumTopicById']>) =>
        dialogsStorage.getForumTopicById(...args)
    }
  };
  Object.assign(rootScope, {managers});

  const createChat = (peerId: PeerId, threadId?: number) => ({
    peerId,
    threadId,
    peerChangeFailed: false,
    bubbles: {peerChangeId: 0, cancelPeerChange: () => {}, getMountedBubble: async(fullMid: string) => held.has(+fullMid.split('_')[1]) ? {} : undefined}
  });
  const app = appImManager as any;
  Object.assign(app, {
    managers,
    chats: [createChat(0 as PeerId)],
    tabId: 1,
    selectTab: () => {},
    setPeer: async() => {},
    // * the chat takes the topic
    setInnerPeer: vi.fn(async({peerId, threadId}: any) => {
      app.chats = [createChat(peerId, threadId)];
    })
  });
  return app;
}

describe('a private post link in a forum', () => {
  let app: any;

  beforeEach(() => {
    vi.useFakeTimers();
    setCurrentAccount(1);
    held = new Map();
    mocks.toastNew.mockReset();
    // * the topic's first message is gone
    server['channels.getMessages'] = posts({_: 'messageEmpty', id: 5});
    server['messages.getForumTopicsByID'] = topics({_: 'forumTopic', id: 5});
    app = setUp();
  });

  afterEach(async() => {
    await wait(60_000);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const open = async() => {
    void openPrivatePostLink(link);
    await wait(1000);
  };

  it('opens a topic whose first message is gone, and reports nothing', async() => {
    await open();

    expect(app.setInnerPeer).toHaveBeenCalledWith(expect.objectContaining({peerId: PEER_ID, threadId: POST_MID}));
    await wait(20_000);
    expect(toasts()).toEqual([]);
  });

  it('says that a post which is no topic either was not found', async() => {
    server['messages.getForumTopicsByID'] = topics({_: 'forumTopicDeleted', id: 5});

    await open();

    expect(toasts()).toEqual(['MessageNotFound']);
  });

  it.each([
    ['the post', 'channels.getMessages'],
    ['the topic', 'messages.getForumTopicsByID']
  ])('lands on the next try while the first one\'s lookup of %s waits out its retries', async(_, method) => {
    const healthy = server[method];
    server[method] = serverFault;
    await open();
    await wait(15_000);
    expect(toasts()).toEqual(['Error.AnError']);
    // * the client waits a minute between retries by now
    await wait(300_000);
    expect(app.setInnerPeer).not.toHaveBeenCalled();

    server[method] = healthy;
    await open();

    expect(app.setInnerPeer).toHaveBeenCalledTimes(1);
    await wait(20_000);
    expect(toasts()).toEqual(['Error.AnError']);
  });

  it.each([
    ['CHANNEL_PRIVATE', 'LinkNotFound'],
    ['TIMEOUT', 'Error.AnError']
  ])('reports a lookup of the post answered with %s', async(type, toast) => {
    server['channels.getMessages'] = fail(type);

    await open();

    expect(toasts()).toEqual([toast]);
    expect(app.setInnerPeer).not.toHaveBeenCalled();
  });
});
