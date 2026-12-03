import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  managers: {
    appChatsManager: {getChat: vi.fn(), resolveChannel: vi.fn()},
    appUsersManager: {isBotforum: vi.fn(), getUser: vi.fn()}
  },
  op: vi.fn(),
  toastNew: vi.fn()
}));

vi.mock('@lib/appImManager', () => ({default: {op: mocks.op}}));
vi.mock('@lib/rootScope', () => ({default: {managers: mocks.managers}}));
vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));

import {INTERNAL_LINK_TYPE} from '@/lib/internalLink';
import {openPrivatePostLink} from '@/lib/openPrivatePostLink';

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
    await expect(openPrivatePostLink({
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
});
