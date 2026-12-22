/*
 * Originally from:
 * https://github.com/zhukov/webogram
 * Copyright (C) 2014 Igor Zhukov <igor.beatle@gmail.com>
 * https://github.com/zhukov/webogram/blob/master/LICENSE
 */

import type {ActiveAccountNumber} from '@lib/accounts/types';
import type {PushKeyId} from '@appManagers/pushSingleManager';
import {Database} from '@config/databases';
import {CommonDatabase, getCommonDatabaseState} from '@config/databases/state';
import {NOTIFICATION_BADGE_PATH, NOTIFICATION_ICON_PATH} from '@config/notifications';
import {IS_FIREFOX} from '@environment/userAgent';
import deepEqual from '@helpers/object/deepEqual';
import IDBStorage from '@lib/files/idb';
import {log, serviceMessagePort} from '@lib/serviceWorker/index.service';
import {ServicePushPingTaskPayload} from '@lib/serviceWorker/serviceMessagePort';
import {CURRENT_ACCOUNT_QUERY_PARAM} from '@lib/accounts/constants';
import getClientAccount, {getClientUserId} from '@lib/serviceWorker/clientAccounts';
import {connectedServerIds} from '@lib/serviceWorker/connectedServers';
import {getPingClient} from '@lib/serviceWorker/pingClients';
import {getActiveServerId} from '@config/serverContext';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import EncryptionKeyStore from '@lib/passcode/keyStore';
import pause from '@helpers/schedulers/pause';
import {getWindowClients} from '@helpers/context';
import getLoginCodeEntity from '@appManagers/utils/messages/getLoginCodeEntity';
import encodeSpoiler from '@lib/richTextProcessor/encodeSpoiler';

const ctx = self as any as ServiceWorkerGlobalScope;
const defaultBaseUrl = location.protocol + '//' + location.hostname + location.pathname.split('/').slice(0, -1).join('/') + '/';
let localNotificationsAvailable = true;

export type EncryptedPushNotificationObject = {
  p: string | false
};

export type PushNotificationObject = {
  loc_key: string,
  loc_args: string[],
  // user_id: number, // should be number
  custom: {
    channel_id?: string, // should be number
    chat_id?: string, // should be number
    from_id?: string, // should be number
    msg_id: string,
    story_id?: string, // should be number; set for story notifications
    peerId?: string, // should be number
    silent?: string // can be '1'
  },
  sound?: string,
  random_id: number,
  badge?: string, // should be number
  description: string,
  mute: string, // should be number
  title: string,
  message?: string,
  user_id?: number // receiver user id
} & { // will be set before postMessage to main thread
  action?: 'mute1d' | 'push_settings',
  accountNumber: ActiveAccountNumber,
  p?: string,
  keyIdBase64?: string,
  clickId?: string,
  switchFailed?: boolean,
  deliveryExpiresAt?: number,
  clickOrder?: number
};

class SomethingGetter<T extends Database<any>, Storage extends Record<string, any>> {
  private cache: Partial<Storage> = {};
  private dirty = new Set<keyof Storage>();
  private writes = new Map<keyof Storage, Promise<unknown>>();
  private storage: IDBStorage<T>;

  constructor(
    db: T,
    storeName: T['stores'][number]['name'],
    private defaults: {
      [Property in keyof Storage]: ((value: Storage[Property]) => Storage[Property]) | Storage[Property]
    }
  ) {
    this.storage = new IDBStorage<T>(db, storeName);
  }

  private getDefault<T extends keyof Storage>(key: T) {
    const callback = this.defaults[key];
    return typeof(callback) === 'function' ? callback() : callback;
  }

  public get<T extends keyof Storage>(key: T) {
    if(this.cache.hasOwnProperty(key)) {
      return this.cache[key];
    }

    const promise = this.storage.get(key as string) as Promise<Storage[T]>;
    return promise.then((value) => {
      if(this.cache.hasOwnProperty(key)) {
        return this.cache[key];
      }

      value ??= this.getDefault(key);

      return this.cache[key] = value;
    }, (error) => {
      log.error('push storage read failed', key, error);
      throw error;
    });
  }

