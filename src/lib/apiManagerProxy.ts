import type {ModifyFunctionsToAsync} from '@types';
import {type State} from '@config/state';
import type {Chat, ChatFull, ChatPhoto, Message, MessagePeerReaction, PeerNotifySettings, Reaction, User, UserProfilePhoto} from '@layer';
import type {CryptoMethods} from '@lib/crypto/crypto_methods';
import type ThumbsStorage from '@lib/storages/thumbs';
import type {ThumbStorageMedia} from '@lib/storages/thumbs';
import type {AppReactionsManager} from '@appManagers/appReactionsManager';
import type {MessagesStorageKey} from '@appManagers/appMessagesManager';
import type {AppAvatarsManager, PeerPhotoSize} from '@appManagers/appAvatarsManager';
import rootScope, {BroadcastEvents} from '@lib/rootScope';
import webpWorkerController from '@lib/webp/webpWorkerController';
import {DEBUG, MOUNT_CLASS_TO} from '@config/debug';
import {isLogBufferEnabled} from '@lib/debug/logsBuffer';
import sessionStorage from '@lib/sessionStorage';
import {writeEncryptionKeyHandoff} from '@lib/passcode/keyHandoff';
import webPushApiManager from '@lib/webPushApiManager';
import telegramMeWebManager from '@lib/telegramMeWebManager';
import ENVIRONMENT from '@environment/index';
import loadStateForAllAccountsOnce from '@appManagers/utils/state/loadState';
import {forgetLoadedChatPageSnapshot, getChatPageKey, loadChatPageSnapshot, readChatPageSnapshot, recoverPasscodeSnapshots, setChatPageAccountGuard} from '@lib/chatPageSnapshot';
import type {ChatPageKey} from '@lib/chatPageSnapshot';
import opusDecodeController from '@lib/opusDecodeController';
import MTProtoMessagePort, {ThreadedWorkerEvents} from '@lib/mainWorker/mainMessagePort';
import cryptoMessagePort from '@lib/crypto/cryptoMessagePort';
import SuperMessagePort from '@lib/superMessagePort';
import {IS_SHARED_WORKER_SUPPORTED} from '@environment/sharedWorkerSupport';
import {IS_SAFARI} from '@environment/userAgent';
import toggleStorages from '@helpers/toggleStorages';
import pause from '@helpers/schedulers/pause';
import idleController from '@helpers/idleController';
import ServiceMessagePort from '@lib/serviceWorker/serviceMessagePort';
import deferredPromise, {CancellablePromise} from '@helpers/cancellablePromise';
import {makeWorkerURL} from '@helpers/setWorkerProxy';
import {createPrivateWorkerBlobURL, rewritePrivateWorkerImports} from '@helpers/createPrivateWorkerBlobURL';
import usableWorkerURL from '@helpers/usableWorkerURL';
import ServiceWorkerURL from '../../sw?worker&url';
import CryptoWorkerURL from './crypto/crypto.worker.ts?worker&url';
import MainWorkerURL from './mainWorker/index.worker.ts?worker&url';
import setDeepProperty, {joinDeepPath, splitDeepPath} from '@helpers/object/setDeepProperty';
import getThumbKey from '@lib/storages/utils/thumbs/getThumbKey';
import {NULL_PEER_ID, TEST_NO_STREAMING, THUMB_TYPE_FULL} from '@appManagers/constants';
import generateEmptyThumb from '@lib/storages/utils/thumbs/generateEmptyThumb';
import getStickerThumbKey from '@lib/storages/utils/thumbs/getStickerThumbKey';
import callbackify from '@helpers/callbackify';
import isLegacyMessageId from '@appManagers/utils/messageId/isLegacyMessageId';
import {forgetLoadedURL} from '@helpers/dom/loadedUrlCache';
import type {SharedObjectURLUpdate} from '@helpers/objectUrlUtils';
import {setAppStateSilent} from '@stores/appState';
// * keeps the page's ignored restriction reasons in step with the mirrored state from the start
import '@stores/contentSettings';
import getObjectKeysAndSort from '@helpers/object/getObjectKeysAndSort';
import {reconcilePeer, reconcilePeers, resetPeers} from '@stores/peers';
import {getCurrentAccount} from '@lib/accounts/getCurrentAccount';
import {ActiveAccountNumber} from '@lib/accounts/types';
import {createProxiedManagersForAccount, getAccountManagers, getOtherAccountManagers} from '@lib/getProxiedManagers';
import {takesCallEvent} from '@lib/calls/callAccount';
import noop from '@helpers/noop';
import AccountController from '@lib/accounts/accountController';
import getPeerTitleText from '@components/wrappers/getPeerTitleText';
import I18n from '@lib/langPack';
import {NOTIFICATION_BADGE_PATH} from '@config/notifications';
import {createAppURLForAccount} from '@lib/accounts/createAppURLForAccount';
import {setAppSettingsSilent} from '@stores/appSettings';
import {batch} from 'solid-js';
import createNotificationImage from '@helpers/createNotificationImage';
import EncryptionKeyStore from '@lib/passcode/keyStore';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import CacheStorageController, {CacheStorageDbName} from '@lib/files/cacheStorage';
import type {PushSingleManager} from '@appManagers/pushSingleManager';
import getDeepProperty from '@helpers/object/getDeepProperty';
import {_changeHistoryStorageKey, _deleteHistoryStorage, _iterateHistoryStorages, _useHistoryStorage} from '@stores/historyStorages';
import {
  reconcileCommunityDialog,
  reconcileCommunityDialogs,
  reconcileCommunityFull,
  reconcileCommunityFulls,
  reconcileCommunityPeerLinkRequests,
  reconcileCommunityPeerLinkRequestsState
} from '@stores/communities';
import SlicedArray, {SliceEnd} from '@helpers/slicedArray';
import {createHistoryStorageSearchSlicedArray} from '@appManagers/utils/messages/createHistoryStorage';
import tabId from '@config/tabId';
import Modes, {getURLWithoutFlags} from '@config/modes';
import {getMtprotoTarget, isPrivateMtprotoTarget} from '@config/mtprotoTarget';
import {getActiveServerId, getActiveServerQuery, shouldUnregisterServiceWorkersForMode} from '@config/serverContext';
import {waitForMtprotoWorkerReady} from '@helpers/mtprotoWorkerReady';
import type {PerformancePhase} from '@appManagers/performanceTrace';
import {toast} from '@components/toast';
import {isPrivateUsernameV1InviteFragment, subscribeToPrivateUsernameV1InviteFragment} from '@/pages/privateUsernameInvite';
import appNavigationController from '@components/appNavigationController';
import {BroadcastChannelWrapper, createBroadcastChannelWrapper} from './broadcastChannelWrapper';
import {MainBroadcastChannelEvents, unversionedMainBroadcastChannelName} from '@config/broadcastChannel';
import {
  CacheStorageThreadedControls,
  createCacheStorageThreadedControls,
  deleteObjectURLMirrorValue,
  getNewActiveChannelMirrorChatId,
  reconcileObjectURLMirrorSnapshot,
  reconcileObjectURLMirrorValue,
  reconcilePeerMirrorBatch,
  dispatchPeerMirrorBatchChatUpdates,
  applyPeerMirrorBatch
} from './apiManagerProxyUtils';

