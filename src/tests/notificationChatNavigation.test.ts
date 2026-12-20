import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import mediaSizes, {ScreenSize} from '@helpers/mediaSizes';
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

test('a worker click stays retryable after a delayed cached render failure', async() => {
  const {manager, chat} = navigation();
  rootScope.managers = {
    appUsersManager: {hasUser: async() => true},
    appMessagesIdsManager: {generateMessageId: async() => 9}
  } as any;
  let reject!: (error: Error) => void;
  chat.setPeer.mockResolvedValueOnce({cached: true, promise: new Promise<void>((_, fail) => reject = fail)});
  const log = vi.fn();
  const deliver = () => handlePushNotificationClick({
    clickId: 'render-failure', accountNumber: 1, custom: {peerId: '7', msg_id: '9'}
  } as any, Promise.resolve(), log);
  const first = deliver();
  await vi.waitFor(() => expect(chat.setPeer).toHaveBeenCalledOnce());
  const failure = new Error('render failed');
  reject(failure);
  await expect(first).resolves.toBe(false);
  expect(log).toHaveBeenCalledWith('notification click navigation failed', failure);
  await expect(deliver()).resolves.toBe(true);
  expect(await deliver()).toBe(true);
  expect(chat.setPeer).toHaveBeenCalledTimes(2);
  expect(manager.chatsSelectTab).toHaveBeenCalledOnce();
});

test('a native message clears only after retrying a rejected cached render', async() => {
  const {manager, chat} = navigation();
  rootScope.myId = 100;
  vi.spyOn(AccountController, 'holds').mockResolvedValue(true);
  vi.spyOn(AccountController, 'getTotalAccounts').mockResolvedValue(1);
  vi.mocked(apiManagerProxy.invoke).mockResolvedValueOnce(100 as any);
  apiManagerProxy.pushSingleManager = {isRegistered: async() => false} as any;
  let reject!: (error: Error) => void;
  chat.setPeer.mockResolvedValueOnce({cached: true, promise: new Promise<void>((_, fail) => reject = fail)});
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
  const click = shown.onclick();
  await vi.waitFor(() => expect(chat.setPeer).toHaveBeenCalledOnce());
  expect(clear).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  reject(new Error('render failed'));
  await click;
  expect(retry).toHaveBeenCalledOnce();
  expect(chat.setPeer).toHaveBeenCalledTimes(2);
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
