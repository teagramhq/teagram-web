import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import '@helpers/peerIdPolyfill';
import {createComponent, render} from 'solid-js/web';
import {ChecklistBubble} from '@components/chat/bubbles/checklist';
import ChatContextMenu from '@components/chat/contextMenu';
import SendMenu from '@components/chat/sendContextMenu';
import {ChatType} from '@components/chat/chatType';
import {AppPeersManager} from '@appManagers/appPeersManager';
import {AppMessagesManager} from '@appManagers/appMessagesManager';
import rootScope from '@lib/rootScope';
import {getMiddleware} from '@helpers/middleware';
import contextMenuController from '@helpers/contextMenuController';
import {setAppStateSilent} from '@stores/appState';

// * what a message's menu and the send button's menu offer of the things the server cannot do, and keep

const featureUnavailable = vi.hoisted(() => vi.fn());
const mocks = vi.hoisted(() => ({
  popup: undefined as any,
  effectStrips: vi.fn(),
  menu: undefined as HTMLElement,
  onClose: undefined as () => void
}));

vi.mock('@environment/standalone', () => ({default: false}));
vi.mock('@stores/appSettings', async(importOriginal) => ({
  ...await importOriginal<typeof import('@stores/appSettings')>(),
  useAppSettings: () => [{translations: {showInMenu: true, doNotTranslate: [] as string[]}}]
}));
vi.mock('@lib/tinyld/detect', () => ({default: async() => 'fr'}));
vi.mock('@stores/appState', async(importOriginal) => ({
  ...await importOriginal<typeof import('@stores/appState')>(),
  useIsFrozen: () => false
}));
vi.mock('@lib/appImManager', () => ({AppImManager: class {}, APP_TABS: {}, default: {}}));
vi.mock('@lib/apiManagerProxy', () => ({default: {}}));
vi.mock('@components/toast', () => ({toast: vi.fn(), toastNew: vi.fn(), hideToast: vi.fn()}));
vi.mock('@components/featureUnavailableToast', () => ({default: featureUnavailable}));
vi.mock('@components/popups/peer', () => ({default: (_: string, options: any) => {
  mocks.popup = options;
}}));
vi.mock('@components/wrappers/peerTitle', () => ({default: async() => document.createElement('span')}));
vi.mock('@components/buttonMenu', () => {
  const build = ({buttons}: {buttons: any[]}) => {
    const menu = document.createElement('div');
    buttons.forEach((button) => {
      button.element = document.createElement('div');
      button.element.textContent = button.text;
      menu.append(button.element);
    });
    return mocks.menu = menu;
  };

  return {default: async(options: {buttons: any[]}) => build(options), ButtonMenuSync: build};
});
vi.mock('@components/chat/reactionsMenu', () => ({
  REACTION_CONTAINER_SIZE: 36,
  ChatReactionsMenu: class {
    widthContainer = document.createElement('div');
    container = document.createElement('div');
    constructor() {
      mocks.effectStrips();
    }
    async init() {}
    cleanup() {}
  }
}));
vi.mock('@helpers/contextMenuController', () => ({default: {
  isOpened: () => false,
  openBtnMenu: (element: HTMLElement, onClose: () => void) => {
    element.classList.add('active');
    mocks.onClose = onClose;
  },
  close: () => {
    const onClose = mocks.onClose;
    mocks.onClose = undefined;
    document.querySelector('.menu-send.active')?.classList.remove('active');
    onClose?.();
  },
  addEventListener: (): void => undefined
}}));

beforeEach(() => {
  mocks.popup = undefined;
  mocks.menu = undefined;
  mocks.onClose = undefined;
  mocks.effectStrips.mockClear();
  featureUnavailable.mockClear();
});

afterEach(() => {
  document.body.replaceChildren();
});

