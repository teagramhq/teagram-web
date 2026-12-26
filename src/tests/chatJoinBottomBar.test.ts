import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import ChatBubbles from '@components/chat/bubbles';
import {ChatType} from '@components/chat/chatType';
import ChatInput from '@components/chat/input';
import ChatTopbar from '@components/chat/topbar';
import {toastNew} from '@components/toast';
import apiManagerProxy from '@lib/apiManagerProxy';
import type {Chat} from '@layer';

vi.mock('@lib/appImManager', () => ({AppImManager: class {}, APP_TABS: {}, default: {}}));
vi.mock('@components/toast', () => ({toast: vi.fn(), toastNew: vi.fn()}));
vi.mock('@components/wrappers/peerTitle', () => ({default: vi.fn(async() => document.createElement('span'))}));

const chatId = 777 as ChatId;
const peerId = chatId.toPeerId(true);

test.each([
  ['a channel', {broadcast: true}],
  ['a gigagroup', {gigagroup: true, megagroup: true}]
] as const)('turns Subscribe or Join of %s into Mute once a retried join succeeds', async(_scenario, flags) => {
  const peer = {_: 'channel', pFlags: {...flags, left: true}} as Chat.channel;
  apiManagerProxy.getChat = () => peer;
  vi.mocked(toastNew).mockClear();
  const listeners: {[event: string]: (payload: any) => unknown} = {};
  const button = () => {
    const element = document.createElement('button');
    element.classList.add('hide');
    return element;
  };
  const chat = {
    peer,
    peerId,
    type: ChatType.Chat,
    isBroadcast: !!peer.pFlags.broadcast,
    isChannel: true,
    isForum: false,
    canSend: async() => false,
    isStartButtonNeeded: async() => false,
    getAutoDeletePeriod: async() => 0,
    canManageAutoDelete: async() => false,
    bubbles: {getMiddleware: () => () => true},
    appImManager: {}
  } as any;
  const joinChannel = vi.fn()
  .mockRejectedValueOnce({type: 'USERS_TOO_MUCH'})
  .mockImplementation(async() => {
    delete peer.pFlags.left;
    // * in the order a join saves the chat
    await listeners.chat_update(chatId);
    listeners.chat_participation?.({chatId, left: false});
  });
  const managers = {
    appChatsManager: {isChannel: async() => true, joinChannel},
    appPeersManager: {isBroadcastGroup: async() => !!peer.pFlags.gigagroup},
    appNotificationsManager: {isPeerLocalMuted: async() => false}
  } as any;
  managers.acknowledged = {};

  const input = Object.assign(Object.create(ChatInput.prototype), {
    chat,
    managers,
    chatInput: document.createElement('div'),
    controlContainer: document.createElement('div'),
    controlPlate: document.createElement('div'),
    joinBtn: button(),
    channelMuteBtn: button(),
    directControlBtn: button(),
    giftControlBtn: button(),
    unblockBtn: button(),
    btnSuggestPost: button(),
    btnAutoDeletePeriod: button(),
    botStartBtn: button(),
    inputState: {set: vi.fn()},
    createSendAs: (): undefined => undefined,
    filterAttachMenuButtons: (): undefined => undefined,
    canShowSuggestPostButton: () => false,
    refreshStreamStoppable: vi.fn(),
    setStarsAmount: vi.fn(),
    _center: vi.fn()
  }) as any;
  chat.input = input;
  input.canSendPlain = () => false;

  const bubbles = Object.assign(Object.create(ChatBubbles.prototype), {
    chat,
    chatInner: document.createElement('div'),
    scrollable: {container: document.createElement('div')},
    listenerSetter: {add: () => (event: string, callback: (payload: any) => unknown) => listeners[event] = callback},
    viewsMids: new Set(),
    managers: {},
    getMiddleware: () => () => true,
    finishPeerChange: async() => () => {},
    setupReadMetrics: vi.fn()
  }) as any;
  bubbles.constructPeerHelpers();

  (await input.finishPeerChange({peerId, middleware: () => true}))();
  const shown = () => ({join: !input.joinBtn.classList.contains('hide'), mute: !input.channelMuteBtn.classList.contains('hide')});
  expect(shown()).toEqual({join: true, mute: false});

  const topbar = new ChatTopbar(chat, undefined, managers);
  topbar.onJoinClick(input.joinBtn);
  expect(input.joinBtn.disabled).toBe(true);
  await vi.waitFor(() => expect(input.joinBtn.disabled).toBe(false));
  expect(toastNew).toHaveBeenCalledWith({langPackKey: 'Community.GroupFull'});
  expect(shown()).toEqual({join: true, mute: false});

  topbar.onJoinClick(input.joinBtn);
  await vi.waitFor(() => expect(shown()).toEqual({join: false, mute: true}));
  await vi.waitFor(() => expect(input.joinBtn.disabled).toBe(false));
  expect(joinChannel).toHaveBeenCalledTimes(2);
});
