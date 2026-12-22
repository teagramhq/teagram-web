import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import mediaSizes, {ScreenSize} from '@helpers/mediaSizes';
import deferredPromise from '@helpers/cancellablePromise';
import Chat from '@components/chat/chat';
import {PEER_CHANGED_ERROR} from '@components/chat/bubbles';
import {AppImManager} from '@lib/appImManager';
import AccountController from '@lib/accounts/accountController';
import apiManagerProxy from '@lib/apiManagerProxy';
import {APP_TABS, LEFT_COLUMN_ACTIVE_CLASSNAME} from '@lib/appColumns';
import {getAccountSession, getCurrentAccount, setAccountSwitchingTo, setCurrentAccount} from '@lib/accounts/getCurrentAccount';
import getProxiedManagers from '@lib/getProxiedManagers';
import {getActiveServerId} from '@config/serverContext';
import {connectedServerIds} from '@lib/serviceWorker/connectedServers';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import {handlePushNotificationClick} from '@lib/uiNotificationsPushClick';
import {UiNotificationsManager} from '@lib/uiNotificationsManager';
import rootScope from '@lib/rootScope';
import appNavigationController from '@components/appNavigationController';

vi.mock('@components/wrappers/getPeerTitle', () => ({default: async() => 'Sender'}));
vi.mock('@helpers/createNotificationImage', () => ({default: async() => 'avatar.png'}));

const originalManager = hotReloadGuard.appImManager;
const originalPopup = hotReloadGuard.confirmationPopup;
const originalSwitch = hotReloadGuard.switchAccount;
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
  hotReloadGuard.switchAccount = originalSwitch;
  vi.mocked(apiManagerProxy.invoke).mockReset();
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

test('a worker ping after a jump to message 10 never reopens message 9', async({onTestFinished}) => {
  const {manager, opening, render, setPeer} = messageNavigation(true);
  rootScope.myId = 100;
  rootScope.managers = {
    appUsersManager: {hasUser: async() => true},
    appMessagesIdsManager: {generateMessageId: async() => 9}
  } as any;
  vi.spyOn(AccountController, 'holds').mockResolvedValue(true);
  const log = vi.fn();
  const deliver = vi.fn((_method, data) => handlePushNotificationClick(data, Promise.resolve(), log));
  vi.doMock('@lib/serviceWorker/index.service', () => ({
    serviceMessagePort: {invoke: deliver}, log: Object.assign(vi.fn(), {error: log, warn: log})
  }));
  vi.doMock('@lib/serviceWorker/clientAccounts', () => ({default: async() => 1, getClientUserId: () => 100}));
  vi.doMock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {isUsingPasscode: async() => false}}));
  vi.doMock('@lib/passcode/keyStore', () => ({default: {get: async(): Promise<undefined> => undefined}}));
  vi.doMock('@lib/files/idb', () => ({default: class {
    get = async(): Promise<undefined> => undefined;
    save = async(): Promise<void> => undefined;
  }}));
  const tab = {id: 'recipient-tab', focus: vi.fn()};
  onTestFinished(() => {
    connectedServerIds.delete(tab.id);
    vi.doUnmock('@lib/serviceWorker/index.service');
    vi.doUnmock('@lib/serviceWorker/clientAccounts');
    vi.doUnmock('@lib/passcode/deferredIsUsingPasscode');
    vi.doUnmock('@lib/passcode/keyStore');
    vi.doUnmock('@lib/files/idb');
  });
  const {onPing} = await import('@lib/serviceWorker/push');
  connectedServerIds.set(tab.id, getActiveServerId());
  vi.stubGlobal('clients', {matchAll: async() => [tab]});
  const ping = () => onPing({localNotifications: true, accounts: {1: 100}} as any, tab as any);
  await ping();
  let handled!: Promise<void>;
  window.dispatchEvent(Object.assign(new Event('notificationclick'), {
    notification: {close: vi.fn(), data: {user_id: 100, custom: {peerId: '7', msg_id: '9'}}},
    action: '',
    waitUntil: (promise: Promise<void>) => handled = promise
  }));
  await vi.waitFor(() => expect(manager.chat.queuedJump?.lastMsgId).toBe(9));
  await manager.setInnerPeer({peerId, lastMsgId: 10});
  opening.resolve();
  render.resolve();
  await handled;
  await ping();
  expect(deliver).toHaveBeenCalledOnce();
  expect(setPeer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({peerId, lastMsgId: 10}));
  expect(log).not.toHaveBeenCalled();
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