describe.each([
  ['a group', {_: 'chat'}],
  ['a channel', {_: 'channel'}]
])('pinning in %s', (_, chat) => {
  const peerId = (10 as ChatId).toPeerId(true);
  const updatePinnedMessage = vi.fn(async() => {});

  const entries = async(mayPin: boolean, pinned?: true) => {
    const peersManager = Object.assign(new AppPeersManager(), {appChatsManager: {hasRights: () => mayPin}} as any);
    const managers = {
      appPeersManager: {canPinMessage: async(id: PeerId) => peersManager.canPinMessage(id), isPeerPublic: async() => false},
      appMessagesManager: {updatePinnedMessage},
      appChatsManager: {isBroadcast: async() => chat._ === 'channel'}
    };
    rootScope.managers = managers as any;
    const menu = Object.assign(new ChatContextMenu({type: ChatType.Chat, peerId} as any, managers as any), {
      message: {_: 'message', mid: 7, peerId, pFlags: {pinned}},
      messagePeerId: peerId,
      peerId,
      mid: 7
    }) as any;
    menu.setButtons();
    const shown: Record<string, () => void> = {};
    for(const button of menu.buttons) {
      if(['Message.Context.Pin', 'Message.Context.Unpin'].includes(button.text) && await button.verify()) {
        shown[button.text] = button.onClick;
      }
    }

    return shown;
  };

  const confirm = async() => {
    await vi.waitFor(() => expect(mocks.popup).toBeDefined());
    mocks.popup.buttons[0].callback({}, new Set(['PinNotify']));
  };

  it.each([
    ['pins', 'Message.Context.Pin', undefined, [peerId, 7, undefined, false, false]],
    ['unpins', 'Message.Context.Unpin', true as const, [peerId, 7, true, undefined, undefined]]
  ])('%s a message for those who may', async(_, text, pinned, request) => {
    updatePinnedMessage.mockClear();
    const shown = await entries(true, pinned);
    expect(Object.keys(shown)).toEqual([text]);

    shown[text]();
    await confirm();

    await vi.waitFor(() => expect(updatePinnedMessage).toHaveBeenCalledWith(...request));
  });

  it.each([undefined, true as const])('offers neither to those who may not (pinned: %s)', async(pinned) => {
    expect(await entries(false, pinned)).toEqual({});
  });
});

it.each([
  ['off', undefined, false],
  ['on', 'enabled' as const, true]
])('Translate Message is offered only while translation is on: %s', async(_, translations, offered) => {
  setAppStateSilent('appConfig', {translations_manual_enabled: translations} as any);
  rootScope.myId = (1 as UserId).toPeerId(false);
  const menu = new ChatContextMenu({type: ChatType.Chat, appConfig: {}} as any, {} as any) as any;
  Object.assign(menu, {message: {_: 'message', mid: 7, message: 'Bonjour tout le monde', pFlags: {}}});
  menu.setButtons();
  menu.messageLanguage = await menu.getMessageLanguage();

  const translate = menu.buttons.find((button: any) => button.text === 'TranslateMessage');
  expect(!!await translate.verify()).toBe(offered);
});

it('a checklist that already exists still shows its tasks, and its menu offers no new ones', () => {
  rootScope.myId = (1 as UserId).toPeerId(false);
  const text = (text: string) => ({_: 'textWithEntities' as const, text, entities: [] as any[]});
  const message = {
    _: 'message', mid: 7, peerId: rootScope.myId, pFlags: {out: true},
    media: {_: 'messageMediaToDo', todo: {
      _: 'todoList', pFlags: {others_can_append: true}, title: text('Trip'),
      list: [{_: 'todoItem', id: 1, title: text('Tickets')}, {_: 'todoItem', id: 2, title: text('Passport')}]
    }}
  } as any;

  const root = document.createElement('div');
  document.body.append(root);
  const dispose = render(() => createComponent(ChecklistBubble, {out: false, message, chat: {} as any, richTextOptions: {}}), root);

  const tasks = [...root.querySelectorAll('[data-checklist-item-id]')].map((task) => task.textContent);
  expect(tasks).toEqual(['Tickets', 'Passport']);
  expect(root.textContent).toContain('Trip');
  dispose();

  const menu = new ChatContextMenu({type: ChatType.Chat, appConfig: {}} as any, {} as any) as any;
  Object.assign(menu, {message});
  menu.setButtons();
  expect(menu.buttons.map((button: any) => button.text)).not.toContain('ChecklistAddTasks');
});

