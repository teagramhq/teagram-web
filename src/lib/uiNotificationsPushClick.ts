import type {PushNotificationObject} from '@lib/serviceWorker/push';
import {PEER_CHANGED_ERROR} from '@components/chat/peerChangedError';
import {getAccountSession, getAccountSwitchingTo, getCurrentAccount, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import apiManagerProxy from '@lib/apiManagerProxy';
import AccountController from '@lib/accounts/accountController';
import rootScope from '@lib/rootScope';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

const STORY_REACTION_LOC_KEY = 'REACT_STORY';
const handledPushClickIds = new Set<string>();
const inFlightPushClickIds = new Set<string>();

function showSwitchFailure(logError: (message: string, error: unknown) => void): Promise<boolean> {
  return new Promise((resolve) => {
    let popupOpened = false;
    try {
      const dismissal = hotReloadGuard.confirmationPopup({
        titleLangKey: 'MultiAccount.SwitchFailedTitle',
        descriptionLangKey: 'MultiAccount.SwitchFailed',
        button: {langKey: 'OK', isCancel: true},
        onPopup: () => {
          popupOpened = true;
          resolve(true);
        }
      });
      void dismissal.catch((error: unknown): void => {
        if(popupOpened) {
          return;
        }

        logError('notification click switch failure popup creation failed', error);
        resolve(false);
      });
    } catch(error) {
      logError('notification click switch failure popup creation failed', error);
      resolve(false);
    }
  });
}

export function handlePushNotificationClick(
  notificationData: PushNotificationObject,
  topMessagesReady: Promise<void>,
  logError: (message: string, error: unknown) => void
) {
  if(notificationData.switchFailed) {
    if(notificationData.deliveryExpiresAt !== undefined && notificationData.deliveryExpiresAt <= Date.now()) {
      return false;
    }

    return showSwitchFailure(logError);
  }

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
      return await openMessage(peerId, lastMsgId);
    } catch(error) {
      // The next worker ping must not replay a jump the user replaced.
      if(error === PEER_CHANGED_ERROR) return true;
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

async function ownsNotificationKey({keyIdBase64, accountNumber = getCurrentAccount()}: PushNotificationObject) {
  const keys = await apiManagerProxy.pushSingleManager.getKeysIdsWithAccounts(accountNumber);
  return keys.find(([keyId]) => keyId === keyIdBase64)?.[1] === accountNumber;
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

  if(recipientUserId === undefined && notificationData.keyIdBase64 && !await ownsNotificationKey(notificationData)) {
    return false;
  }

  return getAccountSwitchingTo() === undefined && accountNumber === getCurrentAccount() &&
    (notificationData.deliveryExpiresAt === undefined || notificationData.deliveryExpiresAt > Date.now()) &&
    (recipientUserId === undefined || String(rootScope.myId) === String(recipientUserId));
}

async function openMessage(peerId: PeerId, lastMsgId: number, threadId?: number) {
  const session = getAccountSession();
  // Restoring the current chat from the list resolves false even on success.
  await hotReloadGuard.appImManager.setInnerPeer({peerId, lastMsgId, threadId, waitForRender: true});
  return !isSessionLeaving(session);
}

export async function openNativeNotification(
  data: PushNotificationObject,
  open: (() => void | Promise<unknown>) | undefined,
  threadId: number | undefined,
  logError: (message: string, error: unknown) => void
) {
  const {accountNumber, custom} = data;
  if(!data.user_id && !data.keyIdBase64) return false;
  if(!open && !custom?.peerId) return false;

  // Let the failed switch settle before asking again, so a retry never joins its own promise.
  const switchToRecipient = async(): Promise<boolean> => {
    const verifyKey = data.user_id ? undefined : () => ownsNotificationKey(data);
    if(verifyKey && !await verifyKey()) {
      await showSwitchFailure(logError);
      return false;
    }
    let retry: (resume: () => Promise<boolean>) => Promise<boolean>;
    const switched = await hotReloadGuard.switchAccount(accountNumber, {
      expectedUserId: data.user_id,
      verifyKey,
      deferRetryPopup: (show) => { retry = show; }
    });
    return switched || (retry ? retry(switchToRecipient) : false);
  };

  if(accountNumber !== getCurrentAccount() || getAccountSwitchingTo()) {
    if(!await switchToRecipient()) return false;
  }

  // Bind the attempt after any requested switch. A dropped lookup must never prompt the next account.
  const session = getAccountSession();
  try {
    if(!await isNotificationRecipient(data) || isSessionLeaving(session)) return false;
    hotReloadGuard.closeAddAccount?.();
    if(open) return await open() !== false;

    // The local builder already supplied the full message ID and the story owner's peer.
    const peerId = custom.peerId.toPeerId();
    if(!custom.story_id) return await openMessage(peerId, +custom.msg_id, threadId);
    const story = data.loc_key === STORY_REACTION_LOC_KEY ?
      hotReloadGuard.appImManager.openStoriesForPeer(peerId, +custom.story_id) :
      hotReloadGuard.appImManager.openStoriesForPeer(peerId);
    return await story !== false;
  } catch(error) {
    if(error === PEER_CHANGED_ERROR || isSessionLeaving(session)) return false;
    throw error;
  }
}
