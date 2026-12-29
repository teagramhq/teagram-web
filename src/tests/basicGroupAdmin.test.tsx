import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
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
  Object.defineProperty(globalThis, 'CSS', {
    configurable: true,
    value: {supports: () => false}
  });
  Object.defineProperty(HTMLCanvasElement.prototype, 'toDataURL', {
    configurable: true,
    value: () => 'data:image/webp;base64,'
  });

  return {
    collected: undefined as Promise<void> | undefined,
    confirmationPopup: vi.fn(),
    setInnerPeer: vi.fn(),
    toastNew: vi.fn(),
    titleFields: [] as HTMLInputElement[],
    myId: undefined as PeerId,
    tab: undefined as any,
    chat: undefined as any
  };
});

vi.mock('@components/confirmationPopup', () => ({
  default: mocks.confirmationPopup
}));

vi.mock('@components/toast', () => ({
  toast: vi.fn(),
  toastNew: mocks.toastNew,
  hideToast: vi.fn()
}));

vi.mock('@components/inputField', () => ({
  default: class {
    public container = document.createElement('div');
    public input = document.createElement('input');

    constructor() {
      this.container.append(this.input);
      mocks.titleFields.push(this.input);
    }

    public get value() {
      return this.input.value;
    }

    public isValid() {
      return true;
    }

    public setOriginalValue(value: string) {
      this.input.value = value;
    }
  }
}));

// * the editor's preview would bring the whole chat in
vi.mock('@components/memberTag/memberTagEditor', () => ({
  default: (): undefined => undefined
}));

vi.mock('@components/popups/datePicker', () => ({
  default: vi.fn()
}));

vi.mock('@components/solidJsTabs/promiseCollector', () => ({
  usePromiseCollector: () => ({
    collect: (promise: Promise<void>) => {
      mocks.collected = promise;
    }
  })
}));

vi.mock('@components/solidJsTabs/superTabProvider', () => ({
  useSuperTab: () => [mocks.tab]
}));

vi.mock('@components/wrappers/getUserStatusString', () => ({
  default: () => document.createTextNode('online')
}));

vi.mock('@components/wrappers/peerTitle', () => ({
  default: vi.fn(async() => document.createTextNode('test2'))
}));

vi.mock('@components/wrappers/wrapDuration', () => ({
  wrapFormattedDuration: vi.fn()
}));

vi.mock('@lib/apiManagerProxy', () => ({
  default: {
    getChat: () => mocks.chat,
    isForum: () => false
  }
}));

vi.mock('@lib/langPack', () => ({
  default: {
    getIsRTL: () => false,
    format: (key: string) => key
  },
  i18n: (key: string) => document.createTextNode(key),
  i18n_: (options: {element: HTMLElement, key: string}) => {
    options.element.textContent = options.key;
    return options.element;
  }
}));

vi.mock('@lib/rootScope', () => ({
  default: {
    addEventListener: vi.fn(),
    get myId() {
      return mocks.myId;
    },
    removeEventListener: vi.fn()
  }
}));

