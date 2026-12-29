import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  managers: {
    appChatsManager: {getChat: vi.fn(), resolveChannel: vi.fn()},
    appMessagesManager: {fillConversations: vi.fn()},
    appUsersManager: {isBotforum: vi.fn(), getUser: vi.fn()}
  },
  op: vi.fn(),
  toastNew: vi.fn()
}));

vi.mock('@lib/appImManager', () => ({default: {op: mocks.op}}));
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
import {encodeFragmentLink} from '@/tests/helpers/fragmentLink';

describe('open private post links', () => {
  let numberIdMethods: PropertyDescriptorMap;

  beforeEach(() => {
    numberIdMethods = {
      toChatId: Object.getOwnPropertyDescriptor(Number.prototype, 'toChatId'),
      toUserId: Object.getOwnPropertyDescriptor(Number.prototype, 'toUserId')
    };
    Object.defineProperties(Number.prototype, {
      toChatId: {configurable: true, value: () => 42},
      toUserId: {configurable: true, value: () => 42}
    });
    mocks.managers.appChatsManager.getChat.mockReset();
    mocks.managers.appChatsManager.resolveChannel.mockReset();
    mocks.managers.appMessagesManager.fillConversations.mockReset();
    mocks.managers.appUsersManager.isBotforum.mockReset();
    mocks.managers.appUsersManager.getUser.mockReset();
    mocks.op.mockReset();
    mocks.toastNew.mockReset();
  });

  afterEach(() => {
    for(const [name, descriptor] of Object.entries(numberIdMethods)) {
      if(descriptor) Object.defineProperty(Number.prototype, name, descriptor);
      else delete (Number.prototype as any)[name];
    }
  });

  it('rejects an unsafe post ID before resolving or navigating to the channel', async() => {
    await expect(openPrivatePostLinkOrThrow({
      _: INTERNAL_LINK_TYPE.PRIVATE_POST,
      channel: '42',
      post: '9007199254740993'
    } as any)).rejects.toThrow(/cannot be represented/);

    expect(mocks.managers.appChatsManager.getChat).not.toHaveBeenCalled();
    expect(mocks.managers.appChatsManager.resolveChannel).not.toHaveBeenCalled();
    expect(mocks.op).not.toHaveBeenCalled();
  });

  it('uses the channel loaded by resolveChannel when the channel was not cached', async() => {
    const resolvedChat = {_: 'channel', id: 42};
    mocks.managers.appChatsManager.getChat
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(resolvedChat);
    mocks.managers.appChatsManager.resolveChannel.mockResolvedValue(undefined);
    mocks.managers.appUsersManager.isBotforum.mockResolvedValue(false);
    mocks.managers.appUsersManager.getUser.mockResolvedValue(undefined);

    await openPrivatePostLink({
      _: INTERNAL_LINK_TYPE.PRIVATE_POST,
      channel: '42',
      post: '123'
    } as any);

    expect(mocks.managers.appChatsManager.resolveChannel).toHaveBeenCalledWith(42);
    expect(mocks.op).toHaveBeenCalledWith(expect.objectContaining({peer: resolvedChat}));
  });

  it('opens a botforum, which has no chat, without resolving a channel', async() => {
    const user = {_: 'user', id: 42};
    mocks.managers.appUsersManager.isBotforum.mockResolvedValue(true);
    mocks.managers.appUsersManager.getUser.mockResolvedValue(user);

    await openPrivatePostLink({
      _: INTERNAL_LINK_TYPE.PRIVATE_POST,
      channel: '42',
      post: '123'
    } as any);

    expect(mocks.managers.appChatsManager.resolveChannel).not.toHaveBeenCalled();
    expect(mocks.op).toHaveBeenCalledWith(expect.objectContaining({peer: user}));
    expect(mocks.toastNew).not.toHaveBeenCalled();
  });

  // the server marks a channel as left only in the public view, which anyone may read
  it('opens a public channel that the user has not joined', async() => {
    const chat = {_: 'channel', id: 42, username: 'public', pFlags: {left: true}};
    mocks.managers.appChatsManager.getChat.mockResolvedValue(chat);

    await openPrivatePostLink({
      _: INTERNAL_LINK_TYPE.PRIVATE_POST,
      channel: '42',
      post: '123'
    } as any);

    expect(mocks.op).toHaveBeenCalledWith(expect.objectContaining({peer: chat}));
    expect(mocks.toastNew).not.toHaveBeenCalled();
  });

  const link = {_: INTERNAL_LINK_TYPE.PRIVATE_POST, channel: '42', post: '2'} as any;
  const fragment = encodeFragmentLink({type: 3, channelId: BigInt(42), messageId: BigInt(2)});
  // the two ways in: the address bar, and a click on a link in a chat
  const openFromAddressBar = () => {
    history.replaceState(null, '', fragment);
    return openFragmentHash(fragment, true);
  };
  const click = () => openPrivatePostLink(link);
  const toasts = () => mocks.toastNew.mock.calls.map(([options]) => options.langPackKey);

  // without its access hash the server refuses a member too, and the hash comes with the dialogs
  describe('for a member whose channel is not loaded yet', () => {
    const resolvedChat = {_: 'channel', id: 42};
    let chat: typeof resolvedChat;
    const loadDialogs = async() => { chat = resolvedChat; };

    beforeEach(() => {
      chat = undefined;
      mocks.managers.appChatsManager.getChat.mockImplementation(async() => chat);
      mocks.managers.appChatsManager.resolveChannel.mockRejectedValue({type: 'PEER_ID_INVALID'});
      mocks.managers.appMessagesManager.fillConversations.mockImplementation(loadDialogs);
    });

    it('opens the post once the dialogs are loaded', async() => {
      await openFromAddressBar();

      expect(mocks.op).toHaveBeenCalledWith(expect.objectContaining({peer: resolvedChat}));
      expect(toasts()).toEqual([]);
      expect(location.hash).toBe('');
    });

    it('keeps the link when the dialogs do not load, and opens it on the next try', async() => {
      mocks.managers.appMessagesManager.fillConversations.mockRejectedValueOnce({type: 'NETWORK_BAD_RESPONSE'});

      await openFromAddressBar();

      expect(toasts()).toEqual(['Error.AnError']);
      expect(location.hash).toBe(fragment);

      await openFragmentHash(fragment, true);

      expect(mocks.op).toHaveBeenCalledWith(expect.objectContaining({peer: resolvedChat}));
      expect(location.hash).toBe('');
    });
  });

  const refusals: [string, () => void][] = [
    // the server names a channel only to someone who already holds its access hash, so a channel
    // that does not exist is refused the same way
    ['a non-member, or a channel that does not exist', () => {
      mocks.managers.appChatsManager.resolveChannel.mockRejectedValue({type: 'PEER_ID_INVALID'});
    }],
    ['a channel refused as private', () => {
      mocks.managers.appChatsManager.resolveChannel.mockRejectedValue({type: 'CHANNEL_PRIVATE'});
    }],
    ['a channel refused as invalid', () => {
      mocks.managers.appChatsManager.resolveChannel.mockRejectedValue({type: 'CHANNEL_INVALID'});
    }],
    ['a reply that names no channel', () => {
      mocks.managers.appChatsManager.resolveChannel.mockResolvedValue(undefined);
    }],
    ['a former member whose channel is still cached', () => {
      mocks.managers.appChatsManager.getChat.mockResolvedValue({_: 'channelForbidden', id: 42});
    }]
  ];

  describe.each(refusals)('for %s', (_, arrange) => {
    beforeEach(arrange);

    it('shows only the members-only message and takes the link out of the address bar', async() => {
      await openFromAddressBar();

      expect(toasts()).toEqual(['LinkNotFound']);
      expect(location.hash).toBe('');
      expect(mocks.op).not.toHaveBeenCalled();
    });

    it('shows only the members-only message on a click', async() => {
      await click();

      expect(toasts()).toEqual(['LinkNotFound']);
      expect(mocks.op).not.toHaveBeenCalled();
    });
  });

  describe.each([
    ['the connection is cut', {type: 'NETWORK_BAD_RESPONSE'}],
    ['the request times out', {type: 'TIMEOUT'}],
    ['the server fails', {code: 500, type: 'INTERNAL'}]
  ])('when %s', (_, error) => {
    const resolvedChat = {_: 'channel', id: 42};

    beforeEach(() => {
      let chat: typeof resolvedChat;
      mocks.managers.appChatsManager.getChat.mockImplementation(async() => chat);
      mocks.managers.appChatsManager.resolveChannel
      .mockRejectedValueOnce(error)
      .mockImplementation(async() => { chat = resolvedChat; });
    });

    it('shows the general message and keeps the link, which opens on the next try', async() => {
      await openFromAddressBar();

      expect(toasts()).toEqual(['Error.AnError']);
      expect(location.hash).toBe(fragment);

      await openFragmentHash(fragment, true);

      expect(mocks.op).toHaveBeenCalledWith(expect.objectContaining({peer: resolvedChat}));
      expect(toasts()).toEqual(['Error.AnError']);
      expect(location.hash).toBe('');
    });

    it('shows the general message on a click', async() => {
      await click();

      expect(toasts()).toEqual(['Error.AnError']);
      expect(mocks.op).not.toHaveBeenCalled();
    });
  });
});
