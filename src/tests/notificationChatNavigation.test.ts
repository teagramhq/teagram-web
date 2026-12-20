import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import mediaSizes, {ScreenSize} from '@helpers/mediaSizes';
import deferredPromise from '@helpers/cancellablePromise';
import Chat from '@components/chat/chat';
import {PEER_CHANGED_ERROR} from '@components/chat/bubbles';
import {AppImManager} from '@lib/appImManager';
import AccountController from '@lib/accounts/accountController';
import apiManagerProxy from '@lib/apiManagerProxy';
import {APP_TABS} from '@lib/appColumns';
import {getAccountSession, setAccountSwitchingTo, setCurrentAccount} from '@lib/accounts/getCurrentAccount';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import {handlePushNotificationClick} from '@lib/uiNotificationsPushClick';
import {UiNotificationsManager} from '@lib/uiNotificationsManager';
import rootScope from '@lib/rootScope';
import appNavigationController from '@components/appNavigationController';

vi.mock('@components/wrappers/getPeerTitle', () => ({default: async() => 'Sender'}));
vi.mock('@helpers/createNotificationImage', () => ({default: async() => 'avatar.png'}));

const originalManager = hotReloadGuard.appImManager;
const originalPopup = hotReloadGuard.confirmationPopup;
const originalManagers = rootScope.managers;
const originalId = rootScope.myId;
const originalScreen = mediaSizes.activeScreen;
const peerId = (7).toPeerId();