  public getCached<T extends keyof Storage>(key: T) {
    const value = this.get(key);
    if(value instanceof Promise) {
      throw 'no property';
    }

    return value;
  }

  public isDirty<T extends keyof Storage>(key: T) {
    return this.dirty.has(key);
  }

  public async set<T extends keyof Storage>(key: T, value: Storage[T]) {
    const hasCached = this.cache.hasOwnProperty(key);
    if(hasCached && deepEqual(this.cache[key], value) && !this.dirty.has(key)) {
      return;
    }

    this.cache[key] = value;
    this.dirty.add(key);

    const previous = this.writes.get(key);
    const write = (previous ? previous.catch(() => {}) : Promise.resolve())
    .then(() => this.storage.save(key as string, value));
    this.writes.set(key, write);

    try {
      await write;
      if(this.writes.get(key) === write && deepEqual(this.cache[key], value)) {
        this.dirty.delete(key);
      }
    } finally {
      if(this.writes.get(key) === write) {
        this.writes.delete(key);
      }
    }
  }
}

type PushStorage = {
  push_mute_until: number,
  push_lang: Partial<ServicePushPingTaskPayload['lang']>
  push_settings: Partial<ServicePushPingTaskPayload['settings']>
  push_accounts: ServicePushPingTaskPayload['accounts'],
  push_keys_ids_base64: string[],
  push_keys_ids_with_accounts: ServicePushPingTaskPayload['keysIdsWithAccounts']
};

const defaults: PushStorage = {
  push_mute_until: 0,
  push_lang: {
    push_message_nopreview: 'You have a new message',
    push_message_error: 'Telegram is syncing in the background...',
    push_action_mute1d: 'Mute for 24H',
    push_action_settings: 'Settings'
  },
  push_settings: {},
  push_accounts: {},
  push_keys_ids_base64: [],
  push_keys_ids_with_accounts: []
};

const getter = new SomethingGetter<CommonDatabase, PushStorage>(getCommonDatabaseState(), 'session', defaults);
let volatilePushAccounts: PushStorage['push_accounts'];

const NOTIFICATION_CLICK_ACK_TIMEOUT_MS = 10_000;

async function setPushStorage<T extends keyof PushStorage>(key: T, value: PushStorage[T]) {
  try {
    await getter.set(key, value);
  } catch(error) {
    log.warn('push routing state persistence failed', key, error);
  }
}

function resolveNotificationAccount(
  data: PushNotificationObject,
  accounts: PushStorage['push_accounts'],
  keysIdsBase64: PushStorage['push_keys_ids_base64'],
  keysIdsWithAccounts: PushStorage['push_keys_ids_with_accounts']
) {
  const userRecipient = data.user_id === undefined || data.user_id === 0 ? undefined :
    Object.entries(accounts).find(([, userId]) => String(userId) === String(data.user_id))?.[0];
  let keyRecipient: string | number;
  if(data.keyIdBase64) {
    keyRecipient = keysIdsWithAccounts.find(([keyId]) => keyId === data.keyIdBase64)?.[1];
    if(keyRecipient === undefined) {
      const keyIndex = keysIdsBase64.indexOf(data.keyIdBase64);
      keyRecipient = keyIndex === -1 ? undefined : Object.keys(accounts)[keyIndex];
    }
  }

  if(userRecipient !== undefined && keyRecipient !== undefined && +userRecipient !== +keyRecipient) {
    log.warn('notification user and key slots conflict', +userRecipient, +keyRecipient);
    return 'conflict';
  }

  const recipient = userRecipient ?? keyRecipient;
  return recipient === undefined ? undefined : +recipient as ActiveAccountNumber;
}

