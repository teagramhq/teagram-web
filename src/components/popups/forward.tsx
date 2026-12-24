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
import {InputMedia, Message} from '@layer';
import getRichValueWithCaret from '@helpers/dom/getRichValueWithCaret';
import {getChatInputEditor} from '@components/chat/inputEditor/registry';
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
  const {default: ForwardUnsent, canWaitForOnline, forwardInto, getSendMenuPeer, resolveChatRightsActions} = await import('@components/popups/forwardUnsent');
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

  const unsent = new ForwardUnsent(() => inputField, getRichValueWithCaret, splitStringByLength, getChatInputEditor);
  // * another account may be shown by now
  const isLeft = () => isSessionLeaving(session);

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

    const totalStars = createMemo(() => {
      store.starsTick; // * an edit can leave the length as it was
      const fieldCount = store.messageLength && unsent.countField(MAX_MESSAGE_LENGTH);
      return unsent.countStars(handle?.selector?.starsAmountByPeer, store.selectedPeers, messageCount + fieldCount, fieldCount, MAX_MESSAGE_LENGTH);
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

  const report = (batch: {key: string, peerId: PeerId}[], succeeded: typeof batch) => {
    // * what this press asked for is used up: the next tap is a tap again
    finalizingThroughButton = silent = false;
    scheduleDate = scheduleRepeatPeriod = undefined;

    return unsent.finish(
      handle, batch, succeeded, {media: storyMedia, forwarding: peerIdMids}, story, messageCount, rootScope.myId,
      isLeft, () => closed,
      (length) => {
        if(length !== undefined) starsState.set('messageLength', length);
        starsState.set('starsTick', (t) => t + 1);
      },
      dropSource, wrapPeerTitle, i18n, join, toastNew
    );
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
  }) => {
    await _onSelect?.(peerId);
    return unsent.send(key, (leftover) => ChatInput.sendMessageWithForward({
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
  };

  // * what is taken off over the topics of a forum stays on the list behind them until they are left
  const getPicked = () => {
    const selectors = handle?.selectors;
    return selectors?.[selectors.length - 1]?.getSelected() ?? [];
  };

  const getPickedPeers = () => getPicked().filter((k): k is PeerId => k.isPeerId());

  const updateSendMenuPeerParams = () => {
    sendMenu?.setPeerParams(getSendMenuPeer(getPickedPeers(), rootScope.myId, handle?.selector?.starsAmountByPeer));
  };

  // * a send through the button or its menu goes at once, to whatever is picked
  const press = () => {
    finalizingThroughButton = true;
    handle.finalize();
  };

  const setupSendMenu = (btn: HTMLElement) => {
    if(!btn) return;
    sendMenuMiddleware.clean();

    sendMenu = new SendMenu({
      onSilentClick: () => {
        silent = true;
        press();
      },
      onScheduleClick: () => {
        showScheduleSendingPopup({
          onPick: (timestamp, repeatPeriod) => {
            scheduleDate = timestamp;
            scheduleRepeatPeriod = repeatPeriod;
            press();
          },
          canSendWhenOnline: false
        });
      },
      onSendWhenOnlineClick: () => {
        scheduleDate = SEND_WHEN_ONLINE_TIMESTAMP;
        press();
      },
      canSendWhenOnline: () => canWaitForOnline(getPickedPeers(), rootScope.myId, managers),
      middleware: sendMenuMiddleware.get(),
      openSide: 'top-left',
      onContextElement: btn,
      onOpen: () => getPickedPeers().length > 0
    });

    updateSendMenuPeerParams();
  };

  const openPicked = (chosen: {key: string, peerId: PeerId}[], open: () => unknown) =>
    unsent.open(handle, chosen, open, isLeft, () => closed, toastNew);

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
        return openPicked(chosen, async() => {
          if(!await forwardInto(hotReloadGuard.appImManager, chosen[0], peerIdMids, isLeft)) return;
          // * told once the composer holds the forward: a chat that did not open leaves it to be taken back
          await _onSelect?.(chosen[0].peerId);
        });
      }

      return unsent.sendEach(handle, chosen, processSingle, report);
    };
  }

  let btnRef: HTMLElement, copyLinkRef: HTMLElement, inputField: InputFieldAnimated;
  handle = showPickUserPopup({
    peerType: ['dialogs', 'contacts'],
    onSelect,
    onChange: () => {
      starsState.set('selectedPeers', getPickedPeers());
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
                      if(!unsent.sending) press();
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
      onClose && unsent.afterOpening(onClose);
    },
    btnConfirmOnEnter: () => btnRef
  });

  if(handle.selector) {
    handle.selector.onStarsAmountUpdate = () => {
      starsState.set('starsTick', (t) => t + 1);
    };
  }
}
