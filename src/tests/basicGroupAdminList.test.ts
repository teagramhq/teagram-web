import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {getMiddleware} from '@helpers/middleware';
import '@helpers/peerIdPolyfill';

const mocks = vi.hoisted(() => {
  class IntersectionObserverMock {
    public disconnect() {}
    public observe() {}
    public unobserve() {}
  }

  Object.defineProperty(globalThis, 'IntersectionObserver', {
    configurable: true,
    value: IntersectionObserverMock
  });

  // * each account's tab has events of its own: a list subscribes to the one it is opened in
  return {
    bus: new EventTarget()
  };
});

vi.mock('@lib/rootScope', () => ({
  default: {
    addEventListener: (name: string, listener: (detail: any) => void) => {
      mocks.bus.addEventListener(name, (e) => listener((e as CustomEvent).detail));
    },
    removeEventListener: vi.fn()
  }
}));
vi.mock('@lib/apiManagerProxy', () => ({
  default: {getPeer: () => ({_: 'chat'}), getChat: () => ({_: 'chat'})}
}));
vi.mock('@components/selectorSearch', () => ({
  default: class {
    public gradient = document.createElement('div');
    public section = {container: document.createElement('div')};
    public input = document.createElement('input');
    public inputSearch = {input: this.input, value: '', remove() {}};
    public destroy() {}
  }
}));
vi.mock('@components/popups/premium', () => ({default: class {}}));
vi.mock('@lib/langPack', () => ({
  default: {getIsRTL: () => false, format: (key: string) => key},
  i18n: (key: string) => document.createTextNode(key),
  _i18n: vi.fn()
}));
vi.mock('@components/emptyPlaceholder', () => ({default: vi.fn()}));
vi.mock('@helpers/dialogsPlaceholder', () => ({
  default: class {
    public attach() {}
    public detach() {}
    public removeWithoutUnmounting() {}
  }
}));
vi.mock('@helpers/dom/createContextMenu', () => ({default: vi.fn()}));
vi.mock('@helpers/dom/createParticipantContextMenu', () => ({default: vi.fn()}));