function getNotificationUserId(
  data: PushNotificationObject,
  accountNumber: ActiveAccountNumber,
  accounts: PushStorage['push_accounts']
) {
  return data.user_id && data.user_id !== 0 ? data.user_id : accounts[accountNumber];
}

function invokeNotificationClick(data: PushNotificationObject, target: MessageEventSource | WindowClient) {
  data.deliveryExpiresAt = Date.now() + NOTIFICATION_CLICK_ACK_TIMEOUT_MS;
  let timeoutId: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error('notification click acknowledgement timed out')),
      NOTIFICATION_CLICK_ACK_TIMEOUT_MS);
  });

  return Promise.race([
    serviceMessagePort.invoke('pushClick', data, false, target as any, undefined, NOTIFICATION_CLICK_ACK_TIMEOUT_MS),
    timeout
  ]).finally(() => clearTimeout(timeoutId));
}

// Failed warm-up reads are logged and left uncached for the next event.
void Promise.allSettled(Object.keys(defaults).map((key) => getter.get(key as keyof PushStorage)));

async function handlePushNotificationObject(obj: PushNotificationObject) {
  const copy = JSON.parse(JSON.stringify(obj));
  log('push', copy);

  let fix = false,
    _lang: PushStorage['push_lang'];
  try {
    // * this should never happen, but just in case
    if(obj.mute === '1') {
      throw `supress push notification because obj.mute is 1`;
    }

    const [muteUntil, settings, lang, windowClients] = await Promise.all([
      getter.get('push_mute_until'),
      Promise.resolve(getter.get('push_settings')).catch(() => ({nopreview: true})),
      Promise.resolve(getter.get('push_lang')).catch(() => defaults.push_lang),
      getWindowClients()
    ]);
    _lang = lang;

    const nowTime = Date.now();
    if(
      userInvisibleIsSupported() &&
      muteUntil &&
      nowTime < muteUntil
    ) {
      throw `supress push notification because mute for ${Math.ceil((muteUntil - nowTime) / 60000)} min`;
    }

    const hasActiveWindow = windowClients.length && localNotificationsAvailable;
    if(hasActiveWindow) {
      // fix = !windowClients.some((windowClient) => windowClient.focused);
      fix = false;
      throw 'supress push notification because some instance is alive';
    }

    const notificationPromise = fireNotification(obj, settings, lang);
    await notificationPromise.catch((err) => {
      log.error('push notification error', err, copy);
      throw err;
    });
  } catch(err) {
    log(err);

    if(!fix) {
      return;
    }

    const tag = 'fix';
    const notificationPromise = ctx.registration.showNotification('Telegram Web', {
      body: _lang.push_message_error,
      icon: NOTIFICATION_ICON_PATH,
      tag,
      badge: NOTIFICATION_BADGE_PATH,
      silent: true
    });

    notificationPromise.then(() => {
      setTimeout(() => {
        closeAllNotifications(tag);
      }, 2000);
    });

    return notificationPromise;
  }
}

(ctx as any).handlePushNotificationObject = handlePushNotificationObject;

async function findPushKey(p: string): Promise<PushKeyId | undefined> {
  const [keys, keysWithAccounts] = await Promise.all([
    getter.get('push_keys_ids_base64'),
    getter.get('push_keys_ids_with_accounts')
  ]);
  const mapped = keysWithAccounts.find(([key]) => p.startsWith(key));
  if(mapped) return mapped;

  const index = keys.findIndex((key) => p.startsWith(key));
  if(index === -1) return;
  const accounts = await getter.get('push_accounts');
  return [keys[index], +(Object.keys(accounts)[index] ?? index + 1) as ActiveAccountNumber];
}