async function nativeClick(target = peerId, story = false) {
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
  const message = {_: 'message', peerId: target, fromId: peerId, mid: 9, pFlags: {unread: true}};
  const notifications = new UiNotificationsManager() as any;
  Object.assign(notifications, {
    notificationsShown: {}, notificationIndex: 0, notificationsUiSupport: true,
    log: Object.assign(vi.fn(), {error: vi.fn()}),
    appSettings: {notifications: {desktop: true}},
    addPendingNotification: vi.fn(), toggleToggler: vi.fn(), clear,
    accounts: new Map([[1, {managers: {
      appPeersManager: {getPeerString: async() => 'u7', isForum: async() => false},
      appMessagesManager: {getMessageByPeer: async() => message}
    }}]])
  });
  await notifications.buildNotification(story ?
    {accountNumber: 1, story: {peerId: target, storyId: 11}} :
    {accountNumber: 1, message, peerTypeNotifySettings: {show_previews: false}});
  return {click: shown.onclick(), retry, close, clear};
}

test('a mobile notification waits for the selected chat to open and the queued message to render', async() => {
  const {manager, opening, render, setPeer} = messageNavigation(true);
  mediaSizes.activeScreen = ScreenSize.mobile;
  document.body.classList.add(LEFT_COLUMN_ACTIVE_CLASSNAME);
  try {
    const {click, clear, close} = await nativeClick();
    await vi.waitFor(() => expect(manager.chat.queuedJump?.lastMsgId).toBe(9));
    expect(setPeer).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    opening.resolve();
    await vi.waitFor(() => expect(setPeer).toHaveBeenCalledOnce());
    expect(setPeer).toHaveBeenCalledWith(expect.objectContaining({peerId, lastMsgId: 9}));
    expect(clear).not.toHaveBeenCalled();
    render.resolve();
    await click;
    expect(manager.chatsSelectTab).toHaveBeenCalledBefore(close);
    expect(clear).toHaveBeenCalledExactlyOnceWith(1);
  } finally {
    document.body.classList.remove(LEFT_COLUMN_ACTIVE_CLASSNAME);
  }
});

test('a mobile notification jumps in a loaded chat that has no render pending', async() => {
  const {manager, render, setPeer, waitForRender} = messageNavigation(false);
  Object.assign(manager.chat, {peerId, type: 'chat'});
  vi.spyOn(manager, 'isSamePeer').mockReturnValue(true);
  mediaSizes.activeScreen = ScreenSize.mobile;
  document.body.classList.add(LEFT_COLUMN_ACTIVE_CLASSNAME);
  try {
    const {click, clear} = await nativeClick();
    await waitForRender();
    expect(setPeer).toHaveBeenCalledWith(expect.objectContaining({peerId, lastMsgId: 9}));
    expect(clear).not.toHaveBeenCalled();
    render.resolve();
    await click;
    expect(manager.selectTab).toHaveBeenCalledWith(APP_TABS.CHAT, undefined);
    expect(clear).toHaveBeenCalledExactlyOnceWith(1);
  } finally {
    document.body.classList.remove(LEFT_COLUMN_ACTIVE_CLASSNAME);
  }
});

test.each(['message', 'story'])('a dropped native %s lookup never prompts or switches back', async(kind) => {
  const {manager} = navigation();
  const lookup = deferredPromise<any>();
  const story = kind === 'story';
  manager.managers = rootScope.managers = getProxiedManagers();
  apiManagerProxy.getChat = vi.fn();
  vi.mocked(apiManagerProxy.invoke).mockReturnValue(lookup as any);
  const switchBack = hotReloadGuard.switchAccount = vi.fn(async() => false);
  const {click, retry, clear} = await nativeClick(story ? peerId : (-7).toPeerId(), story);
  await vi.waitFor(() => expect(apiManagerProxy.invoke).toHaveBeenCalledWith('manager', expect.objectContaining({
    method: story ? 'getPeerStories' : 'getPeerMigratedTo', accountNumber: 1
  }), false));
  setCurrentAccount(2);
  lookup.resolve(story ? {stories: []} : undefined);
  await click;
  expect(retry).not.toHaveBeenCalled();
  expect(switchBack).not.toHaveBeenCalled();
  expect(getCurrentAccount()).toBe(2);
  expect(clear).not.toHaveBeenCalled();
});

test('a later message jump supersedes the queued native click without a retry', async() => {
  const {manager, opening, render, setPeer} = messageNavigation(true);
  const {click, retry, clear, close} = await nativeClick();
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
  const {click, retry, clear, close} = await nativeClick();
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
