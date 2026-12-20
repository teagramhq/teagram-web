import type {PushNotificationObject} from '@lib/serviceWorker/push';
import {getAccountSwitchingTo, getCurrentAccount} from '@lib/accounts/getCurrentAccount';
import apiManagerProxy from '@lib/apiManagerProxy';
import AccountController from '@lib/accounts/accountController';
import rootScope from '@lib/rootScope';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

const STORY_REACTION_LOC_KEY = 'REACT_STORY';
const handledPushClickIds = new Set<string>();
const inFlightPushClickIds = new Set<string>();

export function handlePushNotificationClick(
  notificationData: PushNotificationObject,
  topMessagesReady: Promise<void>,
  logError: (message: string, error: unknown) => void
) {
  if(notificationData.p) { // * decrypt push notification
    const {accountNumber, clickId, clickOrder, deliveryExpiresAt, keyIdBase64, user_id} = notificationData;
    return apiManagerProxy.pushSingleManager.decryptPush(notificationData.p, notificationData.keyIdBase64)
    .then((decrypted) => apiManagerProxy.serviceMessagePort.invoke('fillPushObject', decrypted))
    .then((filled) => {
      notificationData = filled;
      notificationData.accountNumber = accountNumber ?? notificationData.accountNumber;
      notificationData.clickId = clickId;
      notificationData.clickOrder = clickOrder;
      notificationData.deliveryExpiresAt = deliveryExpiresAt;
      notificationData.keyIdBase64 = keyIdBase64 ?? notificationData.keyIdBase64;
      notificationData.user_id = user_id && user_id !== 0 ? user_id : notificationData.user_id;
      return handleDecryptedPushClick(notificationData, topMessagesReady, logError);
    })
    .catch((error) => {
      logError('notification click decryption failed', error);
      return false;
    });
  }

  return handleDecryptedPushClick(notificationData, topMessagesReady, logError);
}

function handleDecryptedPushClick(
  notificationData: PushNotificationObject,
  topMessagesReady: Promise<void>,
  logError: (message: string, error: unknown) => void
) {
  if(notificationData.action === 'push_settings') {
    return true;
  }

  if(
    notificationData.accountNumber !== undefined &&
    notificationData.accountNumber !== getCurrentAccount()
  ) {
    return false;
  }

  const {custom} = notificationData;
  const isStoryReaction = !!notificationData.loc_key?.startsWith(STORY_REACTION_LOC_KEY);
  const peerId = custom && custom.peerId.toPeerId();
  if(!peerId && !isStoryReaction) {
    return true;
  }

  const clickId = notificationData.clickId;
  if(clickId && handledPushClickIds.has(clickId)) {
    return true;
  }

  if(clickId && inFlightPushClickIds.has(clickId)) {
    return false;
  }

  if(clickId) {
    inFlightPushClickIds.add(clickId);
  }

  // oxlint-disable-next-line tweb/managers-before-await -- the push is for the account shown now, as checked above
  const managers = bindManagersToSession(rootScope.managers);
  const isDisplayedRecipient = () => isNotificationRecipient(notificationData);

  return topMessagesReady.then(async() => {
    if(!await isDisplayedRecipient()) {
      return false;
    }

    if(isStoryReaction) {
      const storyId = +(custom?.story_id || custom?.msg_id) || undefined;
      const self = await managers.appUsersManager.getSelf();
      if(!await isDisplayedRecipient()) {
        return false;
      }

      hotReloadGuard.closeAddAccount?.();
      try {
        return await hotReloadGuard.appImManager.openStoriesForPeer(self.id.toPeerId(), storyId, isDisplayedRecipient);
      } catch(error) {
        logError('notification click navigation failed', error);
        return false;
      }
    }

    const chatId = peerId.isAnyChat() ? peerId.toChatId() : undefined;
    let channelId: ChatId;
    if(chatId) {
      if(!(await managers.appChatsManager.hasChat(chatId))) {
        return false;
      }

      channelId = await managers.appChatsManager.isChannel(chatId) ? chatId : undefined;
    }

    if(!chatId && !(await managers.appUsersManager.hasUser(peerId.toUserId()))) {
      return false;
    }

    if(custom.story_id) {
      if(!await isDisplayedRecipient()) {
        return false;
      }

      hotReloadGuard.closeAddAccount?.();
      try {
        return await hotReloadGuard.appImManager.openStoriesForPeer(peerId, undefined, isDisplayedRecipient);
      } catch(error) {
        logError('notification click navigation failed', error);
        return false;
      }
    }

    const lastMsgId = await managers.appMessagesIdsManager.generateMessageId(+custom.msg_id, channelId);
    if(!await isDisplayedRecipient()) {
      return false;
    }

    hotReloadGuard.closeAddAccount?.();
    try {
      await hotReloadGuard.appImManager.setInnerPeer({peerId, lastMsgId});
      return true;
    } catch(error) {
      logError('notification click navigation failed', error);
      return false;
    }
  }).then((handled) => {
    if(!handled || !clickId) {
      return handled;
    }

    handledPushClickIds.add(clickId);
    if(handledPushClickIds.size > 256) {
      const oldestClickId = handledPushClickIds.values().next().value;
      if(oldestClickId) {
        handledPushClickIds.delete(oldestClickId);
      }
    }
    return handled;
  }).catch((error) => {
    logError('notification click handling failed', error);
    return false;
  }).finally(() => {
    if(clickId) {
      inFlightPushClickIds.delete(clickId);
    }
  });
}

