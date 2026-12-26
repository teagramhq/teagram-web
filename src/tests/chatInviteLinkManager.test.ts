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

  const manager = new AppProfileManager() as any;
  Object.assign(manager, {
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

    await expect(manager.revokeChatInviteLink(CHAT_ID, OLD)).resolves.toEqual({link: NEW, created: true});
    expect(server.calls).toEqual(['messages.revokeExportedChatInvite', 'fresh read', 'messages.exportChatInvite']);
    expect(invokeApi).toHaveBeenCalledWith('messages.revokeExportedChatInvite', {
      peer: {_: 'inputPeerChannel', channel_id: CHAT_ID},
      hash: OLD
    });
  });

  it('shows another live link instead of creating one', async() => {
    const {manager, server, exports} = setup({link: OLD});
    server.revoke = async() => {
      server.link = OLDER;
      return true;
    };

    await expect(manager.revokeChatInviteLink(CHAT_ID, OLD)).resolves.toEqual({link: OLDER, created: false});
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

  it('reports a revocation that counted while no new link could be created', async() => {
    const {manager, server} = setup({link: OLD});
    server.create = () => Promise.reject({type: 'FLOOD_WAIT_60'});

    await expect(manager.revokeChatInviteLink(CHAT_ID, OLD)).resolves.toEqual({failed: true});
  });

  it('creates one link when another caller asks during a revocation', async() => {
    const {manager, exports} = setup({link: OLD});

    const [revoked, link] = await Promise.all([
      manager.revokeChatInviteLink(CHAT_ID, OLD),
      manager.getChatInviteLink(CHAT_ID)
    ]);

    expect(revoked.link).toBe(NEW);
    expect(link).toBe(NEW);
    expect(exports()).toBe(1);
  });
});