function onPushEvent(event: PushEvent) {
  const obj: EncryptedPushNotificationObject | PushNotificationObject = event.data.json();
  if(!('p' in obj)) {
    event.waitUntil(handlePushNotificationObject(obj));
    return;
  }

  const emptyNotification: PushNotificationObject = {
    loc_key: '',
    loc_args: [],
    custom: {
      msg_id: ''
    },
    random_id: 0,
    description: '',
    title: '',
    mute: '0',
    accountNumber: undefined
  };

  log('encrypted push', obj);

  const {p} = obj;
  if(!p) {
    log('no p');
    event.waitUntil(handlePushNotificationObject(emptyNotification));
    return;
  }

  event.waitUntil((async() => {
    // A failed read is already logged. Leave the notification untargeted until a later push can read the map.
    const key = await findPushKey(p).catch((): undefined => undefined);
    if(!key) {
      log('no key');
      return handlePushNotificationObject(emptyNotification);
    }

    const [keyIdBase64, accountNumber] = key;
    emptyNotification.accountNumber = accountNumber;
    emptyNotification.p = p;
    emptyNotification.keyIdBase64 = keyIdBase64;

    let notification: PushNotificationObject;
    try {
      notification = await serviceMessagePort.invoke('decryptPush', {p, keyIdBase64}, undefined, undefined, undefined, 1000);
    } catch(err) {
      log.error('decryptPush error', err);
      notification = emptyNotification;
    }

    notification.keyIdBase64 ||= keyIdBase64;
    await handlePushNotificationObject(notification);
  })());
}

async function isPasscodeLocked() {
  return Promise.race([
    pause(1000).then(() => undefined as boolean),
    Promise.all([
      DeferredIsUsingPasscode.isUsingPasscode(),
      EncryptionKeyStore.get()
    ]).then(([isUsingPasscode, encryptionKey]) => {
      return isUsingPasscode && !encryptionKey;
    })
  ]);
}

