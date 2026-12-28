import {afterEach, describe, expect, it, vi} from 'vitest';
import '@helpers/peerIdPolyfill';
import {AppProfileManager} from '@appManagers/appProfileManager';
import {createFragmentLink, encodeFragmentLink} from '@lib/fragmentLink';
import {logger, LogTypes} from '@lib/logger';

const CHAT_ID = 7 as ChatId;

const inviteLink = (byte: number, host?: string) => {
  const link = createFragmentLink({type: 4, hash: new Uint8Array(16).fill(byte), host});
  return `https://web.teagram.io/${encodeFragmentLink(link)}`;
};

const OLD = inviteLink(1);
const OLDER = inviteLink(2);
const NEW = inviteLink(3);

function setup(options: {link?: string, rights?: boolean, usernames?: string[]} = {}) {
  const server = {
    link: options.link,
    nextLink: NEW,
    calls: [] as string[],
    read: undefined as () => Promise<void>,
    revoke: undefined as (hash: string) => Promise<boolean>,
    create: undefined as () => Promise<void>
  };
  const chat = {
    _: 'channel',
    id: CHAT_ID,
    pFlags: options.rights === false ? {} : {creator: true},
    usernames: options.usernames?.map((username) => ({_: 'username', username, pFlags: {active: true}}))
  };
  const fullChat: any = {_: 'channelFull'};

  const invokeApi = vi.fn(async(method: string, params: any) => {
    server.calls.push(method);
    if(method === 'messages.exportChatInvite') {
      await server.create?.();
      server.link = server.nextLink;
      return {_: 'chatInviteExported', link: server.link, pFlags: {}};
    }

    if(method === 'messages.revokeExportedChatInvite') {
      if(server.revoke) return server.revoke(params.hash);
      if(params.hash === server.link) server.link = undefined;
      return true;
    }

    throw new Error(`unexpected ${method}`);
  });

  const getChatFull = vi.fn(async(_id: ChatId, override?: boolean) => {
    server.calls.push(override ? 'fresh read' : 'cached read');
    await server.read?.();
    fullChat.exported_invite = server.link ? {_: 'chatInviteExported', link: server.link, pFlags: {}} : undefined;
    return fullChat;
  });

  const log = {error: vi.fn()};
  const manager = new AppProfileManager() as any;
  Object.assign(manager, {
    log,
    apiManager: {invokeApi},
    appChatsManager: {getChat: () => chat},
    appPeersManager: {getInputPeerById: (peerId: PeerId) => ({_: 'inputPeerChannel', channel_id: -peerId})},
    getChatFull,
    rootScope: {dispatchEvent: vi.fn()},
    modifyCachedFullChat: (_id: ChatId, modify: (full: any) => void) => modify(fullChat),
    expireCachedFullChat: vi.fn()
  });

  const count = (method: string) => server.calls.filter((call) => call === method).length;

  return {
    manager: manager as AppProfileManager,
    server,
    fullChat,
    invokeApi,
    log,
    expire: manager.expireCachedFullChat as ReturnType<typeof vi.fn>,
    exports: () => count('messages.exportChatInvite')
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('chat invite link', () => {
  it('shows the live link of a fresh answer without creating another', async() => {
    const {manager, server, fullChat} = setup({link: OLD});
    fullChat.exported_invite = {_: 'chatInviteExported', link: OLDER, pFlags: {}};

    await expect(manager.getChatInviteLink(CHAT_ID)).resolves.toBe(OLD);
    expect(server.calls).toEqual(['fresh read']);
  });

  it('creates one link for callers that ask at once, and none when asked again', async() => {
    const {manager, exports, fullChat} = setup();

    const links = await Promise.all([manager.getChatInviteLink(CHAT_ID), manager.getChatInviteLink(CHAT_ID)]);
    await manager.getChatInviteLink(CHAT_ID);

    expect(links).toEqual([NEW, NEW]);
    expect(exports()).toBe(1);
    expect(fullChat.exported_invite.link).toBe(NEW);
  });

  it('creates nothing when the read fails, and reads again on a retry', async() => {
    const {manager, server, exports} = setup();
    server.read = () => Promise.reject({type: 'FLOOD_WAIT_60'});

    await expect(manager.getChatInviteLink(CHAT_ID)).rejects.toBeTruthy();
    expect(exports()).toBe(0);

    server.read = undefined;
    server.link = OLD;
    await expect(manager.getChatInviteLink(CHAT_ID)).resolves.toBe(OLD);
    expect(exports()).toBe(0);
  });

  it('creates nothing while the server does not answer, and does not hold up a retry', async() => {
    vi.useFakeTimers();
    const {manager, server, exports} = setup();
    let answer: () => void;
    server.read = () => new Promise<void>((resolve) => { answer = resolve; });

    const request = expect(manager.getChatInviteLink(CHAT_ID)).rejects.toBeTruthy();
    await vi.advanceTimersByTimeAsync(10_000);
    await request;

    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(exports()).toBe(0);

    server.read = undefined;
    await expect(manager.getChatInviteLink(CHAT_ID)).resolves.toBe(NEW);
  });

  it('sends the export once, so a retry reads afresh before it exports again', async() => {
    const {manager, server, invokeApi, exports} = setup();
    server.create = () => Promise.reject({type: 'FLOOD_WAIT_3'});

    await expect(manager.getChatInviteLink(CHAT_ID)).rejects.toBeTruthy();
    // * the api manager would otherwise wait and send it again without a read
    expect(invokeApi).toHaveBeenCalledWith('messages.exportChatInvite', expect.anything(), {rawError: true});

    server.create = undefined;
    server.link = OLD;
    server.calls.length = 0;
    await expect(manager.getChatInviteLink(CHAT_ID)).resolves.toBe(OLD);
    expect(server.calls).toEqual(['fresh read']);
    expect(exports()).toBe(0);
  });

  it('creates nothing without the right to manage links', async() => {
    const {manager, exports} = setup({rights: false});

    await expect(manager.getChatInviteLink(CHAT_ID, true)).resolves.toBeUndefined();
    expect(exports()).toBe(0);
  });

  it('creates nothing on a public chat until it is being made private', async() => {
    const {manager, exports} = setup({usernames: ['links_test']});

    await expect(manager.getChatInviteLink(CHAT_ID)).resolves.toBeUndefined();
    expect(exports()).toBe(0);

    await expect(manager.getChatInviteLink(CHAT_ID, true)).resolves.toBe(NEW);
    expect(exports()).toBe(1);
  });
});

describe('chat invite link revocation', () => {
  it('revokes the named link, reads it gone and only then creates a new one', async() => {
    const {manager, server, invokeApi} = setup({link: OLD});

    await expect(manager.revokeChatInviteLink(CHAT_ID, OLD)).resolves.toEqual({kind: 'created', link: NEW});
    expect(server.calls).toEqual(['messages.revokeExportedChatInvite', 'fresh read', 'messages.exportChatInvite']);
    // * a revocation sent again by itself could land after the error was shown
    expect(invokeApi).toHaveBeenCalledWith('messages.revokeExportedChatInvite', {
      peer: {_: 'inputPeerChannel', channel_id: CHAT_ID},
      hash: OLD
    }, {rawError: true});
  });

  it('shows another live link instead of creating one', async() => {
    const {manager, server, exports} = setup({link: OLD});
    server.revoke = async() => {
      server.link = OLDER;
      return true;
    };

    await expect(manager.revokeChatInviteLink(CHAT_ID, OLD)).resolves.toEqual({kind: 'existing', link: OLDER});
    expect(exports()).toBe(0);
  });

  it.each([
    ['the same text', OLD],
    ['the same hash under another host', inviteLink(1, 'other.example.com')]
  ])('fails when the server answers true but still carries %s', async(_name, stillLive) => {
    const {manager, server, exports, expire} = setup({link: OLD});
    server.revoke = async() => {
      server.link = stillLive;
      return true;
    };

    await expect(manager.revokeChatInviteLink(CHAT_ID, OLD)).rejects.toBeTruthy();
    expect(exports()).toBe(0);
    expect(expire).toHaveBeenCalledWith(CHAT_ID);
  });

  it('creates nothing when the revocation fails', async() => {
    const {manager, server, exports, expire} = setup({link: OLD});
    server.revoke = () => Promise.reject({type: 'INTERNAL'});

    await expect(manager.revokeChatInviteLink(CHAT_ID, OLD)).rejects.toBeTruthy();
    expect(server.calls).toEqual(['messages.revokeExportedChatInvite']);
    expect(exports()).toBe(0);
    expect(expire).toHaveBeenCalledWith(CHAT_ID);
  });

  it('creates nothing when the revocation gets no answer', async() => {
    vi.useFakeTimers();
    const {manager, server, exports} = setup({link: OLD});
    server.revoke = () => new Promise<boolean>(() => {});

    const request = expect(manager.revokeChatInviteLink(CHAT_ID, OLD)).rejects.toBeTruthy();
    await vi.advanceTimersByTimeAsync(10_000);
    await request;

    expect(exports()).toBe(0);
  });

  it('creates nothing when the fresh answer fails', async() => {
    const {manager, server, exports, expire} = setup({link: OLD});
    server.read = () => Promise.reject({type: 'INTERNAL'});

    await expect(manager.revokeChatInviteLink(CHAT_ID, OLD)).rejects.toBeTruthy();
    expect(exports()).toBe(0);
    expect(expire).toHaveBeenCalledWith(CHAT_ID);
  });

  it('reports and logs a revocation that counted while no new link could be created', async() => {
    const {manager, server, log} = setup({link: OLD});
    server.create = () => Promise.reject({type: 'FLOOD_WAIT_60'});

    await expect(manager.revokeChatInviteLink(CHAT_ID, OLD)).resolves.toEqual({kind: 'failed'});
    expect(log.error.mock.calls).toEqual([[expect.any(String), 'FLOOD_WAIT_60']]);
  });

  it('logs the name of a failure that has no type', async() => {
    const {manager, server, log} = setup({link: OLD});
    server.create = () => Promise.reject(new TypeError(OLD));

    await expect(manager.revokeChatInviteLink(CHAT_ID, OLD)).resolves.toEqual({kind: 'failed'});
    expect(log.error.mock.calls).toEqual([[expect.any(String), 'TypeError']]);
  });

  it('reports that none was made of a public chat', async() => {
    const {manager, exports} = setup({link: OLD, usernames: ['public']});

    await expect(manager.revokeChatInviteLink(CHAT_ID, OLD)).resolves.toEqual({kind: 'none'});
    expect(exports()).toBe(0);
  });

  it('fails when the live link cannot be told from the revoked one', async() => {
    const {manager, server, exports, expire} = setup({link: OLD});
    server.revoke = async() => {
      server.link = 'https://web.teagram.io/#~!';
      return true;
    };

    await expect(manager.revokeChatInviteLink(CHAT_ID, OLD)).rejects.toBeTruthy();
    expect(exports()).toBe(0);
    expect(expire).toHaveBeenCalledWith(CHAT_ID);
  });

  it('creates one link when another caller asks during a revocation', async() => {
    const {manager, exports} = setup({link: OLD});

    const [revoked, link] = await Promise.all([
      manager.revokeChatInviteLink(CHAT_ID, OLD),
      manager.getChatInviteLink(CHAT_ID)
    ]);

    expect(revoked).toEqual({kind: 'created', link: NEW});
    expect(link).toBe(NEW);
    expect(exports()).toBe(1);
  });
});

// the real full chat fetch, with each of the server's answers held back
function setupHeldReads(options: {holdExport?: boolean} = {}) {
  let answerExport: VoidFunction;
  const answers: ((link?: string) => void)[] = [];
  const failures: VoidFunction[] = [];
  const save = vi.fn((_peerId: PeerId, result: any) => manager.chatsFull[CHAT_ID] = result.full_chat);
  const manager = new AppProfileManager() as any;
  Object.assign(manager, {
    log: {error: vi.fn()},
    apiManager: {
      invokeApi: async(method: string) => {
        if(method !== 'messages.exportChatInvite') return true;
        if(options.holdExport) await new Promise<void>((resolve) => { answerExport = resolve; });
        return {_: 'chatInviteExported', link: NEW, pFlags: {}};
      },
      invokeApiSingleProcess: ({processResult}: any) => new Promise((resolve, reject) => {
        failures.push(() => reject({type: 'INTERNAL'}));
        answers.push((link) => {
          try {
            resolve(processResult({full_chat: {
              _: 'channelFull',
              exported_invite: link ? {_: 'chatInviteExported', link, pFlags: {}} : undefined
            }}));
          } catch(err) {
            reject(err);
          }
        });
      })
    },
    appChatsManager: {
      getChat: () => ({_: 'channel', id: CHAT_ID, pFlags: {creator: true}}),
      getChannelInput: (): any => ({_: 'inputChannel'}),
      isChannel: () => true,
      isCommunity: () => false
    },
    appMessagesManager: {
      getChannelAvailableMinIdRequestGeneration: () => 0,
      applyChannelAvailableMinId: vi.fn()
    },
    appPeersManager: {getInputPeerById: (): any => ({_: 'inputPeerChannel'}), isAnyChat: () => true},
    rootScope: {dispatchEvent: vi.fn()},
    saveFullPeerResult: save,
    modifyCachedFullChat: vi.fn(),
    expireCachedFullChat: vi.fn()
  });

  const published = () => save.mock.calls.map(([, result]) => result.full_chat.exported_invite?.link);
  return {manager: manager as AppProfileManager, save, published, answers, failures, answerExport: () => answerExport()};
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('a read that answers after the deadline', () => {
  it.each([
    ['a load', (manager: AppProfileManager) => manager.getChatInviteLink(CHAT_ID)],
    ['a revocation', (manager: AppProfileManager) => manager.revokeChatInviteLink(CHAT_ID, OLD)]
  ])('publishes nothing to the cache after %s gave up on it', async(_name, ask) => {
    vi.useFakeTimers();
    const {manager, save, answers} = setupHeldReads();

    const request = expect(ask(manager)).rejects.toBeTruthy();
    await vi.advanceTimersByTimeAsync(10_000);
    await request;

    answers[0]();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).not.toHaveBeenCalled();
  });

  it('publishes an answer that is in time', async() => {
    vi.useFakeTimers();
    const {manager, save, answers} = setupHeldReads();

    const request = manager.getChatInviteLink(CHAT_ID);
    await vi.advanceTimersByTimeAsync(9_000);
    answers[0](OLD);

    await expect(request).resolves.toBe(OLD);
    expect(save).toHaveBeenCalledTimes(1);
  });
});

describe('a refresh from before a revocation', () => {
  it.each([
    ['one asked for again', true],
    ['one for an expired cache', undefined]
  ])('does not bring the revoked link back, %s', async(_name, override) => {
    const {manager, published, answers} = setupHeldReads();

    const refresh = manager.getChatFull(CHAT_ID, override);
    const revocation = manager.revokeChatInviteLink(CHAT_ID, OLD);
    await tick();
    answers[1]();
    await revocation;
    answers[0](OLD);
    await refresh;

    expect(published()).toEqual([undefined]);
  });

  it.each([
    ['after the export', false],
    ['before the export', true]
  ])('does not clear a new link it was asked for during the export, answered %s', async(_name, first) => {
    const {manager, published, answers, answerExport} = setupHeldReads({holdExport: true});

    const load = manager.getChatInviteLink(CHAT_ID);
    await tick();
    answers[0]();
    await tick();
    const refresh = manager.getChatFull(CHAT_ID);
    if(first) answers[1]();
    answerExport();
    await load;
    if(!first) answers[1]();
    await refresh;

    // * an answer in before the export is what the export then adds to
    expect(published()).toEqual(first ? [undefined, undefined] : [undefined]);
  });

  it('is still the answer when the later read failed', async() => {
    const {manager, published, answers, failures} = setupHeldReads();

    const load = manager.getChatInviteLink(CHAT_ID);
    await tick();
    const refresh = expect(manager.getChatFull(CHAT_ID, true)).rejects.toBeTruthy();
    failures[1]();
    await refresh;
    answers[0](OLD);

    // * taken from a cache that has no link, a second one would be made
    await expect(load).resolves.toBe(OLD);
    expect(published()).toEqual([OLD]);
  });

  it('is published when the newer read is of another chat', async() => {
    const {manager, published, answers} = setupHeldReads();

    manager.getChatFull(CHAT_ID, true);
    manager.getChatFull(8 as ChatId, true);
    answers[1](OLDER);
    answers[0](OLD);

    expect(published()).toEqual([OLDER, OLD]);
  });
});

describe('an answer that is not published, with nothing cached', () => {
  it('is asked for again when a later one has been published', async() => {
    const {manager, published, answers} = setupHeldReads();

    const first = manager.getChatFull(CHAT_ID, true);
    const second = manager.getChatFull(CHAT_ID, true);
    answers[1]();
    await second;
    // * as an update of the chat drops it
    delete (manager as any).chatsFull[CHAT_ID];
    answers[0](OLD);
    await tick();
    answers[2](NEW);

    await expect(first).resolves.toMatchObject({exported_invite: {link: NEW}});
    expect(published()).toEqual([undefined, NEW]);
  });

  it('brings the new link to a refresh that an export overtook', async() => {
    const {manager, published, answers, answerExport} = setupHeldReads({holdExport: true});

    const load = manager.getChatInviteLink(CHAT_ID);
    await tick();
    answers[0]();
    await tick();
    // * as a participant update drops the chat and reads it anew
    const refresh = manager.refreshFullPeer(CHAT_ID.toPeerId(true));
    answerExport();
    await load;
    answers[1]();
    await tick();
    answers[2](NEW);
    await refresh;

    expect(published()).toEqual([undefined, NEW]);
  });
});

describe('an answer already written to the debug console', () => {
  it('does not get the link that is exported after it', async() => {
    const written = vi.spyOn(console, 'log').mockImplementation(() => {});
    const {manager} = setupHeldReads();
    const log = logger('NET', LogTypes.Log, true);
    const {apiManager} = manager as any;
    // * as the networker does it: the answer is written as it came, then handed on
    apiManager.invokeApiSingleProcess = async({processResult}: any) => {
      const result = {full_chat: {_: 'channelFull'}};
      log('rpc result', result);
      return processResult(result);
    };
    // * the real one, which puts the link into the cache
    delete (manager as any).modifyCachedFullChat;

    await expect(manager.getChatInviteLink(CHAT_ID)).resolves.toBe(NEW);

    expect(manager.getCachedFullChat(CHAT_ID)).toMatchObject({exported_invite: {link: NEW}});
    const captured = JSON.stringify(written.mock.calls);
    written.mockRestore();
    expect(captured).toContain('channelFull');
    expect(captured).not.toContain('#~');
  });
});

describe('a revocation while an export is on its way', () => {
  it('refuses a link it cannot read before the server is asked', async() => {
    vi.useFakeTimers();
    const {manager, server} = setup();
    server.create = () => new Promise<void>(() => {});

    const load = expect(manager.getChatInviteLink(CHAT_ID)).rejects.toBeTruthy();
    await vi.advanceTimersByTimeAsync(10_000);
    await load;

    await expect(manager.revokeChatInviteLink(CHAT_ID, 'https://web.teagram.io/#~!')).rejects.toBeTruthy();
    expect(server.calls).not.toContain('messages.revokeExportedChatInvite');
  });
});

describe('a verification answer that cannot be read', () => {
  it('is not published', async() => {
    const {manager, save, answers} = setupHeldReads();

    const revocation = expect(manager.revokeChatInviteLink(CHAT_ID, OLD)).rejects.toBeTruthy();
    await tick();
    answers[0]('https://web.teagram.io/#~!');
    await revocation;

    expect(save).not.toHaveBeenCalled();
  });
});

describe('an export the server does not answer', () => {
  function setupHeldExport() {
    const context = setup();
    let answer: (link: string) => void;
    context.server.create = () => new Promise<void>((resolve) => {
      answer = (link) => {
        context.server.nextLink = link;
        resolve();
      };
    });
    return {...context, answer: (link = NEW) => answer(link)};
  }

  it('is waited for only so long, and is never sent again while it is on its way', async() => {
    vi.useFakeTimers();
    const {manager, server, fullChat, exports, answer} = setupHeldExport();

    for(let attempt = 0; attempt < 2; ++attempt) {
      const request = expect(manager.getChatInviteLink(CHAT_ID)).rejects.toBeTruthy();
      await vi.advanceTimersByTimeAsync(10_000);
      await request;
    }

    expect(exports()).toBe(1);
    expect(server.calls.filter((call) => call === 'fresh read')).toHaveLength(2);

    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(fullChat.exported_invite.link).toBe(NEW);
    await expect(manager.getChatInviteLink(CHAT_ID)).resolves.toBe(NEW);
    expect(exports()).toBe(1);
  });

  it('publishes the link it brings after a revocation of another', async() => {
    vi.useFakeTimers();
    const {manager, server, fullChat, exports, answer} = setupHeldExport();

    const load = expect(manager.getChatInviteLink(CHAT_ID)).rejects.toBeTruthy();
    await vi.advanceTimersByTimeAsync(10_000);
    await load;

    server.link = OLD;
    const revocation = manager.revokeChatInviteLink(CHAT_ID, OLD);
    await vi.advanceTimersByTimeAsync(0);
    answer(NEW);

    await expect(revocation).resolves.toEqual({kind: 'created', link: NEW});
    expect(fullChat.exported_invite.link).toBe(NEW);
    expect(exports()).toBe(1);
  });

  it('does not publish its link once a revocation has come after it', async() => {
    vi.useFakeTimers();
    const {manager, server, fullChat, exports, answer} = setupHeldExport();

    const load = expect(manager.getChatInviteLink(CHAT_ID)).rejects.toBeTruthy();
    await vi.advanceTimersByTimeAsync(10_000);
    await load;

    // * the server has made the link, only its answer is missing, and an admin revokes it
    server.link = OLD;
    const revocation = manager.revokeChatInviteLink(CHAT_ID, OLD);
    await vi.advanceTimersByTimeAsync(0);
    answer(OLD);

    await expect(revocation).resolves.toEqual({kind: 'failed'});
    expect(fullChat.exported_invite).toBeUndefined();
    expect(exports()).toBe(1);
  });
});