afterEach(() => {
  setAccountSwitchingTo(undefined);
  setCurrentAccount(1);
  mediaSizes.activeScreen = originalScreen;
  rootScope.managers = originalManagers;
  rootScope.myId = originalId;
  hotReloadGuard.appImManager = originalManager;
  hotReloadGuard.confirmationPopup = originalPopup;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function navigation() {
  setCurrentAccount(1);
  const chat = {
    setPeer: vi.fn(async() => ({cached: true, promise: Promise.resolve()})),
    beforeDestroy: vi.fn(),
    destroy: vi.fn()
  };
  const nextChat = {setPeer: vi.fn(), publishBackground: vi.fn()};
  const manager = new AppImManager() as any;
  Object.assign(manager, {
    chats: [chat],
    managers: {appUsersManager: {updateMyOnlineStatus: vi.fn()}},
    createNewChat: () => manager.chats.push(nextChat),
    dispatchEvent: vi.fn(),
    selectTab: vi.fn((tab) => manager.tabId = tab),
    chatsSelectTab: vi.fn(),
    appChatBackground: {getReadyPromise: vi.fn(async() => undefined)},
    scheduleStatusUpdates: vi.fn(),
    loadSavedReactionTags: vi.fn(),
    log: {error: vi.fn()}
  });
  hotReloadGuard.appImManager = manager;
  return {manager, chat, nextChat};
}

function messageNavigation(queued: boolean) {
  const {manager, chat} = navigation();
  const opening = deferredPromise<void>();
  const render = deferredPromise<void>();
  const setPeer = vi.fn().mockResolvedValueOnce({cached: true, promise: render})
  .mockResolvedValue({cached: true, promise: Promise.resolve()});
  if(queued) {
    // Hold the initial open while the real Chat.setPeer queues the notification jump.
    const current = Object.assign(Object.create(Chat.prototype), {
      appImManager: manager, inited: true, peerId, bubbles: {setPeer},
      changeHistoryStorageKey: vi.fn(), log: {error: vi.fn()},
      openingPeer: true, setPeerPromiseStartedAt: Date.now()
    });
    current.setPeerPromise = opening.finally(() => current.setPeerPromise = null);
    manager.chats = [current];
  } else {
    chat.setPeer = setPeer;
  }

  const waitForRender = async() => {
    if(queued) {
      await vi.waitFor(() => expect(manager.chat.queuedJump?.lastMsgId).toBe(9));
      expect(setPeer).not.toHaveBeenCalled();
      opening.resolve();
    }
    await vi.waitFor(() => expect(setPeer).toHaveBeenCalledOnce());
    expect(setPeer).toHaveBeenCalledWith(expect.objectContaining({peerId, lastMsgId: 9}));
  };
  return {manager, opening, render, setPeer, waitForRender};
}

test.each([new Error('jump failed'), PEER_CHANGED_ERROR])('a queued jump reports only unexpected replay failures (%s)', async(failure) => {
  const {manager, opening, setPeer} = messageNavigation(true);
  const chat = manager.chat;
  chat.changeHistoryStorageKey.mockImplementationOnce(() => { throw failure; });
  chat.setPeer({peerId, lastMsgId: 9});
  expect(chat.changeHistoryStorageKey).not.toHaveBeenCalled();
  opening.resolve();
  await vi.waitFor(() => expect(chat.changeHistoryStorageKey).toHaveBeenCalledOnce());

  expect(setPeer).not.toHaveBeenCalled();
  if(failure === PEER_CHANGED_ERROR) {
    expect(chat.log.error).not.toHaveBeenCalled();
  } else {
    expect(chat.log.error).toHaveBeenCalledExactlyOnceWith(expect.any(String), peerId, failure);
  }
});

test('a queued notification cannot claim a later jump to another message', async() => {
  const {manager, opening, render, setPeer} = messageNavigation(true);
  const first = manager.chat.setPeer({peerId, lastMsgId: 9, waitForRender: true});
  const last = manager.chat.setPeer({peerId, lastMsgId: 10, waitForRender: true});
  opening.resolve();
  await expect(first).rejects.toBe(PEER_CHANGED_ERROR);
  render.resolve();
  await last;
  expect(setPeer).toHaveBeenCalledOnce();
  expect(setPeer).toHaveBeenCalledWith(expect.objectContaining({peerId, lastMsgId: 10}));
});

test.each([false, true])('a worker click stays retryable after a delayed cached render failure (queued %s)', async(queued) => {
  const {manager, render, setPeer, waitForRender} = messageNavigation(queued);
  rootScope.managers = {
    appUsersManager: {hasUser: async() => true},
    appMessagesIdsManager: {generateMessageId: async() => 9}
  } as any;
  const log = vi.fn();
  const deliver = () => handlePushNotificationClick({
    clickId: 'render-failure-' + queued, accountNumber: 1, custom: {peerId: '7', msg_id: '9'}
  } as any, Promise.resolve(), log);
  const first = deliver();
  await waitForRender();
  const failure = new Error('render failed');
  render.reject(failure);
  await expect(first).resolves.toBe(false);
  expect(log).toHaveBeenCalledWith('notification click navigation failed', failure);
  await expect(deliver()).resolves.toBe(true);
  expect(await deliver()).toBe(true);
  expect(setPeer).toHaveBeenCalledTimes(2);
  expect(setPeer).toHaveBeenLastCalledWith(expect.objectContaining({peerId, lastMsgId: 9}));
  expect(manager.chatsSelectTab).toHaveBeenCalledOnce();
});

async function nativeMessageClick() {
  rootScope.myId = 100;
  vi.spyOn(AccountController, 'holds').mockResolvedValue(true);
  vi.spyOn(AccountController, 'getTotalAccounts').mockResolvedValue(1);
  vi.mocked(apiManagerProxy.invoke).mockResolvedValueOnce(100 as any);
  apiManagerProxy.pushSingleManager = {isRegistered: async() => false} as any;
  const retry = hotReloadGuard.confirmationPopup = vi.fn().mockRejectedValue('canceled').mockResolvedValueOnce(undefined);
  vi.spyOn(appNavigationController, 'focus').mockImplementation(() => {});
  const close = vi.fn();
  let shown: any;
  vi.stubGlobal('Notification', class {
    static permission = 'granted';
    close = close;
    constructor() { shown = this; }
  });
  const clear = vi.fn();
  const message = {_: 'message', peerId, fromId: peerId, mid: 9, pFlags: {unread: true}};
  const notifications = new UiNotificationsManager() as any;
  Object.assign(notifications, {
    notificationsShown: {}, notificationIndex: 0, notificationsUiSupport: true,
    log: Object.assign(vi.fn(), {error: vi.fn()}),
    appSettings: {notifications: {desktop: true}},
    addPendingNotification: vi.fn(), toggleToggler: vi.fn(), clear,
    accounts: new Map([[1, {managers: {
      appPeersManager: {getPeerString: async() => 'u7'},
      appMessagesManager: {getMessageByPeer: async() => message}
    }}]])
  });
  await notifications.buildNotification({accountNumber: 1, message, peerTypeNotifySettings: {show_previews: false}});
  return {click: shown.onclick(), retry, close, clear};
}

test('a later message jump supersedes the queued native click without a retry', async() => {
  const {manager, opening, render, setPeer} = messageNavigation(true);
  const {click, retry, clear, close} = await nativeMessageClick();
  await vi.waitFor(() => expect(manager.chat.queuedJump?.lastMsgId).toBe(9));
  await manager.setInnerPeer({peerId, lastMsgId: 10});
  opening.resolve();
  render.resolve();
  await click;

  expect(setPeer).toHaveBeenCalledOnce();
  expect(setPeer).toHaveBeenCalledWith(expect.objectContaining({peerId, lastMsgId: 10}));
  expect(retry).not.toHaveBeenCalled();
  expect(clear).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

test.each([false, true])('a native message clears only after retrying a rejected cached render (queued %s)', async(queued) => {
  const {manager, render, setPeer, waitForRender} = messageNavigation(queued);
  const {click, retry, clear, close} = await nativeMessageClick();
  await waitForRender();
  expect(clear).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  render.reject(new Error('render failed'));
  await click;
  expect(retry).toHaveBeenCalledOnce();
  expect(setPeer).toHaveBeenCalledTimes(2);
  expect(setPeer).toHaveBeenLastCalledWith(expect.objectContaining({peerId, lastMsgId: 9}));
  expect(manager.chatsSelectTab).toHaveBeenCalledOnce();
  expect(manager.chatsSelectTab).toHaveBeenCalledBefore(close);
  expect(close).toHaveBeenCalledOnce();
  expect(clear).toHaveBeenCalledExactlyOnceWith(1);
});

test.each(['setInnerPeer', 'setPeer'])('%s drops a group lookup while the proxy has yet to end the old session', async(method) => {
  const {manager, nextChat} = navigation();
  let finish!: () => void;
  apiManagerProxy.getChat = vi.fn();
  const lookup = vi.fn().mockReturnValueOnce(new Promise<void>((resolve) => finish = resolve));
  manager.managers.appPeersManager = {getPeerMigratedTo: lookup};
  const session = getAccountSession();
  const opening = manager[method]({peerId: (-7).toPeerId()});
  expect(lookup).toHaveBeenCalledOnce();
  setAccountSwitchingTo(2);
  manager.closeForAccountSwitch(2);
  expect(manager.chat).toBe(nextChat);
  expect(session.ended).toBe(false);
  finish();
  await opening;
  expect(nextChat.setPeer).not.toHaveBeenCalled();
  expect(manager.dispatchEvent).not.toHaveBeenCalled();
});

test.each(['leaving session', 'replaced chat'])('ignores a background from a %s', async(reason) => {
  vi.useFakeTimers();
  const {manager, nextChat} = navigation();
  await manager.setPeer({peerId});
  if(reason === 'leaving session') setAccountSwitchingTo(2);
  else manager.chats = [nextChat];
  await vi.advanceTimersByTimeAsync(10);
  expect(manager.selectTab).not.toHaveBeenCalled();
  expect(manager.chatsSelectTab).not.toHaveBeenCalled();
});

test.each(['background', 'second timer'])('a late %s cannot switch away from the new mobile chat list', async(phase) => {
  vi.useFakeTimers();
  mediaSizes.activeScreen = ScreenSize.mobile;
  apiManagerProxy.updateTabState = vi.fn();
  const {manager} = navigation();
  let release!: () => void;
  manager.appChatBackground.getReadyPromise.mockReturnValue(new Promise<void>((resolve) => release = resolve));
  await manager.setPeer({peerId});
  if(phase === 'second timer') {
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(manager.tabId).toBe(APP_TABS.CHAT);
  }
  setAccountSwitchingTo(2);
  manager.closeForAccountSwitch(2);
  setCurrentAccount(2);
  setAccountSwitchingTo(undefined);
  manager.openAfterAccountSwitch();
  manager.chatsSelectTab.mockClear();
  release();
  await vi.advanceTimersByTimeAsync(10);
  expect(manager.tabId).toBe(APP_TABS.CHATLIST);
  expect(manager.chatsSelectTab).not.toHaveBeenCalled();
});