function onNotificationClick(event: NotificationEvent) {
  const notification = event.notification;
  log('on notification click', notification);
  notification.close();

  const action = event.action as PushNotificationObject['action'];
  if(action === 'mute1d' && userInvisibleIsSupported()) {
    log('[SW] mute for 1d');
    event.waitUntil(setPushStorage('push_mute_until', Date.now() + 86400e3));
    return;
  }

  const data: PushNotificationObject = notification.data;
  if(!data) {
    return;
  }

  // * clicks can overlap while the tabs' accounts are looked up: the order tells which one is newer
  const clickOrder = ++lastClickId;
  const clickId = `${Date.now().toString(36)}-${clickOrder}-${Math.random().toString(36).slice(2)}`;
  data.action = action;
  data.clickId = clickId;
  data.clickOrder = clickOrder;

  const settingsPromise = Promise.resolve(getter.get('push_settings')).catch(() => defaults.push_settings);
  const promise = Promise.all([
    ctx.clients.matchAll({type: 'window'}),
    settingsPromise,
    getter.get('push_accounts'),
    getter.get('push_keys_ids_base64'),
    getter.get('push_keys_ids_with_accounts'),
    isPasscodeLocked()
  ]).catch(async(error) => {
    // A verified tab's next ping can supply the missing routing data.
    if(data.user_id || data.keyIdBase64) {
      setPendingNotification(data, clickId);
      await openPendingNotification(data, clickId, (await settingsPromise).baseUrl);
    } else if(ctx.clients.openWindow) {
      const settings = await settingsPromise;
      const url = new URL(settings.baseUrl || defaultBaseUrl);
      url.searchParams.delete(CURRENT_ACCOUNT_QUERY_PARAM);
      await ctx.clients.openWindow(url);
    }
    throw error;
  }).then(async([clientList, settings, accounts, keysIdsBase64, keysIdsWithAccounts, isLocked]) => {
    const accountsForRouting = volatilePushAccounts ?? accounts;
    const recipientAccountNumber = resolveNotificationAccount(data, accountsForRouting, keysIdsBase64, keysIdsWithAccounts);
    if(recipientAccountNumber === 'conflict') {
      data.switchFailed = true;
      setPendingNotification(data, clickId);
      if(pendingNotification !== data || pendingNotificationClickId !== clickId) {
        return;
      }

      const activeServerId = getActiveServerId();
      const client = clientList.find((candidate) => 'focus' in candidate && connectedServerIds.get(candidate.id) === activeServerId);
      if(client && 'focus' in client) {
        if(!claimNotificationClickDelivery(clickId)) {
          return;
        }

        client.focus();
        try {
          const accepted = await invokeNotificationClick(data, client);
          if(accepted !== false && pendingNotification === data && pendingNotificationClickId === clickId) {
            pendingNotification = undefined;
            pendingNotificationOpenedClientId = undefined;
            return;
          }
        } catch(error) {
          log.warn('notification click failure notice delivery failed', client.id, error);
        } finally {
          notificationClickDeliveries.delete(clickId);
        }
      }

      await openPendingNotification(data, clickId, settings.baseUrl);
      return;
    }
    if(recipientAccountNumber === undefined) {
      if(data.user_id !== undefined || data.keyIdBase64) {
        // * the saved map is not current yet; a later ping can resolve the stable recipient
        setPendingNotification(data, clickId);
        if(pendingNotification !== data || !ctx.clients.openWindow) {
          return;
        }

        const url = new URL(settings.baseUrl || defaultBaseUrl);
        url.searchParams.delete(CURRENT_ACCOUNT_QUERY_PARAM);
        const openedClient = await ctx.clients.openWindow(url);
        if(openedClient && pendingNotification === data && pendingNotificationClickId === clickId) {
          pendingNotificationOpenedClientId = openedClient.id;
        }
      } else {
        if(ctx.clients.openWindow) {
          const url = new URL(settings.baseUrl || defaultBaseUrl);
          url.searchParams.delete(CURRENT_ACCOUNT_QUERY_PARAM);
          await ctx.clients.openWindow(url);
        }
      }
      return;
    }
    data.accountNumber = recipientAccountNumber;

    // * all at once: a tab that has not said its account yet is waited for, and the focus must come soon.
    // * The click stays here meanwhile: a tab pinging in that time would take it as pending
    const clientAccounts = await Promise.all(clientList.map((client) => getClientAccount(client)));
    for(let i = 0; i < clientList.length; ++i) {
      const client = clientList[i];
      if(!('focus' in client)) {
        continue;
      }

      // * a window that has not proven it belongs to this server is not routed to
      const clientServerId = connectedServerIds.get(client.id);
      const activeServerId = getActiveServerId();
      if(clientServerId !== activeServerId) {
        log.warn('notification click refused for unverified window', client.id, clientServerId, activeServerId);
        continue;
      }

      // * verify account number
      if(clientAccounts[i] !== data.accountNumber) {
        continue;
      }

      if(isLocked) { // * wait until app is unlocked: the tab pings for it then
        client.focus();
        setPendingNotification(data, clickId);
        return;
      }

      const recipientUserId = getNotificationUserId(data, data.accountNumber, accountsForRouting);
      const clientUserId = getClientUserId(client.id);
      if(
        recipientUserId === undefined ||
        clientUserId === undefined ||
        String(clientUserId) !== String(recipientUserId)
      ) {
        continue;
      }

      client.focus();

      setPendingNotification(data, clickId);
      if(!claimNotificationClickDelivery(clickId)) {
        return;
      }

      try {
        const accepted = await invokeNotificationClick(data, client);
        if(accepted !== false && pendingNotificationClickId === clickId) {
          pendingNotification = undefined;
          pendingNotificationOpenedClientId = undefined;
        }
      } catch(error) {
        log.warn('notification click delivery failed', client.id, error);
      } finally {
        notificationClickDeliveries.delete(clickId);
      }
      return;
    }

    // * for the tab opened now, or the next one to ping
    setPendingNotification(data, clickId);
    if(ctx.clients.openWindow) {
      const url = new URL(settings.baseUrl || defaultBaseUrl);
      if(data.accountNumber && data.accountNumber > 1) { // * set account number
        url.searchParams.set(CURRENT_ACCOUNT_QUERY_PARAM, data.accountNumber + '');
      } else {
        url.searchParams.delete(CURRENT_ACCOUNT_QUERY_PARAM);
      }

      const openedClient = await ctx.clients.openWindow(url);
      if(openedClient && pendingNotification === data && pendingNotificationClickId === clickId) {
        pendingNotificationOpenedClientId = openedClient.id;
      }
      return openedClient;
    }
  }).catch((error) => {
    log.error('notification click routing failed', error);
  })

  event.waitUntil(promise);
}