it('an old checklist in Saved Messages is not edited from the message menu or a task menu, which keeps Copy', async() => {
  const self = rootScope.myId = (1 as UserId).toPeerId(false);
  const text = (text: string) => ({_: 'textWithEntities' as const, text, entities: [] as any[]});
  const item = {_: 'todoItem', id: 1, title: text('Tickets')};
  const message = {
    _: 'message', mid: 7, peerId: self, fromId: self, peer_id: {_: 'peerUser', user_id: 1}, date: 1, pFlags: {out: true},
    media: {_: 'messageMediaToDo', todo: {_: 'todoList', pFlags: {others_can_append: true}, title: text('Trip'), list: [item]}}
  } as any;
  const messagesManager = Object.assign(Object.create(AppMessagesManager.prototype), {
    appUsersManager: {getSelf: () => ({id: 1})},
    appPeersManager: new AppPeersManager(),
    canMessageBeEdited: () => true
  });
  const managers = {appMessagesManager: messagesManager, rootScope: {myId: self}};
  rootScope.managers = managers as any;
  const menu = new ChatContextMenu({type: ChatType.Chat, appConfig: {}, input: {messageInput: {}}} as any, managers as any) as any;
  Object.assign(menu, {message, checklistItem: {item, completion: undefined}});
  menu.setButtons();

  for(const name of ['Edit', 'MediaViewer.Context.Edit']) {
    for(const button of menu.buttons.filter((button: any) => button.text === name)) {
      expect(!!await button.verify()).toBe(false);
    }
  }
  expect(await messagesManager.canEditMessage(message, 'text')).toBe(false);

  const submenu: HTMLElement = await menu.createChecklistItemSubmenu({middleware: () => true});
  expect([...submenu.children].map((button) => button.textContent)).toEqual(['Copy']);
});

it('the menu of a message whose read time is hidden from me offers no way to see it', async() => {
  rootScope.myId = (1 as UserId).toPeerId(false);
  const peerId = (2 as UserId).toPeerId(false);
  const getOutboxReadDate = vi.fn(async() => Promise.reject({type: 'YOUR_PRIVACY_RESTRICTED'}));
  const managers = {appMessagesManager: {getOutboxReadDate, getGroupsFirstMessage: async(message: any) => message}};
  const menu = new ChatContextMenu({type: ChatType.Chat, peerId, selection: {isSelecting: false}} as any, managers as any) as any;
  let views: any;
  Object.assign(menu, {
    message: {_: 'message', mid: 7, peerId, pFlags: {out: true}},
    peerId,
    filterButtons: async(buttons: any[]) => {
      views = buttons.find((button) => button.localName === 'views');
      views.textElement = document.createElement('span');
      return [views];
    }
  });
  await menu.init();
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(getOutboxReadDate).toHaveBeenCalled();
  expect(mocks.menu.contains(views.element)).toBe(false);
  expect(mocks.menu.textContent).not.toContain('PmReadShowWhen');
  expect(views.textElement.querySelector('.show-when')).toBeNull();
});

it('the menu of a tag on an old saved message says the server does not have the feature, and does not open', () => {
  rootScope.myId = (1 as UserId).toPeerId(false);
  const menu = new ChatContextMenu({type: ChatType.Chat, selection: {isSelecting: false, canSelectBubble: () => true}} as any, {} as any);
  const init = vi.spyOn(menu as any, 'init').mockResolvedValue(undefined);
  const bubble = document.createElement('div');
  bubble.classList.add('bubble');
  bubble.dataset.mid = '7';
  bubble.dataset.peerId = '1';
  // * the app's own element cannot be made by the document: it dresses itself as it is made
  const tag: HTMLElement = new (customElements.get('reaction-element') as any)();
  tag.classList.add('reaction-tag');
  bubble.append(tag);
  document.body.append(bubble);

  menu.onContextMenu({target: tag, clientX: 0, clientY: 0, preventDefault: vi.fn()} as any);

  expect(featureUnavailable).toHaveBeenCalled();
  expect(init).not.toHaveBeenCalled();
});