import UserPermissions from '@components/sidebarRight/tabs/userPermissions';
import {AppChatsManager} from '@appManagers/appChatsManager';
import {registerHotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

registerHotReloadGuard({
  appDialogsManager: {
    createChatList: () => document.createElement('div'),
    addDialogNew: (options: {container: HTMLElement}) => {
      const row = document.createElement('div');
      row.classList.add('chatlist-chat');
      const lastMessageSpan = document.createElement('span');
      row.append(lastMessageSpan);
      options.container.append(row);
      return {dom: {lastMessageSpan}};
    }
  },
  appImManager: {
    setInnerPeer: mocks.setInnerPeer
  }
} as any);

const chatId = 10 as ChatId;
const myUserId = 1 as UserId;
const userId = 2 as UserId;
const waitForStateUpdate = () => new Promise((resolve) => {
  setTimeout(resolve, 250);
});

const member = () => ({
  _: 'chatParticipant',
  user_id: userId,
  inviter_id: myUserId,
  date: 1
});

const admin = () => ({...member(), _: 'chatParticipantAdmin', rank: 'Helper'});

describe('group administrator screen', () => {
  let dispose: VoidFunction;
  let invokeApi: ReturnType<typeof vi.fn>;
  let processLocalUpdate: ReturnType<typeof vi.fn>;

  const open = async(
    chat: any,
    participant: any,
    addingBot?: {existingAdmin: boolean},
    editingAdmin = true
  ) => {
    mocks.chat = chat;
    const manager = new AppChatsManager();
    Object.assign(manager as any, {
      chats: {[chatId]: chat},
      apiManager: {invokeApi},
      apiUpdatesManager: {processLocalUpdate, processUpdateMessage: vi.fn()},
      appUsersManager: {
        getSelf: () => ({id: myUserId}),
        getUserInput: (id: UserId) => ({_: 'inputUser', user_id: id, access_hash: '7'})
      },
      appProfileManager: {modifyCachedFullChat: vi.fn()},
      onChatUpdated: vi.fn()
    });

    const listenerSetter = {
      add: (target: EventTarget) => (
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: AddEventListenerOptions
      ) => {
        target.addEventListener(type, listener, options);
        return () => target.removeEventListener(type, listener, options);
      },
      removeManual: (
        target: EventTarget,
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: AddEventListenerOptions
      ) => target.removeEventListener(type, listener, options),
      addCleanup: () => () => true
    };
    const middleware = Object.assign(() => true, {
      onDestroy: vi.fn(),
      onClean: vi.fn()
    });

    mocks.tab = {
      close: vi.fn(),
      container: document.createElement('div'),
      content: document.createElement('div'),
      header: document.createElement('div'),
      scrollable: document.createElement('div'),
      isConfirmationNeededOnClose: undefined,
      listenerSetter,
      managers: {
        appChatsManager: {
          getChat: async() => chat,
          isChannel: async() => manager.isChannel(chatId),
          editAdmin: manager.editAdmin.bind(manager),
          kickFromChat: manager.kickFromChat.bind(manager)
        },
        appPeersManager: {
          isAnyGroup: async() => !chat.pFlags.broadcast
        },
        appUsersManager: {
          getUser: async() => ({_: 'user', id: userId, pFlags: addingBot ? {bot: true} : {}, first_name: 'test2'})
        }
      },
      middlewareHelper: {get: () => middleware},
      payload: {chatId, userId, participant, editingAdmin, addingBot}
    };

    const {container, header, content, scrollable} = mocks.tab;
    document.body.append(container, header, content, scrollable);

    const root = document.createElement('div');
    dispose = render(() => <UserPermissions />, root);
    await mocks.collected;
    await waitForStateUpdate();
  };

  const basicGroup = () => ({
    _: 'chat',
    id: chatId,
    title: 'QA',
    pFlags: {creator: true},
    default_banned_rights: {_: 'chatBannedRights', pFlags: {}, until_date: 0x7fffffff}
  });

  const press = (element: HTMLElement) => {
    element.dispatchEvent(new MouseEvent('mousedown', {bubbles: true}));
  };
  const saveButton = () => (mocks.tab.header as HTMLElement).querySelector<HTMLElement>('.appear-zoom');
  const screen = () => mocks.tab.scrollable as HTMLElement;
  const calledMethods = () => invokeApi.mock.calls.map(([method]) => method);
  const dismissButton = () => screen().querySelector<HTMLButtonElement>('.danger');
  const refuse = (type: string) => invokeApi.mockRejectedValue({type});
  const expectRefusal = async() => {
    await vi.waitFor(() => expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'}));
    // * an escaped rejection would be reported by now
    await waitForStateUpdate();
    expect(mocks.tab.close).not.toHaveBeenCalled();
    expect(processLocalUpdate).not.toHaveBeenCalled();
  };
  const rightBox = (langKey: string) => [...screen().querySelectorAll('label')]
  .find((label) => label.textContent === langKey)
  .querySelector<HTMLInputElement>('input');

  beforeEach(() => {
    mocks.myId = myUserId.toPeerId(false);
    mocks.confirmationPopup.mockResolvedValue(undefined);
    mocks.titleFields.length = 0;
    invokeApi = vi.fn().mockResolvedValue(true);
    processLocalUpdate = vi.fn();
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    document.body.replaceChildren();
    vi.clearAllMocks();
  });

  it('makes a basic group member an administrator without converting the group', async() => {
    await open(basicGroup(), member());

    expect(screen().querySelector('.chatlist-chat')).not.toBeNull();
    expect(screen().textContent).toContain('Teagram.BasicGroup.MakeAdmin');
    expect(screen().querySelector('input')).toBeNull();
    expect(mocks.titleFields).toHaveLength(0);
    expect(saveButton().classList).toContain('appear-zoom--active');

    press(saveButton());
    await vi.waitFor(() => expect(mocks.tab.close).toHaveBeenCalledOnce());

    expect(calledMethods()).toEqual(['messages.editChatAdmin']);
    expect(invokeApi).toHaveBeenCalledWith('messages.editChatAdmin', {
      chat_id: chatId,
      user_id: expect.objectContaining({user_id: userId}),
      is_admin: true
    });
    expect(processLocalUpdate).toHaveBeenCalledWith(expect.objectContaining({
      _: 'updateChatParticipantAdmin',
      user_id: userId,
      is_admin: true
    }));
  });

  it('dismisses a basic group administrator and leaves the member tag alone', async() => {
    await open(basicGroup(), admin());

    expect(screen().textContent).toContain('Teagram.BasicGroup.IsAdmin');
    expect(screen().querySelector('input')).toBeNull();
    expect(saveButton().classList).not.toContain('appear-zoom--active');

    press(screen().querySelector<HTMLElement>('.danger'));
    await vi.waitFor(() => expect(mocks.tab.close).toHaveBeenCalledOnce());

    expect(calledMethods()).toEqual(['messages.editChatAdmin']);
    expect(invokeApi.mock.calls[0][1]).toMatchObject({is_admin: false});
    expect(processLocalUpdate).toHaveBeenCalledWith(expect.objectContaining({is_admin: false}));
  });

  it('shows an error and stays open when Save is refused', async() => {
    refuse('CHAT_ADMIN_REQUIRED');
    await open(basicGroup(), member());

    press(saveButton());
    await expectRefusal();

    // * and can be tried again
    press(saveButton());
    await vi.waitFor(() => expect(invokeApi).toHaveBeenCalledTimes(2));
  });

  it('shows an error and stays open when Dismiss is refused', async() => {
    refuse('CHAT_ADMIN_REQUIRED');
    await open(basicGroup(), admin());

    press(dismissButton());
    await expectRefusal();

    press(dismissButton());
    await vi.waitFor(() => expect(invokeApi).toHaveBeenCalledTimes(2));
  });

  it('hands a refusal back to the close guard', async() => {
    refuse('CHAT_ADMIN_REQUIRED');
    await open(basicGroup(), member());

    await expect(mocks.tab.isConfirmationNeededOnClose()).rejects.toThrow();

    expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
    expect(mocks.tab.close).not.toHaveBeenCalled();
  });

  it('shows an error and stays open when a supergroup Save is refused', async() => {
    refuse('CHAT_ADMIN_REQUIRED');
    await open({
      _: 'channel',
      id: chatId,
      title: 'Supergroup',
      pFlags: {creator: true, megagroup: true}
    }, {
      _: 'channelParticipant',
      user_id: userId,
      date: 1
    });

    press(saveButton());
    await expectRefusal();

    expect(mocks.toastNew).toHaveBeenCalledOnce();
    expect(calledMethods()).toEqual(['channels.editAdmin']);
  });

  it('shows an error and stays open when a kick is refused', async() => {
    refuse('CHAT_ADMIN_REQUIRED');
    await open(basicGroup(), member(), undefined, false);

    press(dismissButton());
    await expectRefusal();

    expect(mocks.toastNew).toHaveBeenCalledOnce();
    expect(calledMethods()).toEqual(['messages.deleteChatUser']);
  });

  it('shows no error when the kick confirmation is canceled', async() => {
    mocks.confirmationPopup.mockRejectedValue(undefined);
    await open(basicGroup(), member(), undefined, false);

    press(dismissButton());
    await waitForStateUpdate();

    expect(mocks.toastNew).not.toHaveBeenCalled();
    expect(mocks.tab.close).not.toHaveBeenCalled();
    expect(calledMethods()).toEqual([]);
  });

  it('does not invite back a member who left before Save', async() => {
    refuse('USER_NOT_PARTICIPANT');
    await open(basicGroup(), member());

    press(saveButton());
    await expectRefusal();

    expect(calledMethods()).toEqual(['messages.editChatAdmin']);
  });

  it('still adds a missing bot that is explicitly being added as administrator', async() => {
    invokeApi
    .mockRejectedValueOnce({type: 'USER_NOT_PARTICIPANT'})
    .mockResolvedValueOnce({_: 'messages.invitedUsers', updates: {_: 'updates', updates: []}, missing_invitees: []})
    .mockResolvedValue(true);
    await open(basicGroup(), {_: 'channelParticipant', user_id: userId, date: 1}, {existingAdmin: false});

    press(saveButton());
    await vi.waitFor(() => expect(mocks.tab.close).toHaveBeenCalledOnce());

    expect(calledMethods()).toEqual(['messages.editChatAdmin', 'messages.addChatUser', 'messages.editChatAdmin']);
  });

  it('sends single rights for a broadcast channel', async() => {
    invokeApi.mockResolvedValue({_: 'updates', updates: []});
    await open({
      _: 'channel',
      id: chatId,
      title: 'Channel',
      pFlags: {creator: true, broadcast: true}
    }, {
      _: 'channelParticipant',
      user_id: userId,
      date: 1
    });

    expect(rightBox('EditAdminPostMessages').checked).toBe(true);
    rightBox('EditAdminPostMessages').click();
    await waitForStateUpdate();

    press(saveButton());
    await vi.waitFor(() => expect(mocks.tab.close).toHaveBeenCalledOnce());

    expect(calledMethods()).toEqual(['channels.editAdmin']);
    const {pFlags} = invokeApi.mock.calls[0][1].admin_rights;
    expect(pFlags.post_messages).toBeUndefined();
    expect(pFlags).toMatchObject({edit_messages: true, delete_messages: true, change_info: true});
    expect(pFlags.ban_users).toBeUndefined();
  });

  it('still sends single rights and the title for a supergroup', async() => {
    invokeApi.mockResolvedValue({_: 'updates', updates: []});
    await open({
      _: 'channel',
      id: chatId,
      title: 'Supergroup',
      pFlags: {creator: true, megagroup: true}
    }, {
      _: 'channelParticipant',
      user_id: userId,
      date: 1
    });

    const rights = screen().querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(rights.length).toBeGreaterThan(1);
    const [title] = mocks.titleFields;
    title.value = 'Helper';
    title.dispatchEvent(new Event('input', {bubbles: true}));
    // the first box is the right to change the group's info
    rights[0].click();
    await waitForStateUpdate();

    press(saveButton());
    await vi.waitFor(() => expect(mocks.tab.close).toHaveBeenCalledOnce());

    expect(calledMethods()).toEqual(['channels.editAdmin']);
    const params = invokeApi.mock.calls[0][1];
    expect(params.rank).toBe('Helper');
    expect(params.admin_rights.pFlags.change_info).toBeUndefined();
    expect(params.admin_rights.pFlags.delete_messages).toBe(true);
  });
});