function withRuntimeMtprotoTarget(url: string | URL) {
  const workerUrl = new URL(url + '', location.href);
  const target = getMtprotoTarget();
  const encodedTarget = btoa(JSON.stringify(target)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  workerUrl.searchParams.set('__tg_server', getActiveServerId());
  workerUrl.searchParams.set('__tg_target', encodedTarget);
  return workerUrl;
}
import {
  THREADED_WORKER_PROTOCOL_QUERY_PARAM,
  THREADED_WORKER_PROTOCOL_VERSION,
  type ThreadedWorkerType
} from '@lib/threadedWorkerTypes';
import type {
  CommunityDialog,
  CommunityPeerLinkRequestsState
} from '@appManagers/appCommunitiesManager';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import type {AccountSwitchHost} from './apiManagerProxyAccountEvents';

const isV1InviteFragmentCode = (fragment: string) => /^#~[RZ][Q-Za-f]/.test(fragment);

const commonEventNames = new Set<keyof BroadcastEvents>([
  'language_change',
  'settings_updated',
  'theme_changed',
  'theme_change',
  'background_change',
  'logging_out',
  'notification_count_update',
  'account_logged_in',
  'notification_cancel',
  'notification_cancel_up_to',
  'toggle_using_passcode'
]);

export type Mirrors = {
  state: State,
  thumbs: ThumbsStorage['thumbsCache'],
  stickerThumbs: ThumbsStorage['stickerCachedThumbs'],
  availableReactions: AppReactionsManager['availableReactions'] | Promise<AppReactionsManager['availableReactions']>,
  messages: {
    [type in string]: {
      [mid in number]: Message.message | Message.messageService
    }
  },
  groupedMessages: {
    [groupedId in string]: Map<number, Message.message | Message.messageService>
  },
  peers: {
    [peerId in PeerId]: Exclude<Chat, Chat.chatEmpty> | User.user
  },
  communityFull: {
    [communityId in ChatId]: ChatFull.communityFull
  },
  communityDialogs: {
    [communityId in ChatId]: CommunityDialog
  },
  communityPeerLinkRequests: {
    [communityId in ChatId]: CommunityPeerLinkRequestsState
  },
  avatars: AppAvatarsManager['savedAvatarURLs'],
  historyStorage: any
};

export type MirrorTaskPayload<
  T extends keyof Mirrors = keyof Mirrors
  // K extends keyof Mirrors[T] = keyof Mirrors[T],
  // J extends Mirrors[T][K] = Mirrors[T][K]
> = {
  name: T,
  // key?: K,
  key?: string,
  value?: any,
  previousUrl?: string,
  previousUrls?: string[],
  merge?: boolean,
  accountNumber: ActiveAccountNumber,
  trace?: 'cachedChannelDialogsReconcile',
  traceId?: string,
  reconcilePhase?: PerformancePhase,
  traceOnly?: boolean,
  skipEmptyChannelDialogReconciliation?: boolean,
  chatUpdateIds?: ChatId[],
  events?: Array<{name: string, args: any[]}>,
  suppressedActiveChatUpdateIds?: ChatId[]
};

export type NotificationBuildMessageTaskPayload = {
  message: Message.message | Message.messageService,
  fwdCount?: number,
  peerReaction?: MessagePeerReaction,
  peerTypeNotifySettings?: PeerNotifySettings,
  accountNumber: ActiveAccountNumber,
  isOtherTabActive?: boolean
};

export type NotificationBuildStoryTaskPayload = {
  story: {peerId: PeerId, storyId: number},
  accountNumber: ActiveAccountNumber,
  isOtherTabActive?: boolean
};

export type NotificationBuildStoryReactionTaskPayload = {
  // * peerId is the one who reacted, storyId is our own story they reacted to
  storyReaction: {peerId: PeerId, storyId: number, reaction: Reaction, showPreview: boolean},
  accountNumber: ActiveAccountNumber,
  isOtherTabActive?: boolean
};

// * discriminated union: `'story' in payload` / `'storyReaction' in payload` narrow to their variant
export type NotificationBuildTaskPayload =
  NotificationBuildMessageTaskPayload |
  NotificationBuildStoryTaskPayload |
  NotificationBuildStoryReactionTaskPayload;

export type TabState = {
  chatPeerIds: PeerId[],
  idleStartTime: number,
  accountNumber: number,
  id: number
};

class ApiManagerProxy extends MTProtoMessagePort {
  // private worker: /* Window */Worker;
  // private sockets: Map<number, Socket> = new Map();
  private mirrors: Mirrors;

  public newVersion: string;
  public oldVersion: string;
  public hasSentAllStates = false;

  private tabState: TabState;
  private allTabStates: TabState[];

  public share: ShareData;
  /** what the worker's lock toggles: the lock screen's controller sets it, so that this module does not import UI */
  public onToggleLock: (isLocked: boolean) => void;

  public serviceMessagePort: ServiceMessagePort<true>;
  private lastServiceWorker: ServiceWorker;
  private serviceWorkerServerIds = new WeakMap<ServiceWorker, string>();
  private serviceWorkerAttaches = new WeakMap<ServiceWorker, Promise<boolean>>();

  private pingServiceWorkerPromise: CancellablePromise<void>;

  private processMirrorTaskMap: {
    [type in keyof Mirrors]?: (payload: MirrorTaskPayload) => void | boolean
  };

  private appConfig: MaybePromise<MTAppConfig>;

  private closeMTProtoWorker = noop;
  private mtprotoWorkerFailure?: Error;

  private intervals: Map<number, () => any>;

  private serviceWorkerRegistration: ServiceWorkerRegistration;

  public pushSingleManager: ModifyFunctionsToAsync<PushSingleManager>;

  private mainBroadcastChannel: BroadcastChannelWrapper<MainBroadcastChannelEvents>;

  private cacheStorageThreadedControls: CacheStorageThreadedControls;
  private sharedObjectURLUpdateListeners = new Set<(update: SharedObjectURLUpdate) => void>();
  private failedLoggingOutEventKeys = new Set<string>();
  private failedLoggingOutPending: Array<{payload: BroadcastEvents['logging_out'], initialAccount: ActiveAccountNumber}> = [];
  private failedLoggingOutPromise?: Promise<void>;

  constructor() {
    super();

    this.mirrors = {
      state: undefined,
      thumbs: {},
      stickerThumbs: {},
      availableReactions: undefined,
      messages: {},
      groupedMessages: {},
      peers: {},
      communityFull: {},
      communityDialogs: {},
      communityPeerLinkRequests: {},
      avatars: {},
      historyStorage: undefined
    };

    this.pushSingleManager = this.createSingleManagerProxy('pushSingleManager');

    const reconcileObjectURLMirror = (payload: MirrorTaskPayload) => {
      if(!payload.key) {
        reconcileObjectURLMirrorSnapshot(
          this.mirrors[payload.name] as Record<string, any>,
          payload.value,
          payload.name === 'thumbs' ? 2 : 1
        );
        return false;
      }

      reconcileObjectURLMirrorValue(
        this.mirrors[payload.name] as object,
        payload.key,
        payload.value
      );
      return false;
    };

    this.processMirrorTaskMap = {
      stickerThumbs: reconcileObjectURLMirror,
      thumbs: reconcileObjectURLMirror,
      avatars: (payload) => {
        // * deletions must prune emptied per-peer containers, and must not
        // * create a container for a peer this tab never cached
        if(payload.key && payload.value === undefined) {
          deleteObjectURLMirrorValue(this.mirrors.avatars as object, payload.key);
          return false;
        }
      },
      messages: (payload) => {
        if(!payload.key) { // * mirroring all messages at once
          for(const key in payload.value) {
            for(const mid in payload.value[key]) {
              this.processMirrorTaskMap.messages({
                name: payload.name,
                accountNumber: payload.accountNumber,
                key: joinDeepPath(key, mid),
                value: payload.value[key][mid] as any
              });
            }
          }

          return;
        }

        const message = payload.value as Message.message | Message.messageService;
        let mid: number, groupedId: string;
        if(message) {
          mid = message.mid;
          groupedId = (message as Message.message).grouped_id;
        } else {
          const [key, _mid] = splitDeepPath(payload.key);
          mid = +_mid;
          const previousMessage = this.mirrors.messages[key]?.[mid];
          if(!previousMessage) {
            return;
          }

          groupedId = (previousMessage as Message.message).grouped_id;
        }

        if(!groupedId) {
          return;
        }

        const map = this.mirrors.groupedMessages[groupedId] ??= new Map();
        if(!message) {
          map.delete(mid);

          if(!map.size) {
            delete this.mirrors.groupedMessages[groupedId];
          }
        } else {
          map.set(mid, message);
        }
      },

      state: (payload) => {
        if(payload.key) {
          setAppStateSilent(payload.key, payload.value);
        } else {
          console.error(payload);
        }
      },

      peers: (payload) => {
        if(payload.merge) {
          const options = payload.skipEmptyChannelDialogReconciliation ? {skipEmptyChannelDialogReconciliation: true} : undefined;
          if(payload.events || payload.suppressedActiveChatUpdateIds) {
            applyPeerMirrorBatch(
              this.mirrors.peers as Record<string, any>,
              payload.value,
              [
                ...(payload.events ?? []),
                ...(payload.chatUpdateIds ?? []).map((chatId) => ({name: 'chat_update', args: [chatId, options]}))
              ],
              (chatId) => rootScope.dispatchEvent('chat_update', chatId, options),
              ({name, args}) => rootScope.dispatchEventSingle(name as any, ...args),
              payload.suppressedActiveChatUpdateIds
            );
            return false;
          }
          const activeChannelIds = reconcilePeerMirrorBatch(
            this.mirrors.peers as Record<string, any>,
            payload.value
          );
          dispatchPeerMirrorBatchChatUpdates(
            activeChannelIds,
            payload.chatUpdateIds ?? [],
            (chatId) => rootScope.dispatchEvent('chat_update', chatId, options),
            (chatId) => rootScope.dispatchEventSingle('chat_update', chatId, options)
          );
          return false;
        }

        if(payload.key) {
          reconcilePeer(payload.key.toPeerId(), payload.value as any);
        } else {
          reconcilePeers(payload.value);
        }
      },

      communityFull: (payload) => {
        if(payload.key) {
          reconcileCommunityFull(payload.key.toChatId(), payload.value);
        } else {
          reconcileCommunityFulls(payload.value);
        }
      },

      communityDialogs: (payload) => {
        if(payload.key) {
          reconcileCommunityDialog(payload.key.toChatId(), payload.value);
        } else {
          reconcileCommunityDialogs(payload.value);
        }
      },

      communityPeerLinkRequests: (payload) => {
        if(payload.key) {
          reconcileCommunityPeerLinkRequestsState(payload.key.toChatId(), payload.value);
        } else {
          reconcileCommunityPeerLinkRequests(payload.value);
        }
      },

      historyStorage: (payload) => {
        if(!payload.key) { // * mirroring all history storages at once
          batch(() => {
            for(const key in payload.value) {
              const historyStorage = payload.value[key];
              const [, setHistoryStorage] = _useHistoryStorage(key as any);
              if(historyStorage.searchHistorySerialized) {
                setHistoryStorage(
                  'searchHistory',
                  SlicedArray.fromJSON<`${PeerId}_${number}`>(historyStorage.searchHistorySerialized)
                );
                delete historyStorage.searchHistorySerialized;
              } else {
                setHistoryStorage(
                  'history',
                  SlicedArray.fromJSON<number>(historyStorage.historySerialized)
                );
                delete historyStorage.historySerialized;
              }

              setHistoryStorage(historyStorage);
            }
          });
          return false;
        }

        const splittedKey = splitDeepPath(payload.key);
        const [historyStorageKey, property, smth1, smth2] = splittedKey;
        const [historyStorage, setHistoryStorage] = _useHistoryStorage(historyStorageKey as any);

        if(property === 'delete') {
          this.clearHistoryStorage(historyStorageKey, [historyStorage, setHistoryStorage], true);
        } else if(property === 'key') {
          _changeHistoryStorageKey(historyStorageKey as any, payload.value);
          setHistoryStorage('key', payload.value);
        } else if(property === 'slices') {
          // @ts-ignore
          (historyStorage.searchHistory || historyStorage.history).slices[+smth1][smth2](...payload.value);
        } else if(property === 'history' || property === 'searchHistory') {
          let slicedArray: SlicedArray<any> = historyStorage.searchHistory || historyStorage.history;
          if(!slicedArray) {
            slicedArray = property === 'searchHistory' ? createHistoryStorageSearchSlicedArray() : new SlicedArray();
            setHistoryStorage(property, slicedArray);
          }

          // @ts-ignore
          slicedArray[smth1](...payload.value);
        } else {
          setHistoryStorage(property as any, payload.value);
        }

        return false;
      }
    };

    this.tabState = {
      accountNumber: getCurrentAccount(),
      chatPeerIds: [],
      idleStartTime: 0,
      id: tabId
    };

    this.intervals = new Map();

    this.log('constructor');

    if(!import.meta.env.VITE_MTPROTO_SW) {
      this.registerWorker().catch((error) => {
        this.handleMtprotoWorkerFailure(error);
      });
    }

    this.registerServiceWorker();
    this.registerCryptoWorker();

    // const perf = performance.now();
    this.addMultipleEventsListeners({
      convertWebp: ({fileName, bytes}) => {
        return webpWorkerController.convert(fileName, bytes);
      },

      convertOpus: ({fileName, bytes}) => {
        return opusDecodeController.pushDecodeTask(bytes, false).then((result) => result.bytes);
      },

      event: ({name, args, accountNumber}) => {
        const isDifferentAccount = accountNumber && accountNumber !== getCurrentAccount();
        // * a call goes on after the tab has switched to another account: what is said about it comes
        // * from its own account, whichever the tab shows
        const isTakenAsCallEvent = takesCallEvent(name, args, accountNumber || getCurrentAccount());
        if(isTakenAsCallEvent === false) return;
        if(isTakenAsCallEvent === undefined && isDifferentAccount && !commonEventNames.has(name as keyof BroadcastEvents)) return;
        // @ts-ignore
        rootScope.dispatchEventSingle(name, ...args);
      },

      localStorageProxy: (payload) => {
        return sessionStorage.localStorageProxy(payload.type, ...payload.args);
      },

      updateChatPageAccountGuard: ({serverId, accountNumber}) => {
        setChatPageAccountGuard(serverId, accountNumber);
      },

      passcodeKeyHandoff: (payload) => {
        writeEncryptionKeyHandoff(payload);
      },

      mirror: this.onMirrorTask,

      sharedObjectURLUpdated: (update) => {
        if(update.previousUrl) {
          forgetLoadedURL(update.previousUrl);
        }
        this.sharedObjectURLUpdateListeners.forEach((listener) => listener(update));
      },

      receivedServiceMessagePort: () => {
        this.log.warn('mtproto worker received service message port');
      },

      tabsUpdated: (payload) => {
        this.allTabStates = payload;
        rootScope.dispatchEvent('notification_count_update');
      },

      callNotification: async(payload) => {
        const {accountNumber} = payload;
        const managers = createProxiedManagersForAccount(accountNumber);
        const peerId = payload.callerId.toPeerId();
        const peer = await managers.appPeersManager.getPeer(peerId);
        const title = await getPeerTitleText({peerId: peerId, managers, plainText: true, limitSymbols: 20, useManagers: true});

        const notification = new Notification(title, {
          body: I18n.format('Call.StatusCalling', true),
          icon: await createNotificationImage(managers, peerId, title),
          badge: NOTIFICATION_BADGE_PATH
        });
        notification.onclick = () => {
          const peerId = peer.id;
          const url = createAppURLForAccount(accountNumber, {
            p: '' + peerId.toPeerId(),
            call: '' + payload.callId
          });
          window.open(url, '_blank');
          notification.close();
        };
        setTimeout(() => {
          notification.close();
        }, 5_000);
      },

      log: (payload) => {
        console.log('[SharedWorker]', payload);
      },

      intervalCallback: (intervalId) => {
        const callback = this.intervals.get(intervalId);
        if(callback) {
          callback();
        }
      },

      saveEncryptionKey: (payload) => {
        EncryptionKeyStore.save(payload);
      },

      toggleLock: (isLocked) => {
        this.onToggleLock?.(isLocked);
      },

      toggleCacheStorage: (enabled) => {
        CacheStorageController.temporarilyToggle(enabled);
      },

      forgetChatPageSnapshot: () => forgetLoadedChatPageSnapshot(),

      toggleUsingPasscode: (payload) => {
        if(payload.isUsingPasscode) forgetLoadedChatPageSnapshot();
        DeferredIsUsingPasscode.resolveDeferred(payload.isUsingPasscode);
        EncryptionKeyStore.save(payload.encryptionKey);
      }

      // hello: () => {
      //   this.log.error('time hello', performance.now() - perf);
      // }
    });

    this.mainBroadcastChannel = createBroadcastChannelWrapper<MainBroadcastChannelEvents>(unversionedMainBroadcastChannelName);

    this.mainBroadcastChannel.on('reload', (payload) => {
      appNavigationController.reload(payload ? getURLWithoutFlags(payload.dropFlags) : undefined);
    });

    this.mainBroadcastChannel.on('logging_out', (payload) => this.onLoggingOut(payload));

    this.cacheStorageThreadedControls = createCacheStorageThreadedControls({apiManagerProxy: this});

    // this.addTaskListener('socketProxy', (task) => {
    //   const socketTask = task.payload;
    //   const id = socketTask.id;
    //   //console.log('socketProxy', socketTask, id);

    //   if(socketTask.type === 'send') {
    //     const socket = this.sockets.get(id);
    //     socket.send(socketTask.payload);
    //   } else if(socketTask.type === 'close') { // will remove from map in onClose
    //     const socket = this.sockets.get(id);
    //     socket.close();
    //   } else if(socketTask.type === 'setup') {
    //     const socket = new Socket(socketTask.payload.dcId, socketTask.payload.url, socketTask.payload.logSuffix);

    //     const onOpen = () => {
    //       //console.log('socketProxy onOpen');
    //       this.postMessage({
    //         type: 'socketProxy',
    //         payload: {
    //           type: 'open',
    //           id
    //         }
    //       });
    //     };
    //     const onClose = () => {
    //       this.postMessage({
    //         type: 'socketProxy',
    //         payload: {
    //           type: 'close',
    //           id
    //         }
    //       });

    //       socket.removeEventListener('open', onOpen);
    //       socket.removeEventListener('close', onClose);
    //       socket.removeEventListener('message', onMessage);
    //       this.sockets.delete(id);
    //     };
    //     const onMessage = (buffer: ArrayBuffer) => {
    //       this.postMessage({
    //         type: 'socketProxy',
    //         payload: {
    //           type: 'message',
    //           id,
    //           payload: buffer
    //         }
    //       });
    //     };

    //     socket.addEventListener('open', onOpen);
    //     socket.addEventListener('close', onClose);
    //     socket.addEventListener('message', onMessage);
    //     this.sockets.set(id, socket);
    //   }
    // });

    rootScope.addEventListener('language_change', this.onLanguageChange);

    rootScope.addEventListener('state_cleared', () => {
      _iterateHistoryStorages((key, value) => {
        this.clearHistoryStorage(key, value, false);
      });
    });

    window.addEventListener('online', () => {
      rootScope.managers.networkerFactory.forceReconnectTimeout();
    });

    rootScope.addEventListener('logging_out', (payload) => this.onLoggingOut(payload));

    rootScope.addEventListener('settings_updated', ({key, settings}) => {
      const path = splitDeepPath(key).slice(1);
      setAppSettingsSilent(...path, getDeepProperty(settings, path));
    });

    rootScope.addEventListener('toggle_using_passcode', (value) => {
      if(value) forgetLoadedChatPageSnapshot();
      DeferredIsUsingPasscode.resolveDeferred(value);
    });

    idleController.addEventListener('change', (idle) => {
      this.updateTabStateIdle(idle);
    });
    this.updateTabStateIdle(idleController.isIdle);

    // this.sendState();
  }

  private clearHistoryStorage(
    historyStorageKey: string,
    value: ReturnType<typeof _useHistoryStorage>,
    shouldDelete: boolean
  ) {
    const [historyStorage, setHistoryStorage] = value;
    const slicedArray: SlicedArray<any> = historyStorage.searchHistory || historyStorage.history;
    slicedArray.slices.splice(0, Infinity);
    const slice = slicedArray.constructSlice();
    // slice.setEnd(SliceEnd.Bottom);
    slicedArray.slices.unshift(slice);
    shouldDelete && _deleteHistoryStorage(historyStorageKey as any);
    setHistoryStorage({
      count: null,
      _maxId: undefined,
      maxOutId: undefined,
      replyMarkup: undefined,
      readMaxId: undefined,
      readOutboxMaxId: undefined,
      triedToReadMaxId: undefined
    });
  }

  // * The worker and broadcast channel deliver the same event; separate sign-outs can arrive before this tab reloads.
  private loggingOutStateKey = {};
  private onLoggingOut(payload: BroadcastEvents['logging_out']) {
    const initialAccount = getCurrentAccount();
    forgetLoadedChatPageSnapshot();
    // Load account-transition handling only when a transition occurs, after chat-list startup.
    void this.loadAccountTransitionHandlers().then(({handleLoggingOut}) => handleLoggingOut(
      this.loggingOutStateKey,
      payload,
      initialAccount,
      {
        log: this.log,
        setAuthorized: () => telegramMeWebManager.setAuthorized(false),
        terminate: () => this.invokeVoid('terminate', undefined),
        unregister: () => this.serviceWorkerRegistration?.unregister(),
        closeWorker: () => this.closeMTProtoWorker()
      }
    )).catch((error) => {
      this.log.error('failed to load account transition handlers', error);
      return this.recoverLoggingOutWithoutAccountEvents(payload, initialAccount);
    });
  }

  private onLoggedOut(
    accountNumber?: ActiveAccountNumber,
    migrateTo?: ActiveAccountNumber,
    moves?: Partial<Record<ActiveAccountNumber, ActiveAccountNumber>>
  ) {
    const currentAccount = getCurrentAccount();
    void this.loadAccountTransitionHandlers().then(({reloadLoggedOut}) => reloadLoggedOut(
      currentAccount,
      accountNumber,
      migrateTo,
      moves,
      () => this.closeMTProtoWorker()
    )).catch((error) => {
      this.log.error('failed to load account transition handlers', error);
      const {destination, shouldClear, keepHash, clearSameSlotHash} = this.getLoggedOutDestination(
        currentAccount,
        accountNumber,
        migrateTo,
        moves
      );
      this.closeMTProtoWorker();
      appNavigationController.reload(this.createLoggedOutURL(currentAccount, destination, shouldClear, keepHash, clearSameSlotHash));
    });
  }

  private loadAccountTransitionHandlers() {
    return import('./apiManagerProxyAccountEvents');
  }

  private getLoggedOutDestination(
    currentAccount: ActiveAccountNumber,
    accountNumber: ActiveAccountNumber | undefined,
    migrateTo: ActiveAccountNumber | undefined,
    moves: Partial<Record<ActiveAccountNumber, ActiveAccountNumber>> | undefined
  ) {
    let destination: ActiveAccountNumber | undefined = currentAccount;
    let shouldClear = false;
    let keepHash = false;
    let clearSameSlotHash = false;
    if(!accountNumber) {
      destination = undefined;
      shouldClear = true;
    } else if(moves?.[currentAccount]) {
      destination = moves[currentAccount];
      keepHash = true;
    } else if(currentAccount === accountNumber) {
      destination = migrateTo;
      shouldClear = !migrateTo;
      clearSameSlotHash = migrateTo === currentAccount;
    }
    return {destination, shouldClear, keepHash, clearSameSlotHash};
  }

  private createLoggedOutURL(
    currentAccount: ActiveAccountNumber,
    destination: ActiveAccountNumber | undefined,
    shouldClear: boolean,
    keepHash: boolean,
    clearSameSlotHash = false
  ) {
    let url = new URL(location.href);
    if(shouldClear) {
      url.hash = url.hash.startsWith('#~') && !isPrivateUsernameV1InviteFragment(url.hash) ? url.hash : '';
      url.search = '';
    } else if(destination !== undefined && destination !== currentAccount) {
      url = createAppURLForAccount(destination, undefined, keepHash);
    } else if(clearSameSlotHash) {
      url.hash = '';
    }
    if(isPrivateUsernameV1InviteFragment(url.hash)) url.hash = '';
    if(Modes.test) url.searchParams.set('test', '1');
    return url;
  }

  private recoverLoggingOutWithoutAccountEvents(
    payload: BroadcastEvents['logging_out'],
    initialAccount: ActiveAccountNumber
  ) {
    const eventKey = payload.eventId ? `event:${payload.eventId}` : `payload:${JSON.stringify([
      payload.accountNumber ?? null,
      payload.migrateTo ?? null,
      Object.entries(payload.moves ?? {}).sort(([a], [b]) => Number(a) - Number(b))
    ])}`;
    if(this.failedLoggingOutEventKeys.has(eventKey)) return this.failedLoggingOutPromise;
    this.failedLoggingOutEventKeys.add(eventKey);
    this.failedLoggingOutPending.push({payload, initialAccount});
    if(this.failedLoggingOutPromise) return this.failedLoggingOutPromise;

    const runCleanup = (action: () => unknown) => Promise.resolve().then(action).catch((error) => {
      this.log.error('sign-out cleanup failed', error);
    });
    const cleanup = Promise.all([
      runCleanup(() => toggleStorages(false, true)),
      Promise.race([runCleanup(() => telegramMeWebManager.setAuthorized(false)), pause(3000)]),
      runCleanup(() => webPushApiManager.unsubscribe()),
      runCleanup(() => this.invokeVoid('terminate', undefined)),
      runCleanup(() => this.serviceWorkerRegistration?.unregister())
    ]).then(() => {
      const pending = this.failedLoggingOutPending.splice(0);
      const currentAccount = pending[0]?.initialAccount ?? initialAccount;
      let destination: ActiveAccountNumber | undefined = currentAccount;
      let shouldClear = false;
      let keepHash = false;
      let clearSameSlotHash = false;
      for(const {payload: event} of pending) {
        if(event.accountNumber === undefined) {
          destination = undefined;
          shouldClear = true;
          keepHash = false;
          clearSameSlotHash = false;
        } else if(destination !== undefined && event.moves?.[destination]) {
          destination = event.moves[destination];
          keepHash = true;
          clearSameSlotHash = false;
        } else if(destination === event.accountNumber) {
          destination = event.migrateTo;
          shouldClear = !event.migrateTo;
          keepHash = false;
          clearSameSlotHash = event.migrateTo === currentAccount;
        }
      }
      this.closeMTProtoWorker();
      appNavigationController.reload(this.createLoggedOutURL(
        currentAccount,
        destination,
        shouldClear,
        keepHash,
        clearSameSlotHash
      ));
    }).finally(() => {
      this.failedLoggingOutPromise = undefined;
    });
    this.failedLoggingOutPromise = cleanup;
    return cleanup;
  }

  public onLanguageChange = (language: string) => {
    rootScope.managers.all.networkerFactory.setLanguage(language);
    rootScope.managers.appAttachMenuBotsManager.onLanguageChange();
  };

  public sendEnvironment() {
    this.log('Passing environment:', ENVIRONMENT);
    this.invoke('environment', ENVIRONMENT);
    // The worker's own location.search has no ?debug=1, so DEBUG is false there
    // in production. Mirror the page's state - debug, or logs collected from
    // Settings → Experimental - so the worker records logs too. Fire-and-forget;
    // re-applied on every (re)connect.
    this.invokeVoid('setLogBufferEnabled', isLogBufferEnabled());
  }

  public pingServiceWorkerWithIframe() {
    if(this.pingServiceWorkerPromise) {
      return this.pingServiceWorkerPromise;
    }

    const promise = this.pingServiceWorkerPromise = deferredPromise<void>();
    const iframe = document.createElement('iframe');
    iframe.hidden = true;
    const onFinish = () => {
      clearTimeout(timeout);
      setTimeout(() => { // ping once in 10 seconds
        this.pingServiceWorkerPromise = undefined;
      }, 10e3);

      iframe.removeEventListener('load', onLoad);
      iframe.removeEventListener('error', onError);
      iframe.remove();
    };
    const onLoad = () => {
      onFinish();
      promise.resolve();
    };
    const onError = () => {
      onFinish();
      promise.reject();
    };
    iframe.addEventListener('load', onLoad);
    iframe.addEventListener('error', onError);
    iframe.src = `ping/${(Math.random() * 0xFFFFFFFF | 0)}.nocache?${getActiveServerQuery()}`;
    document.body.append(iframe);

    const timeout = window.setTimeout(onError, 1500);
    return promise;
  }

  private attachServiceWorker(serviceWorker: ServiceWorker) {
    if(this.lastServiceWorker === serviceWorker) {
      this.log.warn('trying to attach same service worker');
      return Promise.resolve(true);
    }

    const pending = this.serviceWorkerAttaches.get(serviceWorker);
    if(pending) return pending;

    const promise = this.attachServiceWorkerWithIdentity(serviceWorker);
    this.serviceWorkerAttaches.set(serviceWorker, promise);
    return promise.finally(() => {
      if(this.serviceWorkerAttaches.get(serviceWorker) === promise) {
        this.serviceWorkerAttaches.delete(serviceWorker);
      }
    });
  }

  private async attachServiceWorkerWithIdentity(serviceWorker: ServiceWorker) {
    if(this.lastServiceWorker) {
      this.serviceMessagePort.detachPort(this.lastServiceWorker);
      this.lastServiceWorker = undefined;
    }

    const serverId = getActiveServerId();
    if(!this.isServiceWorkerForServer(serviceWorker, serverId)) {
      this.log.warn('refusing service worker whose script targets another server', serviceWorker.scriptURL, serverId);
      return this.rejectServiceWorkerAttachment();
    }

    const identity = await this.requestServiceWorkerHandshake(serviceWorker, 'teagram:server-handshake', serverId);

    if(!identity?.accepted || identity.serverId !== serverId || getActiveServerId() !== serverId) {
      this.log.warn('refusing service worker with a different server identity', identity?.serverId, serverId);
      return this.rejectServiceWorkerAttachment();
    }

    this.serviceWorkerServerIds.set(serviceWorker, serverId);
    const acknowledgment = await this.requestServiceWorkerHandshake(serviceWorker, 'teagram:server-handshake-ack', serverId);
    if(!acknowledgment?.accepted || acknowledgment.serverId !== serverId) {
      this.serviceWorkerServerIds.delete(serviceWorker);
      this.log.warn('service worker identity acknowledgment failed', acknowledgment?.serverId, serverId);
      return this.rejectServiceWorkerAttachment();
    }

    this.serviceMessagePort.attachSendPort(this.lastServiceWorker = serviceWorker);
    this.invokeVoid('serviceWorkerOnline', true);
    this.serviceMessagePort.invokeVoid('environment', ENVIRONMENT);
    this.serviceMessagePort.invokeVoid('setLogBufferEnabled', isLogBufferEnabled());
    this.sendPasscodeStateToServiceWorker();
  }

  /**
   * The service worker keeps the passcode state only in memory, and the browser restarts it at will -
   * so it is told again on every `hello`, with the key when this tab is unlocked
   */
  private sendPasscodeStateToServiceWorker() {
    DeferredIsUsingPasscode.isUsingPasscode().then((isUsingPasscode) => {
      const encryptionKey = isUsingPasscode ? EncryptionKeyStore.getUndeferred() : undefined;
      this.serviceMessagePort.invokeVoid('toggleUsingPasscode', encryptionKey ?
        {type: 'full', isUsingPasscode, encryptionKey} :
        {type: 'init', isUsingPasscode}
      );
    });

    return true;
  }

  private rejectServiceWorkerAttachment() {
    this.invokeVoid('serviceWorkerOnline', false);
    return false;
  }

  private isServiceWorkerForServer(serviceWorker: ServiceWorker, serverId: string) {
    try {
      return new URL(serviceWorker.scriptURL).searchParams.get('__tg_server') === serverId;
    } catch{
      return false;
    }
  }

  private waitForServiceWorkerController(serverId: string) {
    return new Promise<ServiceWorker | undefined>((resolve) => {
      const serviceWorker = navigator.serviceWorker;
      let settled = false;
      const finish = (controller?: ServiceWorker) => {
        if(settled) return;
        settled = true;
        clearTimeout(timer);
        serviceWorker.removeEventListener('controllerchange', onControllerChange);
        resolve(controller);
      };
      const onControllerChange = () => {
        const controller = serviceWorker.controller;
        if(controller && this.isServiceWorkerForServer(controller, serverId)) finish(controller);
      };
      const timer = window.setTimeout(() => finish(), 5000);
      serviceWorker.addEventListener('controllerchange', onControllerChange);
      onControllerChange();
    });
  }

  private requestServiceWorkerHandshake(
    serviceWorker: ServiceWorker,
    type: 'teagram:server-handshake' | 'teagram:server-handshake-ack',
    serverId: string
  ) {
    return new Promise<{serverId: string, accepted: boolean}>((resolve) => {
      let channel: MessageChannel;
      try {
        channel = new MessageChannel();
      } catch{
        resolve(undefined);
        return;
      }

      let settled = false;
      const finish = (result?: {serverId: string, accepted: boolean}) => {
        if(settled) return;
        settled = true;
        clearTimeout(timeout);
        channel.port1.close();
        resolve(result);
      };
      const timeout = window.setTimeout(() => finish(), 5000);
      channel.port1.addEventListener('message', (event) => {
        const result = event.data;
        if(typeof result?.serverId === 'string' && typeof result?.accepted === 'boolean') {
          finish(result);
        } else {
          finish();
        }
      }, {once: true});
      channel.port1.start();
      try {
        serviceWorker.postMessage({type, serverId}, [channel.port2]);
      } catch{
        finish();
      }
    });
  }

  public isServiceWorkerOnline() {
    return !!this.lastServiceWorker && navigator.serviceWorker.controller === this.lastServiceWorker;
  }

  public isDocumentStreamingAvailable(doc: {supportsStreaming?: boolean}) {
    return !!doc.supportsStreaming && this.isServiceWorkerOnline();
  }

  private _registerServiceWorker() {
    // if(import.meta.env.DEV && IS_SAFARI) {
    //   return;
    // }

    this.rejectServiceWorkerAttachment();
    let receivedV1InviteDuringRecovery = Boolean((window as any).__teagramPrivateUsernameInvitePending);
    let waitingForRecoveryNavigationCheck = false;
    const hasPendingV1Invite = () => receivedV1InviteDuringRecovery ||
      Boolean((window as any).__teagramPrivateUsernameInvitePending);
    const unsubscribeFromV1Invites = subscribeToPrivateUsernameV1InviteFragment(() => {
      receivedV1InviteDuringRecovery = true;
    });
    navigator.serviceWorker.register(
      // * doesn't work
      // new URL('../../../sw.ts', import.meta.url),
      // '../../../sw',
      withRuntimeMtprotoTarget(ServiceWorkerURL),
      {type: 'module', scope: './'}
    ).then(async(registration) => {
      if(TEST_NO_STREAMING) {
        throw 1;
      }

      this.log('SW registered', registration);
      this.serviceWorkerRegistration = registration;

      const url = new URL(window.location.href);
      const FIX_KEY = 'swfix';
      const swfix = +url.searchParams.get(FIX_KEY) || 0;
      const serverId = getActiveServerId();
      let activeController = navigator.serviceWorker.controller;
      if(registration.active && (!activeController || !this.isServiceWorkerForServer(activeController, serverId))) {
        activeController = await this.waitForServiceWorkerController(serverId);
      }

      if(registration.active && !activeController) {
        this.log.warn('service worker is active but this page is not controlled');
        if(hasPendingV1Invite()) {
          this.log.warn('skipping controller recovery while a v1 invite is pending');
          return;
        }

        if(swfix >= 3) {
          throw new Error('no controller');
        }

        // ! doubtful fix for hard refresh
        return registration.unregister().then(() => {
          if(hasPendingV1Invite()) {
            this.log.warn('skipping controller recovery while a v1 invite is pending');
            return;
          }

          url.searchParams.set(FIX_KEY, '' + (swfix + 1));
          appNavigationController.navigateToUrl(url.toString(), () => {
            const invitePending = hasPendingV1Invite();
            waitingForRecoveryNavigationCheck = false;
            unsubscribeFromV1Invites();
            if(invitePending) {
              this.log.warn('skipping controller recovery while a v1 invite is pending');
              return false;
            }
            return true;
          });
          waitingForRecoveryNavigationCheck = true;
        });
      }

      if(swfix) {
        url.searchParams.delete(FIX_KEY);
        history.pushState(undefined, '', url);
      }

      const sw = registration.installing || registration.waiting || registration.active;
      sw.addEventListener('statechange', (e) => {
        this.log('SW statechange', e);
      });

      const controller = navigator.serviceWorker.controller;
      if(controller) {
        void this.attachServiceWorker(controller).then((attached) => {
          if(attached && import.meta.env.VITE_MTPROTO_SW) this.onWorkerFirstMessage(controller);
        });
      }
    }).catch((err) => {
      this.log.error('SW registration failed!', err);

      if(isPrivateMtprotoTarget()) {
        this.handleMtprotoWorkerFailure(err);
      } else {
        this.invokeVoid('serviceWorkerOnline', false);
      }
    }).finally(() => {
      if(!waitingForRecoveryNavigationCheck) unsubscribeFromV1Invites();
    });
  }

  private registerServiceWorker() {
    if(!('serviceWorker' in navigator)) return;

    if(Modes.noServiceWorker) {
      if(!shouldUnregisterServiceWorkersForMode(Modes.noServiceWorker, Modes.crossServerProfile)) return;

      navigator.serviceWorker.getRegistrations().then(regs => {
        for(const reg of regs) {
          reg.unregister().then((success) => {
            success &&
              window.location.reload();
          });
        }
      });

      return;
    }

    this.serviceMessagePort = webPushApiManager.serviceMessagePort = new ServiceMessagePort<true>();

    // this.addMultipleEventsListeners({
    //   hello: () => {
    //     // this.serviceMessagePort.invokeVoid('port', undefined);
    //   }
    // });

    // ! I hate webpack - it won't load it by using worker.register, only navigator.serviceWorker will do it.
    const worker = navigator.serviceWorker;
    worker.addEventListener('message', (event) => {
      const data = event.data;
      const serviceWorker = event.source as ServiceWorker | null;
      if(data?.type === 'teagram:server-handshake-request') {
        event.stopImmediatePropagation();
        const port = event.ports[0];
        if(!port) return;

        const serverId = getActiveServerId();
        const accepted = !!serviceWorker && data.serverId === serverId &&
          this.isServiceWorkerForServer(serviceWorker, serverId);
        if(accepted) this.serviceWorkerServerIds.set(serviceWorker, serverId);
        port.postMessage({serverId, accepted});
        port.close();
        return;
      }

      if(!serviceWorker || this.serviceWorkerServerIds.get(serviceWorker) !== getActiveServerId()) {
        event.stopImmediatePropagation();
        event.ports.forEach((port) => port.close());
      }
    }, {capture: true});
    this._registerServiceWorker();

    // worker.startMessages();

    worker.addEventListener('controllerchange', () => {
      this.log.warn('controllerchange');

      const controller = worker.controller;
      if(!controller) return;
      void this.attachServiceWorker(controller);

      controller.addEventListener('error', (e) => {
        this.log.error('controller error:', e);
      });
    });

    if(import.meta.env.VITE_MTPROTO_SW) {
      this.attachListenPort(worker);
    } else {
      this.serviceMessagePort.attachListenPort(worker);
      this.serviceMessagePort.addMultipleEventsListeners({
        port: (payload, source, event) => {
          this.log.warn('got service worker port');
          this.invokeVoid('serviceWorkerPort', undefined, undefined, [event.ports[0]]);
        },

        serviceCryptoPort: (_, __, event) => {
          cryptoMessagePort.sendToOnePort(event.ports[0]);
        },

        hello: (payload, source) => {
          if(payload?.serverId !== getActiveServerId()) return;
          this.log('got hello from service worker');
          this.serviceMessagePort.resendLockTask(source);
          this.serviceMessagePort.invokeVoid('environment', ENVIRONMENT, source);
          this.serviceMessagePort.invokeVoid('tabAccount', getCurrentAccount());
          this.sendPasscodeStateToServiceWorker();
        },

        share: (payload) => {
          this.log('will try to share something');
          this.share = payload;
        },

        clearCacheStoragesByNames: async(payload) => {
          await this.clearCacheStoragesByNames(payload);
        }
      });
    }

    worker.addEventListener('messageerror', (e) => {
      this.log.error('SW messageerror:', e);
    });
  }

  public async registerThreadedWorker({
    type,
    workerUrl,
    superMessagePort
  }: {
    type: ThreadedWorkerType,
    workerUrl: () => string | URL,
    superMessagePort: SuperMessagePort<ThreadedWorkerEvents, ThreadedWorkerEvents, any>
  }) {
    const get = (url: string) => {
      return fetch(url).then((response) => response.text()).then((text) => {
        const pathnameSplitted = location.pathname.split('/');
        pathnameSplitted[pathnameSplitted.length - 1] = '';
        const pre = location.origin + pathnameSplitted.join('/');
        text = rewritePrivateWorkerImports(text, pre);

        const blob = new Blob([text], {type: 'application/javascript'});
        return blob;
      });
    };

    const originalUrl = makeWorkerURL(workerUrl()).toString();
    // Safari silently wedges a {type:'module'} SharedWorker used for lottie sticker decoding:
    // frames never arrive, no error is thrown, and every sticker canvas stays blank (never appended).
    // Keep MTProto/crypto on the shared worker, but hand the lottie pool per-tab dedicated Workers.
    const constructor = IS_SHARED_WORKER_SUPPORTED && !(IS_SAFARI && type === 'lottie') ? SharedWorker : Worker;
    const workers: Array<SharedWorker | Worker> = [];
    const createWorker = (url: string) => {
      const worker = new constructor(url, {type: 'module'});
      workers.push(worker);
      return this.attachWorkerToPort(worker, superMessagePort, type);
    };
    let bufferedPorts: MessagePort[] | undefined = [];
    const forwardPort = (port: MessagePort) => this.invokeVoid(
      'threadedPort',
      type,
      undefined,
      [port]
    );
    const tabLocalPorts = new Set<MessageEventSource>();
    const pendingPorts: Array<{source: MessageEventSource, port: MessagePort}> = [];
    const forwardPortWhenReady = (source: MessageEventSource, port: MessagePort) => {
      if(bufferedPorts) {
        pendingPorts.push({source, port});
      } else if(tabLocalPorts.has(source)) {
        port.close();
      } else {
        forwardPort(port);
      }
    };
    const onPort = (_payload: void, source: MessageEventSource, event: MessageEvent) => {
      const port = event.ports[0];
      if(!port) return;
      forwardPortWhenReady(source, port);
    };

    try {
      superMessagePort.addEventListener('port', onPort);
      createWorker(originalUrl);

      const blob = await get(originalUrl);
      const urls = await this.invoke('createProxyWorkerURLs', {originalUrl, blob, type});
      // The private CSP has no `blob:` in connect-src, so probing a pool URL with fetch would be
      // blocked and reported as a violation on every load. The private pool uses the minted URLs as is.
      const usableUrls = isPrivateMtprotoTarget() ? urls.slice(1) : await Promise.all(
        urls.slice(1).map((url) => usableWorkerURL(
          url,
          blob,
          () => this.log.warn(type, 'threaded worker URL is not loadable in this tab, using a local one')
        ))
      );
      usableUrls.forEach((url, index) => {
        const port = createWorker(url);
        if(url !== urls[index + 1]) tabLocalPorts.add(port);
      });

      if(DEBUG) {
        console.log('Workers URLs', type, [originalUrl, ...usableUrls]);
      }

      pendingPorts.forEach(({source, port}) => {
        if(tabLocalPorts.has(source)) port.close();
        else forwardPort(port);
      });
      bufferedPorts = undefined;
    } catch(error) {
      superMessagePort.removeEventListener('port', onPort);
      pendingPorts.forEach(({port}) => port.close());
      bufferedPorts = undefined;
      workers.forEach((worker) => {
        superMessagePort.detachPort((worker as SharedWorker).port || worker as any);
        (worker as Worker).terminate?.();
      });
      throw error;
    }
  }

  private async registerCryptoWorker() {
    if(Modes.noWorker) {
      // Import the registry side; it adds an `invoke` listener on the shared
      // cryptoMessagePort singleton. CryptoMessagePort.invokeCryptoNew detects
      // a same-realm listener and short-circuits directly into it, so no port
      // bridge is needed.
      await import('./crypto/crypto.worker');
      return;
    }

    await this.registerThreadedWorker({
      type: 'crypto',
      workerUrl: () => CryptoWorkerURL,
      superMessagePort: cryptoMessagePort
    });
  }

  private async registerWorker() {
    if(import.meta.env.VITE_MTPROTO_SW) {
      return;
    }

    if(Modes.noWorker) {
      // Loop both ends of a MessageChannel back into the same realm so the
      // worker module's listeners run in the main thread under the same call
      // stack as the proxy. start-preview / dev only — multi-tab dedup is lost.
      const channel = new MessageChannel();
      this.closeMTProtoWorker = () => {
        channel.port1.close();
        channel.port2.close();
      };

      const mod = await import('./mainWorker/index.worker');
      const ready = waitForMtprotoWorkerReady(channel.port1 as any);
      mod.connectInProcessTab(channel.port2);
      await ready;
      this.onWorkerFirstMessage(channel.port1);
      return;
    }

    // Importing the worker URL keeps this entrypoint inside Vite's worker pipeline;
    // constructing a URL dynamically here would emit the source .ts file unchanged.
    const workerUrl = withRuntimeMtprotoTarget(makeWorkerURL(MainWorkerURL));
    workerUrl.searchParams.set(THREADED_WORKER_PROTOCOL_QUERY_PARAM, THREADED_WORKER_PROTOCOL_VERSION + '');
    let privateWorkerUrl: string | undefined;
    try {
      // The private CSP is a document policy. A same-origin worker script does
      // not inherit the document policy container, so load the MTProto source
      // into a blob URL that does inherit it before constructing the worker.
      if(isPrivateMtprotoTarget()) {
        privateWorkerUrl = await createPrivateWorkerBlobURL(workerUrl, getActiveServerId(), getMtprotoTarget());
      }

      const workerSourceUrl = privateWorkerUrl || workerUrl;
      let worker: SharedWorker | Worker;
      if(IS_SHARED_WORKER_SUPPORTED) {
        worker = new SharedWorker(
          workerSourceUrl,
          {type: 'module'}
        );
        this.closeMTProtoWorker = () => (worker as SharedWorker).port.close();
      } else {
        worker = new Worker(
          workerSourceUrl,
          {type: 'module'}
        );
        this.closeMTProtoWorker = () => (worker as Worker).terminate();
      }

      if(privateWorkerUrl) {
        const closeWorker = this.closeMTProtoWorker;
        this.closeMTProtoWorker = () => {
          closeWorker();
          URL.revokeObjectURL(privateWorkerUrl);
          privateWorkerUrl = undefined;
        };
      }

      await waitForMtprotoWorkerReady(worker as any);
      this.onWorkerFirstMessage(worker);
    } catch(error) {
      this.closeMTProtoWorker();
      if(privateWorkerUrl) {
        URL.revokeObjectURL(privateWorkerUrl);
        privateWorkerUrl = undefined;
      }
      throw error;
    }
  }

  private handleMtprotoWorkerFailure(error: unknown) {
    this.log.error('failed to register MTProto worker', error);

    if(!isPrivateMtprotoTarget()) {
      return;
    }

    if(this.mtprotoWorkerFailure) {
      return;
    }

    this.mtprotoWorkerFailure = this.failClosed(error);
    this.closeMTProtoWorker();
    toast('Private MTProto worker failed to start. Reload the page to try again.', undefined, 10000);
  }

  private attachWorkerToPort(
    worker: SharedWorker | Worker,
    messagePort: SuperMessagePort<any, any, any>,
    type: string
  ) {
    const port: MessagePort = (worker as SharedWorker).port || worker as any;
    messagePort.attachPort(port);

    worker.addEventListener('error', (err) => {
      this.log.error(type, 'worker error', err);
      if(isPrivateMtprotoTarget()) {
        this.handleMtprotoWorkerFailure(err);
      }
    });
    worker.addEventListener('messageerror', (err) => {
      this.log.error(type, 'worker message error', err);
      if(isPrivateMtprotoTarget()) {
        this.handleMtprotoWorkerFailure(err);
      }
    });

    return port;
  }

  private onWorkerFirstMessage(worker: any) {
    this.log('set webWorker');

    // this.worker = worker;
    if(import.meta.env.VITE_MTPROTO_SW) {
      this.attachSendPort(worker);
      worker.addEventListener?.('error', (err: ErrorEvent) => {
        this.log.error('mtproto worker error', err);
        if(isPrivateMtprotoTarget()) this.handleMtprotoWorkerFailure(err);
      });
      worker.addEventListener?.('messageerror', (err: MessageEvent) => {
        this.log.error('mtproto worker message error', err);
        if(isPrivateMtprotoTarget()) this.handleMtprotoWorkerFailure(err);
      });
    } else {
      this.attachWorkerToPort(worker, this, 'mtproto');
    }
  }

  public async loadAllStates() {
    const accountNumber = getCurrentAccount();
    const snapshotLoadPromise = DeferredIsUsingPasscode.isUsingPasscode()
      .then((enabled) => !enabled && recoverPasscodeSnapshots())
      .then(() => getChatPageKey(accountNumber))
      .then((key) => AccountController.withAccountWriteLock(accountNumber, () => loadChatPageSnapshot(key)))
      .catch((error) => {
        forgetLoadedChatPageSnapshot();
        this.log.error('failed to load chat page snapshot', error);
      });
    const loadedStates = await loadStateForAllAccountsOnce();
    this.dispatchUserAuth();

    await snapshotLoadPromise;

    const stateForThisAccount = loadedStates[accountNumber];
    this.chatPageKey = stateForThisAccount.resetStorages.size ? undefined : stateForThisAccount.snapshotOwner;
    if(stateForThisAccount.resetStorages.size) forgetLoadedChatPageSnapshot();
    this.newVersion = stateForThisAccount.newVersion;
    this.oldVersion = stateForThisAccount.oldVersion;
    this.mirrors['state'] = stateForThisAccount.state;
    setAppStateSilent(stateForThisAccount.state);
    setAppSettingsSilent(stateForThisAccount.common.settings);

    return loadedStates;
  }

  private chatPageKey?: ChatPageKey;

  public readChatPageSnapshot(key: ChatPageKey = this.chatPageKey) {
    return key && readChatPageSnapshot(key);
  }

  private async dispatchUserAuth(single?: boolean, accountData?: Awaited<ReturnType<typeof AccountController.get>>) {
    accountData ??= await AccountController.get(getCurrentAccount());
    // * a Web A account of the test servers is not this tab's identity: the state loader reads it as signed out
    if(AccountController.isSignedIn(accountData)) {
      rootScope[single ? 'dispatchEventSingle' : 'dispatchEvent']('user_auth', {
        dcID: accountData.dcId || 0,
        date: accountData.date || (Date.now() / 1000 | 0),
        id: accountData.userId.toPeerId(false)
      });
    }
  }

  /**
   * Moves this tab's mirrors to another signed-in account: whatever the previous one left is dropped,
   * the worker sends the new one's snapshots, and its state replaces the old one's.
   * The UI of the previous account must be gone by now.
   */
  public async switchAccount(accountNumber: ActiveAccountNumber) {
    const {switchAccount} = await import('./apiManagerProxyAccountEvents');
    return switchAccount(this as unknown as AccountSwitchHost, accountNumber);
  }

  private resetAccountMirrors() {
    const {avatars} = this.mirrors;
    for(const peerId in avatars) {
      const sizes = avatars[peerId];
      for(const size in sizes) {
        const url = sizes[size as keyof typeof sizes];
        typeof(url) === 'string' && forgetLoadedURL(url);
      }
    }

    // * thumbs and stickerThumbs are left to the snapshot: it reconciles them in full
    this.mirrors.avatars = {};
    this.mirrors.messages = {};
    this.mirrors.groupedMessages = {};
    this.mirrors.peers = {};
    this.mirrors.availableReactions = undefined;
    this.appConfig = undefined;
    resetPeers();
    _iterateHistoryStorages((key, value) => {
      this.clearHistoryStorage(key, value, true);
    });
  }

  public hasTabOpenFor(accountNumber: ActiveAccountNumber) {
    return !!this.allTabStates.find((tab) => tab.accountNumber === accountNumber);
  }

  public getOpenTabsCount() {
    return this.allTabStates.length;
  }

  public sendAllStates(loadedStates: Awaited<ReturnType<ApiManagerProxy['loadAllStates']>>) {
    const promises: Promise<any>[] = [];
    for(let i = 1; i <= 4; i++) {
      const state = loadedStates[i as ActiveAccountNumber];
      const promise = this.invoke('state', {
        ...state,
        accountNumber: i as ActiveAccountNumber
      });

      promises.push(promise);
    }

    return Promise.all(promises).then((results) => {
      this.hasSentAllStates = true;
      return results;
    });
  }

  public invokeCrypto<Method extends keyof CryptoMethods>(method: Method, ...args: Parameters<CryptoMethods[typeof method]>) {
    if(!import.meta.env.VITE_MTPROTO_WORKER) {
      return;
    }

    return cryptoMessagePort.invokeCrypto(method, ...args);
  }

  public async toggleStorages(enabled: boolean, clearWrite: boolean) {
    await toggleStorages(enabled, clearWrite);
    this.invoke('toggleStorages', {enabled, clearWrite});
    this.serviceMessagePort?.invokeVoid('toggleStorages', {enabled, clearWrite});
  }

  public async getMirror<T extends keyof Mirrors>(name: T) {
    const mirror = this.mirrors[name];
    return mirror;
  }

  public addSharedObjectURLUpdateListener(listener: (update: SharedObjectURLUpdate) => void) {
    this.sharedObjectURLUpdateListeners.add(listener);
    return () => this.sharedObjectURLUpdateListeners.delete(listener);
  }

  public getState() {
    return this.getMirror('state');
  }

  public getAllTabStates() {
    return [...this.allTabStates];
  }

  public getCacheContext(
    media: ThumbStorageMedia,
    thumbSize: string = THUMB_TYPE_FULL,
    key = getThumbKey(media)
  ) {
    const context = this.mirrors.thumbs[key]?.[thumbSize] || generateEmptyThumb(thumbSize);
    const route = context.url?.split('/')[0];
    if(
      !this.isServiceWorkerOnline() &&
      media._ === 'document' &&
      (route === 'stream' || route === 'hls' || route === 'hls_stream')
    ) {
      return {
        ...context,
        url: undefined
      };
    }

    return context;
  }

  public getStickerCachedThumb(docId: DocId, toneIndex: string | number) {
    const key = getStickerThumbKey(docId, toneIndex);
    return this.mirrors.stickerThumbs[key];
  }

  public getAvailableReactions() {
    return this.mirrors.availableReactions ||= rootScope.managers.appReactionsManager.getAvailableReactions();
  }

  public getReaction(reaction: string) {
    return callbackify(this.getAvailableReactions(), (availableReactions) => {
      return availableReactions.find((availableReaction) => availableReaction.reaction === reaction);
    });
  }

  public getMessageFromStorage(key: MessagesStorageKey, mid: number) {
    // * use global storage instead
    if(key.endsWith('history') && isLegacyMessageId(mid)) {
      key = this.getGlobalHistoryMessagesStorage();
    }

    const cache = this.mirrors.messages[key];
    return cache?.[mid];
  }

  public getGroupsFirstMessage(message: Message.message) {
    if(!message?.grouped_id) return message;

    const storage = this.mirrors.groupedMessages[message.grouped_id];
    let minMid = Number.MAX_SAFE_INTEGER;
    for(const [mid, message] of storage) {
      if(message.mid < minMid) {
        minMid = message.mid;
      }
    }

    return storage.get(minMid);
  }

  public getMidsByGroupedId(groupedId: string, sort: 'asc' | 'desc' = 'asc') {
    return getObjectKeysAndSort(this.mirrors.groupedMessages[groupedId], sort);
  }

  public getMessagesByGroupedId(groupedId: string) {
    const mids = this.getMidsByGroupedId(groupedId, 'asc');
    const storage = this.mirrors.groupedMessages[groupedId];
    // return mids.map((mid) => this.getMessageFromStorage(storage, mid) as Message.message);
    return mids.map((mid) => storage.get(mid) as Message.message);
  }

  public getHistoryMessagesStorage(peerId: PeerId): MessagesStorageKey {
    return `${peerId}_history`;
  }

  public getLogsMessagesStorage(peerId: PeerId): MessagesStorageKey {
    return `${peerId}_logs`;
  }

  public getGlobalHistoryMessagesStorage(): MessagesStorageKey {
    return this.getHistoryMessagesStorage(NULL_PEER_ID);
  }

  public getMessageById(messageId: number) {
    if(isLegacyMessageId(messageId)) {
      return this.getMessageFromStorage(this.getGlobalHistoryMessagesStorage(), messageId);
    }
  }

  public getMessageByPeer(peerId: PeerId, messageId: number) {
    if(!peerId) {
      return this.getMessageById(messageId);
    }

    return (
      this.getMessageFromStorage(this.getHistoryMessagesStorage(peerId), messageId) ||
      this.getMessageFromStorage(this.getLogsMessagesStorage(peerId), messageId)
    );
  }

  public getPeerForAccount(peerId: PeerId, accountNumber: ActiveAccountNumber) {
    const managers = createProxiedManagersForAccount(accountNumber);
    return managers.appPeersManager.getPeer(peerId);
  }

  public getPeer(peerId: PeerId) {
    return this.mirrors.peers[peerId];
  }

  public getUser(userId: UserId) {
    return this.mirrors.peers[userId.toPeerId(false)] as User.user;
  }

  public getChat(chatId: ChatId) {
    return this.mirrors.peers[chatId.toPeerId(true)] as Exclude<Chat, Chat.chatEmpty>;
  }

  public getCommunityFull(communityId: ChatId) {
    return this.mirrors.communityFull[communityId];
  }

  public getCommunityDialog(communityId: ChatId) {
    return this.mirrors.communityDialogs[communityId];
  }

  public getCommunityPeerLinkRequests(communityId: ChatId) {
    return this.mirrors.communityPeerLinkRequests[communityId];
  }

  public isForum(peerId: PeerId) {
    const peer = this.getPeer(peerId);
    return !!(peer as Chat.channel)?.pFlags?.forum;
  }

  public isBotforum(peerId: PeerId) {
    const peer = this.getPeer(peerId);
    return !!(peer as User.user)?.pFlags?.bot_forum_view;
  }

  public isMonoforum(peerId: PeerId) {
    const peer = this.getPeer(peerId);
    return !!(peer as Chat.channel)?.pFlags?.monoforum;
  }

  public canManageBotforumTopics(peerId: PeerId) {
    const peer = this.getPeer(peerId);
    return !!(peer as User.user)?.pFlags?.bot_forum_can_manage_topics;
  }

  public isAvatarCached(peerId: PeerId, size?: PeerPhotoSize) {
    const saved = this.mirrors.avatars[peerId];
    if(size === undefined) {
      return !!saved;
    }

    return !!(saved && saved[size] && !(saved[size] instanceof Promise));
  }

  public loadAvatar(peerId: PeerId, photo: UserProfilePhoto.userProfilePhoto | ChatPhoto.chatPhoto, size: PeerPhotoSize, accountNumber?: ActiveAccountNumber) {
    const otherAccountManagers = getOtherAccountManagers(accountNumber);
    if(otherAccountManagers) {
      return otherAccountManagers.appAvatarsManager.loadAvatar(peerId, photo, size);
    }

    const saved = this.mirrors.avatars[peerId] ??= {};
    if(saved[size]) {
      return saved[size];
    }

    // * one asked for an account by name - a call's, which outlives a switch - goes through that account's own
    // * managers: what comes back once the tab is on another account still reaches whoever asked
    const managers = accountNumber ? getAccountManagers(accountNumber) : bindManagersToSession(rootScope.managers);
    const promise = saved[size] = managers.appAvatarsManager.loadAvatar(peerId, photo, size);
    // Don't permanently cache a failed load — allow a retry: any rejection
    // (e.g. FILE_ID_INVALID for a stale photo_id), or a video load that
    // resolved to nothing.
    // (Successful loads overwrite this entry with the URL via the 'mirror' message.)
    const isVideo = size === 'photo_video' || size === 'photo_video_full';
    Promise.resolve(promise).then(
      (url) => { if(isVideo && !url && saved[size] === promise) delete saved[size]; },
      () => { if(saved[size] === promise) delete saved[size]; }
    );
    return promise;
  }

  public getAppConfig(overwrite?: boolean) {
    if(overwrite) {
      this.appConfig = undefined;
    }

    if(!this.appConfig) {
      const promise = rootScope.managers.apiManager.getAppConfig().then((appConfig) => {
        if(this.appConfig === promise) {
          this.appConfig = appConfig;
        }

        return appConfig;
      });

      return this.appConfig = promise;
    }

    return this.appConfig;
  }

  public isPremiumFeaturesHidden(): MaybePromise<boolean> {
    return callbackify(this.isPremiumPurchaseBlocked(), (isPremiumPurchaseBlocked) => {
      return isPremiumPurchaseBlocked && !rootScope.premium;
    });
  }

  public isPremiumPurchaseBlocked(): MaybePromise<boolean> {
    return callbackify(this.getAppConfig(), (appConfig) => {
      return !!appConfig.premium_purchase_blocked;
    });
  }

  public async hasSomeonePremium() {
    let hasSomeonePremium = false;
    for(const accountNumber of await AccountController.getAccountNumbers()) {
      const managers = createProxiedManagersForAccount(accountNumber);
      hasSomeonePremium ||= await managers.rootScope.getPremium();
      if(hasSomeonePremium) break;
    }

    return hasSomeonePremium;
  }

  public updateTabState<T extends keyof TabState>(key: T, value: TabState[T]) {
    this.tabState[key] = value;
    this.invokeVoid('tabState', this.tabState);
  }

  public updateTabStateIdle(idle: boolean) {
    this.updateTabState('idleStartTime', idle ? Date.now() : 0);
  }

  public getTabState() {
    return this.tabState;
  }

  private onMirrorTask = (payload: MirrorTaskPayload) => {
    const {name, key, value, accountNumber} = payload;
    if(payload.previousUrl) {
      forgetLoadedURL(payload.previousUrl);
    }
    payload.previousUrls?.forEach(forgetLoadedURL);

    const isSettingsUpdate = name === 'state' && key === 'settings';
    if(!isSettingsUpdate && accountNumber !== getCurrentAccount()) {
      payload.events?.forEach(({name, args}) => {
        if(commonEventNames.has(name as keyof BroadcastEvents)) rootScope.dispatchEventSingle(name as any, ...args);
      });
      return;
    }

    const traceMirror = (import.meta.env.VITE_PERF_TRACE === '1' || import.meta.env.VITE_PERF_RECONCILE_TRACE === '1') &&
      payload.trace === 'cachedChannelDialogsReconcile' &&
      typeof payload.traceId === 'string';
    const perf = traceMirror ? (globalThis as any).__teagramPerf : undefined;
    const startedAt = perf ? performance.now() : 0;
    try {
      if(payload.traceOnly) return;

      const newActiveChannelId = name === 'peers' && key ?
        getNewActiveChannelMirrorChatId(this.mirrors.peers[key.toPeerId()], value) :
        undefined;
      const result = this.processMirrorTaskMap[name]?.(payload);
      if(result === false) {
        return;
      }

      if(!payload.hasOwnProperty('key')) {
        this.mirrors[name] = value;
        return;
      }

      const mirror = this.mirrors[name] ??= {} as any;
      setDeepProperty(mirror, key, value, true);

      if(newActiveChannelId !== undefined) {
        rootScope.dispatchEvent('chat_update', newActiveChannelId);
      }
    } finally {
      if(perf) {
        const elapsedMs = performance.now() - startedAt;
        const traceId = payload.traceId!;
        const mainThreadTimes = perf.cachedDialogsReconcileMainThreadMsByTraceId as Record<string, number>;
        let storedTimes: Record<string, number> = {};
        try {
          storedTimes = JSON.parse(window.sessionStorage.getItem('teagram-perf-cached-dialog-reconcile-main-thread-ms') || '{}');
        } catch(err) {
          this.log.error('cached dialog reconcile trace storage read failed', err);
        }
        const total = Math.max(mainThreadTimes[traceId] || 0, storedTimes[traceId] || 0) + elapsedMs;
        // Each mirror task keeps its interval so a long task can be attributed to the walk by overlap.
        (perf.cachedDialogsReconcileMirrorTasks ??= []).push({traceId, startedAtMs: startedAt, durationMs: elapsedMs});
        mainThreadTimes[traceId] = total;
        storedTimes[traceId] = total;
        try {
          window.sessionStorage.setItem('teagram-perf-cached-dialog-reconcile-main-thread-ms', JSON.stringify(storedTimes));
        } catch(err) {
          this.log.error('cached dialog reconcile trace storage write failed', err);
        }
        const phase = payload.reconcilePhase;
        if(phase?.traceId && phase.durationMs !== null && Number.isFinite(phase.durationMs)) {
          const phaseStorageKey = 'teagram-perf-cached-dialog-reconcile-phases';
          let storedPhases: Record<string, PerformancePhase> = {};
          try {
            const parsed = JSON.parse(window.sessionStorage.getItem(phaseStorageKey) || '{}');
            if(parsed && typeof parsed === 'object' && !Array.isArray(parsed)) storedPhases = parsed;
          } catch(err) {
            this.log.error('cached dialog reconcile phase storage read failed', err);
          }
          storedPhases[phase.traceId] = phase;
          const traceIds = Object.keys(storedPhases);
          if(traceIds.length > 100) {
            traceIds.slice(0, traceIds.length - 100).forEach((oldTraceId) => delete storedPhases[oldTraceId]);
          }
          try {
            window.sessionStorage.setItem(phaseStorageKey, JSON.stringify(storedPhases));
          } catch(err) {
            this.log.error('cached dialog reconcile phase storage write failed', err);
          }
        }
      }
    }
  };

  public async setInterval(callback: () => void, ms: number) {
    const intervalId = await this.invoke('setInterval', ms);
    this.intervals.set(intervalId, callback);
    return intervalId;
  }

  public async clearInterval(intervalId: number) {
    this.intervals.delete(intervalId);
    await this.invoke('clearInterval', intervalId);
  }

  private createSingleManagerProxy<T>(name: string): ModifyFunctionsToAsync<T> {
    const proxy = new Proxy({}, {
      get: (target, p, receiver) => {
        return (...args: any[]) => {
          const promise = apiManagerProxy.invoke('singleManager', {
            name,
            method: p as string,
            args
          });

          return promise;
        };
      }
    });

    return proxy as any;
  }

  public lock() {
    this.reloadEveryTab();
  }

  /**
   * Every tab of the site starts again. The worker they share goes first, so none of them comes back to it: the
   * next one starts with what has changed. `dropFlags` leave every tab's URL; `url` is where this tab goes, when its
   * own query string changes more than that
   */
  public reloadEveryTab(dropFlags: string[] = [], url?: URL) {
    this.invokeVoid('terminate', undefined);
    this.mainBroadcastChannel.emit('reload', dropFlags.length ? {dropFlags} : undefined);
    appNavigationController.reload(url ?? getURLWithoutFlags(dropFlags));
  }

  public async clearCacheStoragesByNames(names: CacheStorageDbName[]) {
    await this.cacheStorageThreadedControls.clearCacheStoragesByNames(names);
  }
}

interface ApiManagerProxy extends MTProtoMessagePort<true> {}

const apiManagerProxy = new ApiManagerProxy();
MOUNT_CLASS_TO.apiManagerProxy = apiManagerProxy;
export default apiManagerProxy;