async function isNotificationRecipient(notificationData: PushNotificationObject) {
  const accountNumber = getCurrentAccount();
  const recipientUserId = notificationData.user_id && notificationData.user_id !== 0 ?
    notificationData.user_id : undefined;
  if(
    getAccountSwitchingTo() !== undefined ||
    notificationData.deliveryExpiresAt !== undefined && notificationData.deliveryExpiresAt <= Date.now() ||
    notificationData.accountNumber !== undefined && notificationData.accountNumber !== accountNumber
  ) {
    return false;
  }

  if(recipientUserId !== undefined) {
    if(!(await AccountController.holds(accountNumber, recipientUserId))) {
      return false;
    }

    if(String(rootScope.myId) !== String(recipientUserId)) {
      return false;
    }
  }

  if(recipientUserId === undefined && notificationData.keyIdBase64) {
    const keyOwner = (await apiManagerProxy.pushSingleManager.getKeysIdsWithAccounts())
    .find(([keyId]) => keyId === notificationData.keyIdBase64)?.[1];
    if(keyOwner !== accountNumber) {
      return false;
    }
  }

  return getAccountSwitchingTo() === undefined && accountNumber === getCurrentAccount() &&
    (notificationData.deliveryExpiresAt === undefined || notificationData.deliveryExpiresAt > Date.now()) &&
    (recipientUserId === undefined || String(rootScope.myId) === String(recipientUserId));
}

export async function openNativeNotification(data: PushNotificationObject, open: () => void | Promise<unknown>) {
  const {accountNumber} = data;
  if(!data.user_id && !data.keyIdBase64) return false;

  hotReloadGuard.closeAddAccount?.();
  // Let the failed switch settle before asking again, so a retry never joins its own promise.
  const switchToRecipient = async(): Promise<boolean> => {
    let retry: (resume: () => Promise<boolean>) => Promise<boolean>;
    const switched = await hotReloadGuard.switchAccount(accountNumber, {
      deferRetryPopup: (show) => { retry = show; }
    });
    return switched || (retry ? retry(switchToRecipient) : false);
  };

  if(accountNumber !== getCurrentAccount() || getAccountSwitchingTo()) {
    if(!await switchToRecipient()) return false;
  }

  if(!await isNotificationRecipient(data)) return false;
  return await open?.() !== false;
}

export async function handleNativeNotificationClick(
  data: PushNotificationObject,
  open: () => void | Promise<unknown>,
  logError: (message: string, error: unknown) => void
) {
  while(true) {
    try {
      return await openNativeNotification(data, open);
    } catch(error) {
      logError('notification click failed', error);
      try {
        await hotReloadGuard.confirmationPopup({
          titleLangKey: 'Error.AnError',
          button: {langKey: 'MultiAccount.TryAgain'},
          cancelButton: {langKey: 'Cancel'},
          rejectWithReason: true
        });
      } catch(retryError) {
        if(retryError !== 'canceled' && retryError !== 'closed') {
          logError('notification click retry prompt failed', retryError);
        }
        return false;
      }
    }
  }
}