async function openPendingNotification(data: PushNotificationObject, clickId: string, baseUrl = defaultBaseUrl) {
  if(pendingNotification !== data || pendingNotificationClickId !== clickId || !ctx.clients.openWindow) {
    return;
  }

  const url = new URL(baseUrl);
  url.searchParams.delete(CURRENT_ACCOUNT_QUERY_PARAM);
  const openedClient = await ctx.clients.openWindow(url);
  if(openedClient && pendingNotification === data && pendingNotificationClickId === clickId) {
    pendingNotificationOpenedClientId = openedClient.id;
  }
}

const notifications: Set<Notification> = new Set();
let pendingNotification: PushNotificationObject, pendingNotificationClickId = '', pendingNotificationOpenedClientId: string, lastClickId = 0;
const notificationClickDeliveries = new Set<string>();

function claimNotificationClickDelivery(clickId: string) {
  if(notificationClickDeliveries.has(clickId)) {
    return false;
  }

  notificationClickDeliveries.add(clickId);
  return true;
}

// * a click left for a tab to ping for: an older one does not take the place of a newer
function setPendingNotification(data: PushNotificationObject, clickId: string) {
  if(pendingNotification && (pendingNotification.clickOrder || 0) > (data.clickOrder || 0)) {
    return;
  }

  if(pendingNotification && pendingNotificationClickId === clickId) {
    return;
  }

  pendingNotification = data;
  pendingNotificationClickId = clickId;
  pendingNotification.clickId = clickId;
  pendingNotificationOpenedClientId = undefined;
}
function pushToNotifications(notification: Notification) {
  if(!notifications.has(notification)) {
    notifications.add(notification);
    // @ts-ignore
    notification.onclose = onCloseNotification;
  }
}

function onCloseNotification(event: NotificationEvent) {
  removeFromNotifications(event.notification)
}

function removeFromNotifications(notification: Notification) {
  notifications.delete(notification);
}

export function closeAllNotifications(tag?: string) {
  for(const notification of notifications) {
    try {
      if(tag && notification.tag !== tag) {
        continue;
      }

      notification.close();
      notifications.delete(notification);
    } catch(e) {}
  }

  let promise: Promise<void>;
  if('getNotifications' in ctx.registration) {
    promise = ctx.registration.getNotifications({tag}).then((notifications) => {
      for(let i = 0, len = notifications.length; i < len; ++i) {
        try {
          notifications[i].close();
        } catch(e) {}
      }
    }).catch((error) => {
      log.error('Offline register SW error', error);
    });
  } else {
    promise = Promise.resolve();
  }

  return promise;
}

function userInvisibleIsSupported() {
  return IS_FIREFOX;
}

export function fillPushObject(obj: PushNotificationObject) {
  let peerId: string;

  if(obj.custom) {
    if(obj.custom.channel_id) {
      peerId = '' + -obj.custom.channel_id;
    } else if(obj.custom.chat_id) {
      peerId = '' + -obj.custom.chat_id;
    } else {
      peerId = obj.custom.from_id || '';
    }
  }

  obj.custom.peerId = '' + peerId;
  return obj;
}

