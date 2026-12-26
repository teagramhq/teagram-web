import {afterEach, describe, expect, it, vi} from 'vitest';
import '@helpers/peerIdPolyfill';
import {AppProfileManager} from '@appManagers/appProfileManager';
import {createFragmentLink, encodeFragmentLink} from '@lib/fragmentLink';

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

describe('a read that answers after the deadline', () => {
  // the real full chat fetch, with the server's answer held back
  function setupLateRead() {
    let answer: (link?: string) => void;
    const save = vi.fn((_peerId: PeerId, result: any) => result.full_chat);
    const manager = new AppProfileManager() as any;
    Object.assign(manager, {
      apiManager: {
        invokeApi: async() => true,
        invokeApiSingleProcess: ({processResult}: any) => new Promise((resolve) => {
          answer = (link) => resolve(processResult({full_chat: {
            _: 'channelFull',
            exported_invite: link ? {_: 'chatInviteExported', link, pFlags: {}} : undefined
          }}));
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
      appPeersManager: {getInputPeerById: (): any => ({_: 'inputPeerChannel'})},
      saveFullPeerResult: save,
      expireCachedFullChat: vi.fn()
    });

    return {manager: manager as AppProfileManager, save, answer: (link?: string) => answer(link)};
  }

  it.each([
    ['a load', (manager: AppProfileManager) => manager.getChatInviteLink(CHAT_ID)],
    ['a revocation', (manager: AppProfileManager) => manager.revokeChatInviteLink(CHAT_ID, OLD)]
  ])('publishes nothing to the cache after %s gave up on it', async(_name, ask) => {
    vi.useFakeTimers();
    const {manager, save, answer} = setupLateRead();

    const request = expect(ask(manager)).rejects.toBeTruthy();
    await vi.advanceTimersByTimeAsync(10_000);
    await request;

    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).not.toHaveBeenCalled();
  });

  it('publishes an answer that is in time', async() => {
    vi.useFakeTimers();
    const {manager, save, answer} = setupLateRead();

    const request = manager.getChatInviteLink(CHAT_ID);
    await vi.advanceTimersByTimeAsync(9_000);
    answer(OLD);

    await expect(request).resolves.toBe(OLD);
    expect(save).toHaveBeenCalledTimes(1);
  });
});
