import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import '@helpers/peerIdPolyfill';
import ChatContextMenu from '@components/chat/contextMenu';
import SendMenu from '@components/chat/sendContextMenu';
import {ChatType} from '@components/chat/chatType';
import {AppPeersManager} from '@appManagers/appPeersManager';
import rootScope from '@lib/rootScope';
import {getMiddleware} from '@helpers/middleware';

// * what a message's menu and the send button's menu offer of the things the server cannot do, and keep

const mocks = vi.hoisted(() => ({
  popup: undefined as any,
  effectStrips: vi.fn(),
  menu: undefined as HTMLElement,
  toastNew: vi.fn()
}));

vi.mock('@environment/standalone', () => ({default: false}));
vi.mock('@stores/appState', async(importOriginal) => ({
  ...await importOriginal<typeof import('@stores/appState')>(),
  useIsFrozen: () => false
}));
vi.mock('@lib/appImManager', () => ({AppImManager: class {}, APP_TABS: {}, default: {}}));
vi.mock('@lib/apiManagerProxy', () => ({default: {}}));
vi.mock('@components/toast', () => ({toast: vi.fn(), toastNew: mocks.toastNew, hideToast: vi.fn()}));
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
vi.mock('@helpers/contextMenuController', () => ({default: {isOpened: () => false, openBtnMenu: (): void => undefined, close: (): void => undefined, addEventListener: (): void => undefined}}));

beforeEach(() => {
  mocks.popup = undefined;
  mocks.menu = undefined;
  mocks.effectStrips.mockClear();
  mocks.toastNew.mockClear();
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

  expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Teagram.Server.FeatureUnavailable'});
  expect(init).not.toHaveBeenCalled();
});

describe('the send button\'s menu', () => {
  const open = async(effects: unknown[]) => {
    rootScope.managers = {appReactionsManager: {getAvailableEffects: async() => effects}} as any;
    const trigger = document.createElement('button');
    document.body.append(trigger);
    new SendMenu({
      onSilentClick: (): void => undefined,
      middleware: getMiddleware().get(),
      openSide: 'top-left',
      onContextElement: trigger,
      withEffects: () => true,
      onEffect: (): void => undefined,
      effect: (): undefined => undefined
    } as any).setPeerParams({peerId: (2 as UserId).toPeerId(false)});
    trigger.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true}));
    await vi.waitFor(() => expect(mocks.menu?.isConnected).toBe(true));
    // * the strip, when there is one, wraps the items
    const silent = [...mocks.menu.querySelectorAll('div')].find((item) => item.textContent === 'Chat.Send.WithoutSound' && !item.children.length);
    expect(silent.classList.contains('hide')).toBe(false);
  };

  it('has no effects strip when the server has no effects', async() => {
    await open([]);
    expect(mocks.effectStrips).not.toHaveBeenCalled();
  });

  it('has the strip when it has some', async() => {
    await open([{_: 'availableEffect', id: '1'}]);
    expect(mocks.effectStrips).toHaveBeenCalledTimes(1);
  });
});