function fireNotification(
  obj: PushNotificationObject,
  settings: PushStorage['push_settings'],
  lang: PushStorage['push_lang']
) {
  obj = fillPushObject(obj);
  const peerId = obj.custom.peerId;
  let title = obj.title || 'Telegram';
  let body = obj.description || '';
  let tag = 'peer' + peerId;

  const loginCodeEntity = getLoginCodeEntity(+peerId, body);
  if(loginCodeEntity) {
    body = encodeSpoiler(body, loginCodeEntity).text;
  }

  const messageKey = peerId + '_' + obj.custom.msg_id;
  if(ignoreMessages.has(messageKey)) {
    const error = 'ignoring push';
    log.warn(error, obj);
    ignoreMessages.delete(messageKey);
    throw error;
  }

  if(settings?.nopreview || !obj.loc_key) {
    title = 'Telegram';
    body = lang.push_message_nopreview;
    tag = 'unknown_peer';
  }

  const actions: (Omit<NotificationAction, 'action'> & {action: PushNotificationObject['action']})[] = [
    userInvisibleIsSupported() && {
      action: 'mute1d',
      title: lang.push_action_mute1d
    }/* , {
    action: 'push_settings',
    title: lang.push_action_settings || 'Settings'
  } */];

  const notificationOptions: NotificationOptions = {
    body,
    icon: NOTIFICATION_ICON_PATH,
    tag,
    data: obj,
    actions: actions.filter(Boolean),
    badge: NOTIFICATION_BADGE_PATH,
    silent: obj.custom.silent === '1'
  };

  log('show notify', title, body, obj, notificationOptions);

  const notificationPromise = ctx.registration.showNotification(title, notificationOptions);
  return notificationPromise.catch((error) => {
    log.error('show notification promise error', error);
    throw error;
  });
}

export async function canSaveAccounts() {
  const [isUsingPasscode/* , encryptionKey */] = await Promise.all([
    DeferredIsUsingPasscode.isUsingPasscode()/* ,
    EncryptionKeyStore.get() */
  ]);
  // * if no passcode or app is unlocked
  return !isUsingPasscode/*  || !!encryptionKey */;
}

// * a click left for a tab of its account: a tab of another account that pings takes nothing and the click stays
async function deliverPendingNotification(
  source: MessageEventSource,
  payload: ServicePushPingTaskPayload
) {
  const pending = pendingNotification;
  const clickId = pendingNotificationClickId;
  if(!pending || !claimNotificationClickDelivery(clickId)) {
    return;
  }

  return deliverPendingNotificationOnce(source, payload, pending, clickId).finally(() => {
    notificationClickDeliveries.delete(clickId);
  });
}