import {AppChatsManager} from '@appManagers/appChatsManager';
import {AppProfileManager} from '@appManagers/appProfileManager';
import createChatAdministratorsSource from '@components/sidebarRight/tabs/chatAdministratorsSource';
import {registerHotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

const chatId = 10 as ChatId;
const creatorId = 1 as UserId;
const userId = 2 as UserId;

registerHotReloadGuard({
  appDialogsManager: {
    createChatList: () => document.createElement('ul'),
    setListClickListener: vi.fn(),
    addDialogNew: (options: any) => {
      const container = document.createElement('a');
      container.dataset.peerId = '' + options.peerId;
      const subtitle = document.createElement('span');
      container.append(subtitle);
      options.container?.[options.append === false ? 'prepend' : 'append'](container);
      const middlewareHelper = options.wrapOptions.middleware.create();
      const dialogElement = {
        container,
        middlewareHelper,
        dom: {containerEl: container, lastMessageSpan: subtitle},
        destroy: () => middlewareHelper.destroy(),
        remove: () => {
          middlewareHelper.destroy();
          container.remove();
        }
      };
      (container as any).dialogElement = dialogElement;
      return dialogElement;
    }
  }
} as any);

// * answers as teagram-server does: only the creator changes administrators, and every member's
// * connection is told of the change with updateChatParticipantAdmin
function createServer() {
  const admins = new Set<UserId>();
  const sessions: ((update: any) => void)[] = [];
  let version = 1;

  return {
    sessions,
    get version() {
      return version;
    },
    invoke: async(selfId: UserId, method: string, params: any): Promise<any> => {
      if(method === 'messages.editChatAdmin') {
        if(selfId !== creatorId) throw {type: 'CHAT_ADMIN_REQUIRED'};
        params.is_admin ? admins.add(userId) : admins.delete(userId);
        ++version;
        sessions.forEach((push) => push({
          _: 'updateChatParticipantAdmin',
          chat_id: chatId,
          user_id: userId,
          is_admin: params.is_admin,
          version
        }));
        return true;
      }

      if(method === 'messages.getFullChat') {
        return {
          full_chat: {
            _: 'chatFull',
            id: chatId,
            participants: {
              _: 'chatParticipants',
              chat_id: chatId,
              version,
              participants: [
                {_: 'chatParticipantCreator', user_id: creatorId},
                {
                  _: admins.has(userId) ? 'chatParticipantAdmin' : 'chatParticipant',
                  user_id: userId,
                  inviter_id: creatorId,
                  date: 1
                }
              ]
            }
          }
        };
      }

      throw new Error('unexpected method ' + method);
    }
  };
}

describe('administrators list of a basic group, for both accounts', () => {
  let server: ReturnType<typeof createServer>;
  let middlewareHelper: ReturnType<typeof getMiddleware>;

  // * one account's tab: managers and caches of its own, with its Administrators list open
  const openSession = async(selfId: UserId) => {
    const bus = new EventTarget();
    const rootScope = {
      dispatchEvent: (name: string, detail: any) => bus.dispatchEvent(new CustomEvent(name, {detail}))
    };
    const chat = {
      _: 'chat',
      id: chatId,
      title: 'QA',
      version: server.version,
      pFlags: selfId === creatorId ? {creator: true} : {}
    };
    const apiManager = {
      invokeApi: (method: string, params: any) => server.invoke(selfId, method, params),
      invokeApiSingleProcess: async(options: any) => options.processResult(
        await server.invoke(selfId, options.method, options.params)
      )
    };

    const profile = new AppProfileManager() as any;
    const chats = new AppChatsManager();
    Object.assign(profile, {
      chatsFull: {},
      fullExpiration: {},
      rootScope,
      apiManager,
      appChatsManager: chats,
      appUsersManager: {getSelf: () => ({id: selfId})},
      saveFullPeerResult: (peerId: PeerId, result: any) => {
        profile.fullExpiration[peerId] = Date.now() + 60e3;
        return profile.chatsFull[chatId] = result.full_chat;
      }
    });
    Object.assign(chats as any, {
      chats: {[chatId]: chat},
      apiManager,
      apiUpdatesManager: {processLocalUpdate: profile.onUpdateChatParticipantAdmin},
      appUsersManager: {getUserInput: (id: UserId) => ({_: 'inputUser', user_id: id})}
    });
    server.sessions.push(profile.onUpdateChatParticipantAdmin);

    mocks.bus = bus;
    const middleware = middlewareHelper.get();
    const managers = {
      apiManager: {getAppConfig: async() => ({telegram_antispam_group_size_min: 100})},
      appChatsManager: {getChat: async() => chat, isBroadcast: async() => false},
      // * the tab reaches its managers through the worker, so every answer is a promise
      appProfileManager: {
        getChatFull: async(id: ChatId) => profile.getChatFull(id),
        getParticipants: async(options: any) => profile.getParticipants(options)
      },
      appUsersManager: {getUser: async(id: UserId) => ({_: 'user', id, pFlags: {}})},
      appPeersManager: {getPeer: async(): Promise<undefined> => undefined}
    };
    const source = await createChatAdministratorsSource({
      tab: {managers, slider: {}} as any,
      chatId,
      middleware
    });
    const appendTo = document.createElement('div');
    document.body.append(appendTo);
    const {selector, loadPromise} = source.createSelector({
      appendTo,
      managers,
      middleware,
      getSubtitleForElement: async() => document.createTextNode('')
    } as any);
    await loadPromise;

    const listed = () => [...appendTo.querySelectorAll<HTMLElement>('[data-peer-id]')]
    .map((row) => +row.dataset.peerId)
    .sort();

    return {chats, listed, selector};
  };

  const onlyCreator = [creatorId.toPeerId(false)];
  const both = [creatorId.toPeerId(false), userId.toPeerId(false)];

  beforeEach(() => {
    server = createServer();
    middlewareHelper = getMiddleware();
  });

  afterEach(() => {
    middlewareHelper.destroy();
    document.body.replaceChildren();
  });

  it('shows test2 after promotion and drops test2 after dismissal, also after a reload', async() => {
    const creator = await openSession(creatorId);
    const test2 = await openSession(userId);
    await vi.waitFor(() => expect(creator.listed()).toEqual(onlyCreator));
    await vi.waitFor(() => expect(test2.listed()).toEqual(onlyCreator));

    await creator.chats.editAdmin(chatId, userId.toPeerId(false), {_: 'chatAdminRights', pFlags: {other: true}});
    await vi.waitFor(() => expect(creator.listed()).toEqual(both));
    await vi.waitFor(() => expect(test2.listed()).toEqual(both));

    for(const selfId of [creatorId, userId]) {
      const reloaded = await openSession(selfId);
      await vi.waitFor(() => expect(reloaded.listed()).toEqual(both));
    }

    await creator.chats.editAdmin(chatId, userId.toPeerId(false), {_: 'chatAdminRights', pFlags: {}});
    await vi.waitFor(() => expect(creator.listed()).toEqual(onlyCreator));
    await vi.waitFor(() => expect(test2.listed()).toEqual(onlyCreator));

    for(const selfId of [creatorId, userId]) {
      const reloaded = await openSession(selfId);
      await vi.waitFor(() => expect(reloaded.listed()).toEqual(onlyCreator));
    }
  });
});
