import type {ChatRights} from '@appManagers/appChatsManager';
import type {AppManagers} from '@lib/managers';
import type {AccountSession} from '@lib/accounts/getCurrentAccount';
import splitStringByLength from '@helpers/string/splitStringByLength';
import rootScope from '@lib/rootScope';
import {toastNew} from '@components/toast';
import showPickUserPopup from '@components/popups/pickUser';
import getMediaFromMessage from '@appManagers/utils/messages/getMediaFromMessage';
import getServerMessageId from '@appManagers/utils/messageId/getServerMessageId';
import {buildFragmentLinkURLOrReport} from '@helpers/fragmentLinkURL';
import {copyTextToClipboard} from '@helpers/clipboard';
import {i18n, join} from '@lib/langPack';
import {useAppConfig, useIsFrozen} from '@stores/appState';
import {InputMedia, Message, User} from '@layer';
import getRichValueWithCaret from '@helpers/dom/getRichValueWithCaret';
import {createMemo, createRoot, Show} from 'solid-js';
import {createStore} from 'solid-js/store';
import Animated from '@helpers/solid/animations';
import classNames from '@helpers/string/classNames';
import PopupElement from '@components/popups/indexTsx';
import InputFieldAnimated from '@components/inputFieldAnimated';
import ChatInput from '@components/chat/input';
import ListenerSetter from '@helpers/listenerSetter';
import wrapPeerTitle from '@components/wrappers/peerTitle';
import SendMenu from '@components/chat/sendContextMenu';
import showScheduleSendingPopup from '@components/popups/scheduleSendingPopup';
import {getMiddleware} from '@helpers/middleware';
import {SEND_WHEN_ONLINE_TIMESTAMP} from '@appManagers/constants';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {getManagersSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';

/**
 * A story shared instead of messages: it goes after the comment, as iOS and tdesktop send it, and
 * counts as one message.
 */
export type ForwardPopupStory = {
  peerId: PeerId,
  id: number,
  /** what "Copy Link" copies while nobody is picked; without it there is no such button */
  link?: string,
  /** shows where the story went, in place of the toast */
  onSent?: (text: HTMLElement) => void
};

export default async function showForwardPopup(
  peerIdMids?: {[fromPeerId: PeerId]: number[]},
  _onSelect?: (peerId: PeerId, threadId?: number) => Promise<void> | void,
  noTopics?: boolean,
  onClose?: () => void,
  story?: ForwardPopupStory
) {
  const managers = bindManagersToSession(rootScope.managers);
  const session = getManagersSession(managers);
  try {
    await openForwardPopup(session, managers, peerIdMids, _onSelect, noTopics, onClose, story);
  } catch(error) {
    // * no picker came up. An account left behind has nobody to tell
    if(!isSessionLeaving(session)) {
      console.error(error);
      toastNew({langPackKey: 'Error.AnError'});
    }

    onClose?.();
  }
}

async function openForwardPopup(
  session: AccountSession,
  managers: AppManagers,
  peerIdMids: {[fromPeerId: PeerId]: number[]},
  _onSelect: (peerId: PeerId, threadId?: number) => Promise<void> | void,
  noTopics: boolean,
  onClose: () => void,
  story: ForwardPopupStory
) {
  const {default: ForwardUnsent, resolveChatRightsActions, saySent} = await import('@components/popups/forwardUnsent');
  const chatRightsActions: ChatRights[] = story ? ['send_media'] : peerIdMids ? await resolveChatRightsActions(peerIdMids, managers, getMediaFromMessage) : [];
  if(!chatRightsActions.length) {
    chatRightsActions.push('send_plain');
  }

  let canCopyLink = false, messageCount = 0, storyMedia: InputMedia.inputMediaStory, dropSource: () => unknown;
  if(story) {
    messageCount = 1;
    canCopyLink = !!story.link;
    storyMedia = {
      _: 'inputMediaStory',
      id: story.id,
      peer: await managers.appPeersManager.getInputPeerById(story.peerId)
    };
  } else if(peerIdMids) {
    for(const fromPeerId in peerIdMids) {
      const mids = peerIdMids[fromPeerId];
      messageCount += mids.length;
    }

    const fromPeerIdStr = Object.keys(peerIdMids)[0];
    const fromPeerId = fromPeerIdStr.toPeerId();
    const mid = peerIdMids[fromPeerIdStr as any as number][0];
    const firstMessage = await managers.appMessagesManager.getMessageByPeer(fromPeerId, mid) as Message.message;
    canCopyLink = !!firstMessage?.pFlags?.post;
    // * a saved track goes from a message made up for it, which every chat picked for it reads
    if(firstMessage?.pFlags?.fakeForSavedMusic) {
      dropSource = () => managers.appMessagesManager.deleteMessageFromHistoryStorage(fromPeerId, mid);
    }
  }

  const {message_length_max: MAX_MESSAGE_LENGTH} = await managers.apiManager.getConfig();
  const {default: InputFieldMessage} = await import('@components/inputFieldMessage');
  // * another account may be shown by now: the messages and the story are not its to send
  if(isSessionLeaving(session)) {
    onClose?.();
    return;
  }

  const unsent = new ForwardUnsent(() => inputField, getRichValueWithCaret, splitStringByLength);

  const listenerSetter = new ListenerSetter();
  const sendMenuMiddleware = getMiddleware();
  let sendMenu: SendMenu | undefined;
  let silent = false;
  let scheduleDate: number | undefined;
  let scheduleRepeatPeriod: number | undefined;

  // eslint-disable-next-line prefer-const -- referenced by starsState memo created before the popup handle is assigned
  let handle: ReturnType<typeof showPickUserPopup>;
  let finalizingThroughButton = false, closed: boolean;

  let starsStateDispose: () => void;
  const starsState = createRoot((dispose) => {
    starsStateDispose = dispose;

    const [store, set] = createStore({
      messageLength: 0,
      selectedPeers: [] as PeerId[],
      starsTick: 0
    });

    const messageMsgCount = createMemo(() => {
      store.starsTick; // * an edit can leave the length as it was
      return store.messageLength && unsent.countField(MAX_MESSAGE_LENGTH);
    });

    const totalMessages = createMemo(() => messageCount + messageMsgCount());

    const totalStars = createMemo(() => {
      store.starsTick;
      const msgs = totalMessages();
      if(!msgs) return 0;
      const map = handle?.selector?.starsAmountByPeer;
      if(!map) return 0;
      const peers = store.selectedPeers;
      if(!peers.length) return 0;
      let sum = 0;
      for(const peerId of peers) {
        sum += (map.get(peerId) || 0) * (unsent.count('' + peerId, messageMsgCount(), MAX_MESSAGE_LENGTH) ?? msgs);
      }
      return sum;
    });

    return {store, set, totalStars};
  });

  const handleCopyLink = async() => {
    const url = story ? story.link : await buildFragmentLinkURLOrReport(async() => {
      const fromPeerIdStr = Object.keys(peerIdMids)[0];
      const fromPeerId = fromPeerIdStr.toPeerId();
      const mid = peerIdMids[fromPeerIdStr as any as number][0];
      const username = await rootScope.managers.appPeersManager.getPeerUsername(fromPeerId);
      const msgId = getServerMessageId(mid);
      return username ?
        {type: 2, username, messageId: BigInt(msgId)} :
        {type: 3, channelId: BigInt(fromPeerId.toChatId()), messageId: BigInt(msgId)};
    }, () => toastNew({langPackKey: 'Error.AnError'}));
    if(!url) return;

    copyTextToClipboard(url);
    toastNew({langPackKey: 'LinkCopied'});
    handle.hide();
  };

  const processSingle = async({
    key,
    peerId,
    threadId,
    monoforumThreadId
  }: {
    key: string,
    peerId: number,
    threadId?: number,
    monoforumThreadId?: number
  }, openChat: boolean) => {
    let success: boolean;
    if(openChat) {
      await hotReloadGuard.appImManager.setInnerPeer({peerId, threadId, monoforumThreadId});
      // * the navigation gives up on an account switch, and the chat shown then is not the one tapped
      if(isSessionLeaving(session)) return;
      hotReloadGuard.appImManager.chat.input.initMessagesForward(peerIdMids);
      // * told once the composer holds the forward: a chat that did not open leaves it to be taken back
      await _onSelect?.(peerId);
    } else {
      await _onSelect?.(peerId);
      success = await unsent.send(key, (leftover) => ChatInput.sendMessageWithForward({
        inputField,
        keepForwardSources: true,
        sendingParams: {
          peerId,
          threadId,
          // * the direct messages thread picked: a shared story has always gone there, a forward is
          // * left as it was
          replyToMonoforumPeerId: storyMedia ? monoforumThreadId : undefined,
          silent: silent || undefined,
          scheduleDate: scheduleDate || undefined,
          scheduleRepeatPeriod: scheduleRepeatPeriod || undefined
        },
        forwarding: peerIdMids,
        media: storyMedia,
        slowModeParams: {
          peerId,
          // * a story picked with one click while "Copy Link" stands in for the field: the hint goes over that
          element: btnRef?.isConnected ? btnRef : copyLinkRef,
          managers
        },
        ...leftover
      }));
    }

    return success;
  };

  // * what is taken off over the topics of a forum stays on the list behind them until they are left
  const getPicked = () => {
    const selectors = handle?.selectors;
    return selectors?.[selectors.length - 1]?.getSelected() ?? [];
  };

  const updateSendMenuPeerParams = () => {
    if(!sendMenu) return;
    const selected = getPicked();
    const peerIds = selected.filter((k): k is PeerId => k.isPeerId());
    const allSelf = peerIds.length > 0 && peerIds.every((p) => p === rootScope.myId);
    const peerId = allSelf ?
      rootScope.myId :
      (peerIds.find((p) => p !== rootScope.myId) ?? rootScope.myId);
    const map = handle?.selector?.starsAmountByPeer;
    const isPaid = map ? peerIds.some((p) => (map.get(p) || 0) > 0) : false;
    sendMenu.setPeerParams({peerId, isPaid});
  };

  const setupSendMenu = (btn: HTMLElement) => {
    if(!btn) return;
    sendMenuMiddleware.clean();

    sendMenu = new SendMenu({
      onSilentClick: () => {
        silent = true;
        finalizingThroughButton = true;
        handle.finalize();
      },
      onScheduleClick: () => {
        showScheduleSendingPopup({
          onPick: (timestamp, repeatPeriod) => {
            scheduleDate = timestamp;
            scheduleRepeatPeriod = repeatPeriod;
            finalizingThroughButton = true;
            handle.finalize();
          },
          canSendWhenOnline: false
        });
      },
      onSendWhenOnlineClick: () => {
        scheduleDate = SEND_WHEN_ONLINE_TIMESTAMP;
        finalizingThroughButton = true;
        handle.finalize();
      },
      canSendWhenOnline: async() => {
        const selected = getPicked();
        const peerIds = selected.filter((k): k is PeerId => k.isPeerId());
        if(peerIds.length !== 1) return false;
        const peerId = peerIds[0];
        if(peerId === rootScope.myId || !peerId.isUser()) return false;
        if(!(await managers.appUsersManager.isUserOnlineVisible(peerId.toUserId()))) {
          return false;
        }
        const user = await managers.appUsersManager.getUser(peerId.toUserId()) as User.user;
        if(user?.pFlags?.bot) return false;
        return user?.status?._ !== 'userStatusOnline';
      },
      middleware: sendMenuMiddleware.get(),
      openSide: 'top-left',
      onContextElement: btn,
      onOpen: () => {
        const peerIds = getPicked().filter((k) => k.isPeerId());
        return peerIds.length > 0;
      }
    });

    updateSendMenuPeerParams();
  };

  // * a chat that did not take the tap comes off what is picked: left there, it would go with the next one
  const openPicked = async(chosen: {key: string, peerId: PeerId}[], open: () => unknown) => {
    try {
      await open();
    } catch(error) {
      console.error(error);
      if(isSessionLeaving(session)) return;
      toastNew({langPackKey: 'Error.AnError'});
      if(!closed) unsent.drop(handle, chosen);
      return false as const;
    }
  };

  let onSelect: Parameters<typeof showPickUserPopup>[0]['onSelect'];
  if(!peerIdMids && _onSelect) {
    onSelect = (chosen) => openPicked(chosen, () => _onSelect(chosen[0].peerId, chosen[0].threadId));
  } else {
    onSelect = async(chosen) => {
      const isSavedMessagesNoText = chosen.length === 1 &&
        chosen[0].peerId === rootScope.myId &&
        !starsState.store.messageLength;
      // * a story has no composer to wait in: it goes at once, as it did from a single pick
      const openChat = !story && chosen.length === 1 && !finalizingThroughButton && !isSavedMessagesNoText;
      if(openChat) {
        return openPicked(chosen, () => processSingle(chosen[0], true));
      }

      return unsent.sendEach(handle, chosen, (item) => processSingle(item, false), report);
    };

    const report = async(batch: {key: string, peerId: PeerId}[], succeeded: typeof batch) => {
      // * what this press asked for is used up: the next tap is a tap again
      finalizingThroughButton = silent = false;
      scheduleDate = scheduleRepeatPeriod = undefined;

      const sentToPeerIds = new Set(succeeded.map(({peerId}) => peerId));
      // * another account may be shown by now: how this one's send went is not said over it
      const isLeft = () => isSessionLeaving(session);
      await saySent(sentToPeerIds, rootScope.myId, story, messageCount, isLeft, wrapPeerTitle, i18n, join, toastNew);
      if(isLeft()) return;

      // * deselect failed
      if(succeeded.length !== batch.length) {
        // * a picker closed meanwhile has nothing to try again from: any failure is said
        if(unsent.threw || (unsent.failed && (closed || !sentToPeerIds.size))) toastNew({langPackKey: 'Error.AnError'});
        if(closed) return;

        const length = unsent.deselect(handle, batch, succeeded, {media: storyMedia, forwarding: peerIdMids});
        if(length !== undefined) starsState.set('messageLength', length);
        starsState.set('starsTick', (t) => t + 1);

        // * the picker stays, to try again
        return false as const;
      }

      dropSource?.();
    };
  }

  let btnRef: HTMLElement, copyLinkRef: HTMLElement, inputField: InputFieldAnimated;
  handle = showPickUserPopup({
    peerType: ['dialogs', 'contacts'],
    onSelect,
    onChange: () => {
      const selected = getPicked();
      const peerIds = selected.filter((k): k is PeerId => k.isPeerId());
      starsState.set('selectedPeers', peerIds);
      updateSendMenuPeerParams();
    },
    multiSelect: 'hidden',
    placeholder: 'ShareModal.Search.ForwardPlaceholder',
    chatRightsActions,
    selfPresence: 'ChatYourSelf',
    useTopics: !noTopics,
    titleLangKey: 'ShareWith',
    showTopPeers: true,
    ...(useIsFrozen() && {
      getMoreCustom: async() => {
        const appConfig = useAppConfig();
        const peer = await rootScope.managers.appUsersManager.resolveUsername(appConfig.freeze_appeal_url.split('/').pop());
        return {
          result: [peer.id.toPeerId(peer._ !== 'user')],
          isEnd: true
        };
      },
      peerType: ['custom'],
      noSearch: true,
      headerLangPackKey: 'Forward'
    }),
    footer: ({multiSelect}) => {
      const hasMessage = () => !!starsState.store.messageLength;
      const showCopyLink = () => canCopyLink && multiSelect() === 'hidden' && !hasMessage();
      const isFooterHidden = () => !canCopyLink && multiSelect() === 'hidden' && !hasMessage();
      return (
        <div class={classNames('popup-forward-footer-content', isFooterHidden() && 'is-hidden')}>
          <Animated type="cross-fade" itemClass="popup-forward-footer-item">
            <Show
              when={showCopyLink()}
              fallback={
                <InputFieldMessage
                  btnProps={{
                    ref: (ref) => {
                      btnRef = ref;
                      setupSendMenu(ref);
                    },
                    onClick: () => {
                      // * the chats still to go take the options of the press under way
                      if(unsent.sending) return;
                      finalizingThroughButton = true;
                      handle.finalize();
                    }
                  }}
                  ref={(ref) => inputField = ref}
                  listenerSetter={listenerSetter}
                  onInput={(_hasValue, length) => {
                    starsState.set('messageLength', length);
                    starsState.set('starsTick', (t) => t + 1);
                  }}
                  stars={starsState.totalStars}
                />
              }
            >
              <PopupElement.FooterButton ref={(ref) => copyLinkRef = ref} callback={handleCopyLink}>
                {i18n('CopyLink')}
              </PopupElement.FooterButton>
            </Show>
          </Animated>
        </div>
      );
    },
    onClose: () => {
      closed = true;
      listenerSetter.removeAll();
      sendMenuMiddleware.destroy();
      starsStateDispose?.();
      handle.selector && (handle.selector.onStarsAmountUpdate = undefined);
      onClose?.();
    },
    btnConfirmOnEnter: () => btnRef
  });

  if(handle.selector) {
    handle.selector.onStarsAmountUpdate = () => {
      starsState.set('starsTick', (t) => t + 1);
    };
  }
}