async function deliverPendingNotificationOnce(
  source: MessageEventSource,
  payload: ServicePushPingTaskPayload,
  pending: PushNotificationObject,
  clickId: string
) {
  // * a ping over a port is from the tab the port was sent to: that tab's account is the one that counts
  const pingClient = getPingClient(source);
  // * a window that has not proven it belongs to this server gets no notification-click routing
  const clientServerId = connectedServerIds.get(pingClient.id);
  const activeServerId = getActiveServerId();
  if(clientServerId !== activeServerId) {
    log.warn('notification click refused for unverified window', pingClient.id, clientServerId, activeServerId);
    return;
  }

  if(pending.switchFailed) {
    try {
      const accepted = await invokeNotificationClick(pending, source);
      if(accepted !== false && pendingNotification === pending && pendingNotificationClickId === clickId) {
        pendingNotification = undefined;
        pendingNotificationOpenedClientId = undefined;
      }
    } catch(error) {
      log.warn('notification click failure notice delivery failed', pingClient.id, error);
    }
    return;
  }

  const accounts = payload.accounts || {};
  const recipientAccountNumber = resolveNotificationAccount(
    pending,
    accounts,
    payload.keysIdsBase64 || [],
    payload.keysIdsWithAccounts || []
  );
  if(recipientAccountNumber === 'conflict') {
    pending.switchFailed = true;
    try {
      const accepted = await invokeNotificationClick(pending, source);
      if(accepted !== false && pendingNotification === pending && pendingNotificationClickId === clickId) {
        pendingNotification = undefined;
        pendingNotificationOpenedClientId = undefined;
      }
    } catch(error) {
      log.warn('notification click failure notice delivery failed', pingClient.id, error);
    }
    return;
  }
  if(recipientAccountNumber === undefined) {
    pending.accountNumber = undefined;
    return;
  }
  pending.accountNumber = recipientAccountNumber;

  const accountNumber = await getClientAccount(pingClient);
  if(pendingNotification !== pending || pendingNotificationClickId !== clickId) {
    return;
  }

  if(accountNumber !== recipientAccountNumber) {
    if(pendingNotificationOpenedClientId === pingClient.id && 'navigate' in pingClient) {
      const url = new URL(pingClient.url);
      if(recipientAccountNumber > 1) {
        url.searchParams.set(CURRENT_ACCOUNT_QUERY_PARAM, recipientAccountNumber + '');
      } else {
        url.searchParams.delete(CURRENT_ACCOUNT_QUERY_PARAM);
      }
      try {
        await (pingClient as WindowClient).navigate(url.href);
      } catch(error) {
        log.warn('notification click navigation failed', pingClient.id, recipientAccountNumber, error);
      }
    }
    return;
  }

  const recipientUserId = getNotificationUserId(pending, recipientAccountNumber, accounts);
  const clientUserId = getClientUserId(pingClient.id);
  if(
    recipientUserId === undefined ||
    clientUserId === undefined ||
    String(clientUserId) !== String(recipientUserId)
  ) {
    return;
  }

  try {
    const accepted = await invokeNotificationClick(pending, source);
    if(accepted !== false && pendingNotification === pending && pendingNotificationClickId === clickId) {
      pendingNotification = undefined;
      pendingNotificationOpenedClientId = undefined;
    }
  } catch(error) {
    log.warn('notification click delivery failed', pingClient.id, error);
  }
}

export async function onPing(payload: ServicePushPingTaskPayload, source?: MessageEventSource) {
  localNotificationsAvailable = payload.localNotifications;
  volatilePushAccounts = payload.accounts || defaults.push_accounts;

  const writes: Promise<void>[] = [];
  if(getter.isDirty('push_mute_until')) {
    writes.push(setPushStorage('push_mute_until', getter.getCached('push_mute_until')));
  }

  if(payload.lang) {
    writes.push(setPushStorage('push_lang', payload.lang));
  }

  if(payload.settings) {
    writes.push(setPushStorage('push_settings', payload.settings));
  }

  const canSave = await canSaveAccounts();
  writes.push(
    setPushStorage('push_accounts', (canSave && payload.accounts) || defaults.push_accounts),
    setPushStorage('push_keys_ids_base64', payload.keysIdsBase64 || defaults.push_keys_ids_base64),
    setPushStorage('push_keys_ids_with_accounts', payload.keysIdsWithAccounts || defaults.push_keys_ids_with_accounts)
  );
  await Promise.all(writes);

  if(pendingNotification && source && !await isPasscodeLocked()) {
    await deliverPendingNotification(source, payload);
  }
}

export function resetPushAccounts() {
  volatilePushAccounts = defaults.push_accounts;
  void setPushStorage('push_accounts', defaults.push_accounts);
}

const ignoreMessages: Map<string, number> = new Map();
export function onShownNotification(payload: string) {
  ignoreMessages.set(payload, Date.now());
}

setInterval(() => {
  const time = Date.now();
  ignoreMessages.forEach((_time, key) => {
    if((time - _time) > 30e3) {
      ignoreMessages.delete(key);
    }
  });
}, 30 * 60e3);

ctx.addEventListener('notificationclick', onNotificationClick);
ctx.addEventListener('notificationclose', onCloseNotification);
ctx.addEventListener('push', onPushEvent);