describe('the send button\'s menu', () => {
  const user = (id: number) => (id as UserId).toPeerId(false);

  // * the effects are asked of the server, which answers whenever it does
  const open = async() => {
    let answer: (effects: unknown[]) => void, refuse: (error: unknown) => void;
    const pending = new Promise<unknown[]>((resolve, reject) => {
      answer = resolve;
      refuse = reject;
    });
    const getAvailableEffects = vi.fn(() => pending);
    rootScope.managers = {appReactionsManager: {getAvailableEffects}} as any;
    const trigger = document.createElement('button');
    document.body.append(trigger);
    const sendMenu = new SendMenu({
      onSilentClick: (): void => undefined,
      middleware: getMiddleware().get(),
      openSide: 'top-left',
      onContextElement: trigger,
      withEffects: () => true,
      onEffect: (): void => undefined,
      effect: (): undefined => undefined
    } as any);
    sendMenu.setPeerParams({peerId: user(2)});
    trigger.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true}));
    await vi.waitFor(() => expect(getAvailableEffects).toHaveBeenCalled());

    const menu = mocks.menu;
    const silent = [...menu.querySelectorAll('div')].find((item) => item.textContent === 'Chat.Send.WithoutSound');
    return {
      sendMenu,
      menu,
      silent,
      answer: async(effects: unknown[]) => {
        answer(effects);
        await new Promise((resolve) => setTimeout(resolve));
      },
      refuse: async(error: unknown) => {
        refuse(error);
        await new Promise((resolve) => setTimeout(resolve));
      }
    };
  };

  const effects = [{_: 'availableEffect', id: '1'}];

  it('offers to send without sound before the effects are known', async() => {
    const {menu, silent} = await open();

    expect(menu.classList.contains('active')).toBe(true);
    expect(silent.classList.contains('hide')).toBe(false);
  });

  it('has no effects strip when the server has no effects', async() => {
    const {answer} = await open();
    await answer([]);

    expect(mocks.effectStrips).not.toHaveBeenCalled();
  });

  it('logs why there is no strip when the effects request fails, and keeps the menu', async() => {
    const logged = vi.spyOn(console, 'error').mockImplementation((): void => undefined);
    const {menu, silent, refuse} = await open();
    const error = {type: 'INTERNAL'};
    await refuse(error);

    expect(logged.mock.calls.flat()).toContainEqual(error);
    expect(mocks.effectStrips).not.toHaveBeenCalled();
    expect(menu.classList.contains('active')).toBe(true);
    expect(silent.classList.contains('hide')).toBe(false);
    logged.mockRestore();
  });

  it('adds the strip to the open menu, which keeps the focus', async() => {
    const {menu, silent, answer} = await open();
    silent.tabIndex = 0;
    silent.focus();
    await answer(effects);

    expect(mocks.effectStrips).toHaveBeenCalledTimes(1);
    expect(menu.classList.contains('has-items-wrapper')).toBe(true);
    expect(menu.classList.contains('active')).toBe(true);
    expect(document.activeElement).toBe(silent);
  });

  it('closes with its chat and drops effects that answer after it', async() => {
    const {sendMenu, menu, answer} = await open();
    sendMenu.setPeerParams({peerId: user(3)});
    await answer(effects);

    expect(menu.classList.contains('active')).toBe(false);
    expect(mocks.effectStrips).not.toHaveBeenCalled();
    expect(document.querySelector('.menu-send.active')).toBeNull();
  });

  it('stays open when the same chat is set again', async() => {
    const {sendMenu, menu, answer} = await open();
    sendMenu.setPeerParams({peerId: user(2)});
    await answer(effects);

    expect(menu.classList.contains('active')).toBe(true);
    expect(mocks.effectStrips).toHaveBeenCalledTimes(1);
  });

  it('drops effects that answer after it was closed', async() => {
    const {menu, answer} = await open();
    contextMenuController.close();
    await answer(effects);

    expect(menu.classList.contains('active')).toBe(false);
    expect(mocks.effectStrips).not.toHaveBeenCalled();
    expect(document.querySelector('.menu-send.active')).toBeNull();
  });
});
