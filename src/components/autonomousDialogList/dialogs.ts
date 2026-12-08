import {createEffect, createRoot, untrack} from 'solid-js';
import {Dialog} from '@appManagers/appMessagesManager';
import {FOLDER_ID_ALL, FOLDER_ID_ARCHIVE, REAL_FOLDERS} from '@appManagers/constants';
import getLinkedCommunityId from '@appManagers/utils/communities/getLinkedCommunityId';
import isCollapsedCommunity from '@appManagers/utils/communities/isCollapsedCommunity';
import getDialogIndex from '@appManagers/utils/dialogs/getDialogIndex';
import getDialogIndexKey from '@appManagers/utils/dialogs/getDialogIndexKey';
import {isDialog, isForumTopic} from '@appManagers/utils/dialogs/isDialog';
import getServerMessageId from '@appManagers/utils/messageId/getServerMessageId';
import {setRollingText} from '@components/animatedCounter';
import ArchiveDialog, {createArchiveDialogState, DisposableArchiveDialogState} from '@components/archiveDialog';
import {AutonomousDialogListBase, BaseConstructorArgs, LoadDialogsInnerArgs} from '@components/autonomousDialogList/base';
import {BADGE_TRANSITION_TIME} from '@components/autonomousDialogList/constants';
import groupCallActiveIcon from '@components/groupCallActiveIcon';
import Scrollable from '@components/scrollable';
import SetTransition from '@components/singleTransition';
import SortedDialogList, {
  CustomPinnedDialog,
  CustomSortedDialog
} from '@components/sortedDialogList';
import {
  createCommunityDialogListElement
} from '@components/communities/communityDialog';
import IS_GROUP_CALL_SUPPORTED from '@environment/groupCallSupport';
import namedPromises from '@helpers/namedPromises';
import noop from '@helpers/noop';
import {Chat, Message} from '@layer';
import apiManagerProxy from '@lib/apiManagerProxy';
import {AppDialogsManager} from '@lib/appDialogsManager';
import {DialogDom} from '@components/dialogElement';
import rootScope, {type BroadcastEvents, type ChatUpdateOptions, type DialogsMultiupdateOptions} from '@lib/rootScope';
import shouldReconcileEmptyChannelDialog from '@components/autonomousDialogList/shouldReconcileEmptyChannelDialog';
import SolidJSHotReloadGuardProvider from '@lib/solidjs/hotReloadGuardProvider';
import {runWithHotReloadGuard} from '@lib/solidjs/runWithHotReloadGuard';
import useChatListUnreadOnly from '@stores/chatListUnreadOnly';
import {FilterType} from '@lib/storages/dialogs';
import {useCommunityDialogs} from '@stores/communities';
import {usePeers} from '@stores/peers';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';

const [unreadOnly] = useChatListUnreadOnly();


type ConstructorArgs = BaseConstructorArgs & {
  filterId: number;
};

type CommunityProjection = {
  communityId: ChatId,
  dialogs: Array<{
    peerId: PeerId,
    folderId: number,
    filterIndex?: number
  }>,
  pinned: boolean,
  pinnedOrderIndex: number,
  pinnedOrderLength: number,
  sortDate: number
};

// A hidden peer that only moves between folders shifts a real folder's count:
// it leaves the count of the folder it came from and joins the one it went to.
// Peers that appear or disappear from the projection are already accounted for
// by the total-count offset, so they contribute nothing here.
export function getCommunityProjectionFolderCountDelta(
  previousPeerFolderIds: ReadonlyMap<PeerId, number>,
  nextPeerFolderIds: ReadonlyMap<PeerId, number>,
  folderId: number
) {
  let delta = 0;
  for(const [peerId, previousFolderId] of previousPeerFolderIds) {
    const nextFolderId = nextPeerFolderIds.get(peerId);
    if(
      nextFolderId === undefined ||
      nextFolderId === previousFolderId
    ) {
      continue;
    }

    if(previousFolderId === folderId) {
      --delta;
    }
    if(nextFolderId === folderId) {
      ++delta;
    }
  }

  return delta;
}

export class AutonomousDialogList extends AutonomousDialogListBase<Dialog> {
  protected filterId: number;
  private archiveDialogState?: DisposableArchiveDialogState;
  private customPinnedDialog?: CustomPinnedDialog;
  private communityProjectionDispose?: () => void;
  private communityProjectionRows = new Map<ChatId, CustomSortedDialog>();
  private communityProjectionSnapshot: CommunityProjection[] = [];
  private communityProjectionPromise = Promise.resolve();
  private communityProjectionGeneration = 0;
  private projectedPeerIds = new Set<PeerId>();
  private projectedPeerFolderIds = new Map<PeerId, number>();
  private filterPinnedPeerIds = new Set<PeerId>();
  private communityProjectionDestroyed = false;
  // * while the list shows only unread chats: the folder's chats that have been unread since it was
  // * built, from its counter (`folder_unread`). One read meanwhile stays until the list is built
  // * again - kept here, not by the rows the list holds, which it drops far out of sight
  private keptPeerIds: Set<PeerId>;
  // * which build of the list the set is of: every `clear` starts another
  private keptBuild = 0;
  private emptyChannelDialogReconcileDisposers = new Map<PeerId, () => void>();
  private emptyChannelDialogReconcilePromises = new Map<PeerId, Promise<void>>();
  private emptyChannelDialogReconcileRequested = new Set<PeerId>();
  private emptyChannelDialogReconcileUpdatingDialogs = new Set<PeerId>();
  private emptyChannelDialogReconcileGeneration = 0;

  constructor({filterId, ...args}: ConstructorArgs) {
    super(args);

    this.filterId = filterId;

    if(filterId === FOLDER_ID_ALL) {
      this.customPinnedDialog = new CustomPinnedDialog({
        render: () => {
          const element = new ArchiveDialog;
          element.HotReloadGuard = SolidJSHotReloadGuardProvider;

          element.feedProps({
            state: this.archiveDialogState.state
          });

          return element;
        }
      });

      this.archiveDialogState = runWithHotReloadGuard(() => createArchiveDialogState({
        onHasArchiveDialogChanged: (hasDialogs) => {
          this.onHasArchiveDialogChanged(hasDialogs);
        }
      }));
    }

    this.needPlaceholderAtFirstTime = true;

    this.listenerSetter.add(rootScope)('peer_typings', async({peerId, typings}) => {
      const [dialog, isForum] = await Promise.all([
        this.managers.appMessagesManager.getDialogOnly(peerId),
        this.managers.appPeersManager.isForum(peerId)
      ]);

      if(!dialog || isForum) return;

      if(typings.length) {
        this.setTyping(dialog);
      } else {
        this.unsetTyping(dialog);
      }
    });

    this.listenerSetter.add(rootScope)('user_update', async(userId, options) => {
      if(!this.isActive) {
        return;
      }

      const peerId = userId.toPeerId();
      const dialogElement = this.getDialogElement(peerId);
      if(!dialogElement) {
        return;
      }

      // * the row offers its bot's main mini app only while the bot has one (setUnreadMessages)
      if(
        dialogElement.hasBotMainApp !== undefined &&
        dialogElement.hasBotMainApp !== !!apiManagerProxy.getUser(userId)?.pFlags?.bot_has_main_app
      ) {
        this.managers.appMessagesManager.getDialogOnly(peerId).then((dialog) => {
          if(dialog) this.appDialogsManager.setUnreadMessagesN({dialog, dialogElement});
        });
      }

      const status = options?.statusFromWorker ?
        options.status :
        await this.managers.appUsersManager.getUserStatus(userId);
      const online = status?._ === 'userStatusOnline';
      this.setOnlineStatus(dialogElement.dom.avatarEl.node, online);
    });

    this.listenerSetter.add(rootScope)('chat_update', (chatId, options) => this.handleChatUpdate(chatId, options));

    this.listenerSetter.add(rootScope)('dialog_flush', ({dialog}) => {
      if(!this.isActive || !dialog) {
        return;
      }

      this.updateDialog(dialog);
    });

    // Desktop repaints the chat-list row on every streamed revision
    // (HistoryStreamedDrafts::update -> HistoryItem::invalidateChatListEntry), so the row
    // previews the text as it arrives. A streamed draft never becomes the dialog's
    // top_message here, so pass it explicitly; passing nothing falls back to the real last
    // message, which is what the row must show again once the draft is gone.
    const setStreamedMessagePreview = async(peerId: PeerId, message?: Message.message) => {
      if(!this.isActive) {
        return;
      }

      const dialog = await this.managers.appMessagesManager.getDialogOnly(peerId);
      if(!dialog || !this.isActive) {
        return;
      }

      const dialogElement = this.getDialogElement(this.getDialogKey(dialog));
      if(!dialogElement) {
        return;
      }

      this.appDialogsManager.setLastMessageN({
        dialog,
        dialogElement,
        lastMessage: message,
        setUnread: true
      });
    };

    this.listenerSetter.add(rootScope)('streamed_message_update', ({draft, message}) => {
      setStreamedMessagePreview(draft.peerId, message);
    });

    // 'remove' has nothing else behind it — without this the row would keep previewing a
    // draft that has expired. 'finalize' is followed by the ordinary new-message pipeline,
    // but refreshing here too costs nothing and closes the gap until it runs.
    this.listenerSetter.add(rootScope)('streamed_message_remove', ({draft}) => {
      setStreamedMessagePreview(draft.peerId);
    });

    this.listenerSetter.add(rootScope)('streamed_message_finalize', ({draft}) => {
      setStreamedMessagePreview(draft.peerId);
    });

    this.listenerSetter.add(rootScope)('dialogs_multiupdate', (dialogs, options) => this.handleDialogsMultiupdate(dialogs, options));

    this.listenerSetter.add(rootScope)('dialog_drop', (dialog) => {
      if(!this.isActive || !isDialog(dialog)) {
        return;
      }

      const key = this.getDialogKey(dialog);
      this.sortedList.cancelPending(key);
      if(
        REAL_FOLDERS.has(this.filterId) &&
        this.projectedPeerIds.has(dialog.peerId) &&
        !this.sortedList.has(key)
      ) {
        this.sortedList.adjustTotalCount(-1);
      } else {
        this.deleteDialogByKey(key);
      }
      this.appDialogsManager.processContact(dialog.peerId);
    });

    this.listenerSetter.add(rootScope)('dialog_unread', ({dialog}) => {
      if(!this.isActive || !isDialog(dialog)) {
        return;
      }

      this.updateDialog(dialog);
    });

    // * a chat that turns unread joins a list of unread ones, and one that is read stays in it until
    // * the list is built again - the chat just opened does not slip away from under the pointer.
    // * The counter is updated after the dialog is, so the chat is added from here
    this.listenerSetter.add(rootScope)('folder_unread', (folder) => {
      const kept = this.keptPeerIds;
      if(folder.id !== this.filterId || !kept) {
        return;
      }

      const added = [...folder.unreadPeerIds].filter((peerId) => !kept.has(peerId));
      added.forEach((peerId) => kept.add(peerId));
      if(!this.isActive || !added.length) {
        return;
      }

      if(this.communityProjectionSnapshot.length) {
        void this.scheduleCommunityProjection().catch(noop);
      }

      for(const peerId of added) {
        this.managers.appMessagesManager.getDialogOnly(peerId).then((dialog) => {
          if(dialog && this.keptPeerIds === kept) {
            this.updateDialog(dialog);
          }
        });
      }
    });

    this.listenerSetter.add(rootScope)('dialog_notify_settings', (dialog) => {
      if(!this.isActive || !isDialog(dialog)) {
        return;
      }

      this.updateDialog(dialog);
    });

    this.listenerSetter.add(rootScope)('dialog_draft', ({dialog, drop, peerId}) => {
      if(!this.isActive || isForumTopic(dialog)) {
        return;
      }

      if(drop) {
        this.deleteDialog(dialog);
      } else {
        this.updateDialog(dialog);
      }

      this.appDialogsManager.processContact(peerId);
    });

    this.listenerSetter.add(rootScope)('filter_update', async(filter) => {
      const managers = bindManagersToSession(this.managers);
      if(filter.id === this.filterId && !REAL_FOLDERS.has(filter.id)) {
        this.filterPinnedPeerIds = new Set(filter.pinnedPeerIds);
        await this.scheduleCommunityProjection();
      }
      if(this.isActive && filter.id === this.filterId && !REAL_FOLDERS.has(filter.id)) {
        const dialogs = await managers.dialogsStorage.getCachedDialogs(true);
        await this.validateListForFilter();
        for(let i = 0, length = dialogs.length; i < length; ++i) {
          const dialog = dialogs[i];
          this.updateDialog(dialog);
        }

        if(this.appDialogsManager.filterId === this.filterId) {
          this.appDialogsManager.fetchChatlistUpdates?.();
        }
      }
    });

    this.listenerSetter.add(rootScope)('auto_delete_period_update', ({peerId, period}) => {
      this.getDialogElement(peerId)?.dom?.avatarEl?.setAutoDeletePeriod(period);
    });
  }

  private get isActive() {
    return this.appDialogsManager.xd === this;
  }

  // * read untracked: the list changes by being built again (`appDialogsManager.setUnreadOnly`),
  // * not by an effect that happened to read it - the archive row's would put it back at once
  private get isUnreadOnly() {
    return this.filterId !== FOLDER_ID_ARCHIVE && untrack(unreadOnly);
  }

  // * the chats the list lets in while it shows only some of the folder's, for stepping between them
  public getShownPeerIds() {
    return this.isUnreadOnly ? [...this.keptPeerIds ?? []] : undefined;
  }

  private handleDialogsMultiupdate(dialogs: BroadcastEvents['dialogs_multiupdate'], options?: DialogsMultiupdateOptions) {
    if(!this.isActive) return;

    for(const [peerId, {dialog}] of dialogs) {
      if(!isDialog(dialog)) continue;
      this.updateDialog(dialog);
      this.appDialogsManager.processContact?.(peerId.toPeerId());
    }

    this.reconcileWatchedEmptyChannelDialogs(options?.reconcilePeerIds ?? dialogs.keys());
  }

  public handleChatUpdate(chatId: ChatId, options?: ChatUpdateOptions) {
    const peerId = chatId.toPeerId(true);
    if(shouldReconcileEmptyChannelDialog(options) && this.isActive && !this.sortedList.has(peerId)) {
      const channel = apiManagerProxy.getPeer(peerId) as Chat;
      if(
        channel?._ === 'channel' &&
        !channel.pFlags?.left &&
        !(channel as any).pFlags?.kicked
      ) {
        this.watchForEmptyChannelDialog(peerId);
      }
    }

    this.processDialogForCallStatus(peerId);
  }

  private watchForEmptyChannelDialog(peerId: PeerId) {
    if(
      !this.isActive ||
      this.sortedList.has(peerId) ||
      this.emptyChannelDialogReconcileUpdatingDialogs.has(peerId)
    ) {
      return;
    }

    if(!this.emptyChannelDialogReconcileDisposers.has(peerId)) {
      const dispose = createRoot((dispose) => {
        createEffect(() => {
          if(usePeers()[peerId]) {
            this.requestEmptyChannelDialogReconcile(peerId);
          }
        });
        return dispose;
      });
      this.emptyChannelDialogReconcileDisposers.set(peerId, dispose);
    }

    this.requestEmptyChannelDialogReconcile(peerId);
  }

  private reconcileWatchedEmptyChannelDialogs(peerIds?: Iterable<PeerId>) {
    const candidates = peerIds ? new Set(peerIds) : this.emptyChannelDialogReconcileDisposers.keys();
    for(const peerId of candidates) {
      if(this.emptyChannelDialogReconcileDisposers.has(peerId)) this.requestEmptyChannelDialogReconcile(peerId);
    }
  }

  private async reconcileCachedEmptyChannelDialogs() {
    if(!this.isActive) {
      return;
    }

    const dialogs = await this.managers.dialogsStorage.getCachedDialogs(true);
    if(!this.isActive) {
      return;
    }

    for(const dialog of dialogs) {
      if(
        dialog.peer?._ === 'peerChannel' &&
        !getServerMessageId(dialog.top_message) &&
        !dialog.draft &&
        !this.sortedList.has(dialog.peerId)
      ) {
        this.watchForEmptyChannelDialog(dialog.peerId);
      }
    }
  }

  private requestEmptyChannelDialogReconcile(peerId: PeerId) {
    void this.reconcileEmptyChannelDialog(peerId).catch(noop);
  }

  private reconcileEmptyChannelDialog(peerId: PeerId) {
    const pending = this.emptyChannelDialogReconcilePromises.get(peerId);
    if(pending) {
      this.emptyChannelDialogReconcileRequested.add(peerId);
      return pending;
    }

    const generation = this.emptyChannelDialogReconcileGeneration;
    const promise = Promise.resolve().then(async() => {
      try {
        do {
          this.emptyChannelDialogReconcileRequested.delete(peerId);
          await this.reconcileEmptyChannelDialogOnce(peerId, generation);
        } while(
          this.emptyChannelDialogReconcileRequested.has(peerId) &&
          generation === this.emptyChannelDialogReconcileGeneration &&
          this.isActive &&
          !this.sortedList.has(peerId) &&
          this.emptyChannelDialogReconcileDisposers.has(peerId)
        );
      } finally {
        this.emptyChannelDialogReconcileRequested.delete(peerId);
        if(this.emptyChannelDialogReconcilePromises.get(peerId) === promise) {
          this.emptyChannelDialogReconcilePromises.delete(peerId);
        }
      }
    });
    this.emptyChannelDialogReconcilePromises.set(peerId, promise);
    return promise;
  }

  private async reconcileEmptyChannelDialogOnce(peerId: PeerId, generation: number) {
    const managers = bindManagersToSession(this.managers);
    if(!this.isActive || this.sortedList.has(peerId)) {
      this.stopWatchingEmptyChannelDialog(peerId);
      return;
    }

    const peer = usePeers()[peerId];
    if(!peer) {
      return;
    }
    if(peer._ !== 'channel' || peer.pFlags?.left || (peer as any).pFlags?.kicked) {
      this.stopWatchingEmptyChannelDialog(peerId);
      return;
    }

    let dialog = await managers.appMessagesManager.getDialogOnly(peerId);
    if(!dialog) {
      // Membership updates can arrive before a dialog is cached for an empty channel.
      dialog = await managers.appMessagesManager.reloadConversation(peerId) ||
        await managers.appMessagesManager.getDialogOnly(peerId);
    }
    if(generation !== this.emptyChannelDialogReconcileGeneration) {
      return;
    }
    if(!this.isActive || this.sortedList.has(peerId)) {
      this.stopWatchingEmptyChannelDialog(peerId);
      return;
    }
    if(!dialog) {
      return;
    }

    const currentPeer = usePeers()[peerId];
    if(!currentPeer || currentPeer._ !== 'channel' || currentPeer.pFlags?.left || (currentPeer as any).pFlags?.kicked) {
      this.stopWatchingEmptyChannelDialog(peerId);
      return;
    }
    if(dialog.peer?._ !== 'peerChannel' || getServerMessageId(dialog.top_message) || dialog.draft) {
      this.stopWatchingEmptyChannelDialog(peerId);
      return;
    }

    this.emptyChannelDialogReconcileUpdatingDialogs.add(peerId);
    try {
      this.updateDialog(dialog);
    } finally {
      this.emptyChannelDialogReconcileUpdatingDialogs.delete(peerId);
    }
    if(this.sortedList.has(peerId)) {
      this.stopWatchingEmptyChannelDialog(peerId);
    }
  }

  private stopWatchingEmptyChannelDialog(peerId: PeerId) {
    this.emptyChannelDialogReconcilePromises.delete(peerId);
    this.emptyChannelDialogReconcileRequested.delete(peerId);
    this.emptyChannelDialogReconcileUpdatingDialogs.delete(peerId);
    const dispose = this.emptyChannelDialogReconcileDisposers.get(peerId);
    this.emptyChannelDialogReconcileDisposers.delete(peerId);
    dispose?.();
  }

  private clearEmptyChannelDialogReconciliations() {
    ++this.emptyChannelDialogReconcileGeneration;
    this.emptyChannelDialogReconcilePromises.clear();
    this.emptyChannelDialogReconcileRequested.clear();
    this.emptyChannelDialogReconcileUpdatingDialogs.clear();
    for(const dispose of this.emptyChannelDialogReconcileDisposers.values()) {
      dispose();
    }
    this.emptyChannelDialogReconcileDisposers.clear();
  }

  public getRectFromForPlaceholder() {
    return this.filterId === FOLDER_ID_ARCHIVE ? this.appDialogsManager.chatsContainer : this.appDialogsManager.folders.container;
  }

  protected getFilterId() {
    return this.filterId;
  }

  protected getFilterType() {
    return FilterType.Folder;
  }

  public setOnlineStatus(element: HTMLElement, online: boolean) {
    const className = 'is-online';
    const hasClassName = element.classList.contains(className);
    !hasClassName && online && element.classList.add(className);
    SetTransition({
      element: element,
      className: 'is-visible',
      forwards: online,
      duration: 250,
      onTransitionEnd: online ? undefined : () => {
        element.classList.remove(className);
      },
      useRafs: online && !hasClassName ? 2 : 0
    });
  }

  public generateScrollable(filter: Parameters<AppDialogsManager['addFilter']>[0]) {
    const filterId = filter.id;
    const pinnedPeerIds = (
      filter as typeof filter & {pinnedPeerIds?: PeerId[]}
    ).pinnedPeerIds;
    this.filterPinnedPeerIds = new Set(pinnedPeerIds || []);
    const scrollable = new Scrollable(null, 'CL', 500);
    scrollable.container.dataset.filterId = '' + filterId;

    const indexKey = getDialogIndexKey(filter.localId);
    const sortedDialogList = new SortedDialogList({
      appDialogsManager: this.appDialogsManager,
      managers: rootScope.managers,
      log: this.log,
      scrollable: scrollable,
      indexKey,
      requestItemForIdx: this.requestItemForIdx,
      onListShrinked: this.onListShrinked,
      itemSize: 72,
      folderTagsFilterId: filterId,
      onListLengthChange: () => {
        scrollable.onSizeChange();
        this.appDialogsManager.onListLengthChange?.();
      }
    });


    this.scrollable = scrollable;
    this.sortedList = sortedDialogList;
    this.setIndexKey(indexKey);
    this.bindScrollable();
    this.setupCommunityProjection();

    // a press on a chat row opens the chat, so the pinned block is dragged only in the mode where it
    // does not - the one the rows are selected in (Android reorders its pins there too). Not among
    // unread chats only: the order of the pins that are shown is not the order of all of them
    this.attachPinnedReorder(() => this.appDialogsManager.selection.isSelecting && !this.isUnreadOnly);

    // list.classList.add('hide');
    // scrollable.container.style.backgroundColor = '#' + (Math.random() * (16 ** 6 - 1) | 0).toString(16);

    return {scrollable, list: sortedDialogList.list};
  }

  public testDialogForFilter(dialog: Dialog) {
    const collapsedCommunityId = this.getCollapsedCommunityId(dialog.peerId);
    if(
      collapsedCommunityId &&
      (
        REAL_FOLDERS.has(this.filterId) ||
        !this.filterPinnedPeerIds.has(dialog.peerId)
      )
    ) {
      return false;
    }

    if(!REAL_FOLDERS.has(this.filterId) ? getDialogIndex(dialog, this.indexKey) === undefined : this.filterId !== dialog.folder_id) {
      return false;
    }

    return !this.isUnreadOnly || !!this.keptPeerIds?.has(dialog.peerId);
  }

  protected async dialogsFetcher(offsetIndex: number, limit: number) {
    if(!this.isUnreadOnly) {
      return super.dialogsFetcher(offsetIndex, limit);
    }

    // * a page that comes back to a list built again since tells nothing about it. And the set comes
    // * with the first page, not before: until then no update adds a row - one added while every
    // * dialog is still loading would cut the first page short
    const build = this.keptBuild;
    const result = await this.managers.dialogsStorage.getUnreadDialogs({
      filterId: this.filterId,
      offsetIndex,
      limit,
      skipMigrated: this.skipMigrated,
      keepPeerIds: this.keptPeerIds && [...this.keptPeerIds]
    });

    if(build === this.keptBuild) {
      const kept = this.keptPeerIds ??= new Set();
      result.unreadPeerIds.forEach((peerId) => kept.add(peerId));
    }

    return result;
  }

  protected async loadDialogsInner({offsetIndex, canFinish}: LoadDialogsInnerArgs) {
    const isFirstLoad = !offsetIndex;

    const unblock = isFirstLoad ? this.sortedList.blockAnimation() : noop;
    try {
      const {result} = await namedPromises({
        result: super.loadDialogsInner({
          offsetIndex,
          removePlaceholder: false,
          canFinish
        }),
        _ignore: this.ensureArchiveDialogHydrated()
      });

      await this.scheduleCommunityProjection();
      await this.reconcileCachedEmptyChannelDialogs();
      this.placeholder?.detach(this.sortedList.itemsLength());

      return {
        ...result,
        totalCount: this.sortedList.itemsLength()
      };
    } finally {
      unblock();
    }
  }

  private async ensureArchiveDialogHydrated() {
    if(!this.archiveDialogState) return;

    const promise = this.archiveDialogState.state.ensureHydrated();
    if(!promise) {
      await this.onHasArchiveDialogChanged(this.archiveDialogState.hasArchiveDialog());
      return;
    }

    const ackedResult = await promise;
    if(!ackedResult.cached) return;

    return ackedResult.result;
  }

  private setupCommunityProjection() {
    if(this.communityProjectionDispose) {
      return;
    }

    this.communityProjectionDispose = createRoot((dispose) => {
      const peers = usePeers();
      const communityDialogs = useCommunityDialogs();

      createEffect(() => {
        const projection: CommunityProjection[] = [];
        for(const id of Object.keys(communityDialogs)) {
          const communityId = id.toChatId();
          // read unconditionally: this runs in an effect, and short-circuiting past the
          // peer would drop its subscription
          const community = peers[communityId.toPeerId(true)];
          const dialog = communityDialogs[communityId];
          if(!dialog || !isCollapsedCommunity(community)) {
            continue;
          }

          projection.push({
            communityId,
            dialogs: dialog.dialogs
            .filter((dialog) => {
              return dialog.migratedTo === undefined;
            })
            .map((dialog) => ({
              peerId: dialog.peerId,
              folderId: dialog.folder_id,
              filterIndex: getDialogIndex(dialog, this.indexKey)
            })),
            pinned: !!dialog.pFlags.pinned,
            pinnedOrderIndex: dialog.pinnedOrderIndex,
            pinnedOrderLength: dialog.pinnedOrderLength,
            sortDate: dialog.sortDate
          });
        }

        this.communityProjectionSnapshot = projection;
        void this.scheduleCommunityProjection().catch(noop);
      });

      return dispose;
    });
  }

  private getCollapsedCommunityId(peerId: PeerId) {
    const communityId = getLinkedCommunityId(apiManagerProxy.getPeer(peerId));
    if(!communityId) {
      return;
    }

    const communityDialog = apiManagerProxy.getCommunityDialog(communityId);
    return communityDialog &&
      isCollapsedCommunity(apiManagerProxy.getChat(communityId)) ?
      communityId :
      undefined;
  }

  private scheduleCommunityProjection() {
    if(
      this.communityProjectionDestroyed ||
      !this.sortedList
    ) {
      return Promise.resolve();
    }

    const generation = this.communityProjectionGeneration;
    const canFinish = () => {
      return !this.communityProjectionDestroyed &&
        generation === this.communityProjectionGeneration;
    };
    this.communityProjectionPromise = this.communityProjectionPromise
    .catch(noop)
    .then(async() => {
      if(!canFinish()) {
        return;
      }

      const unblock = this.sortedList.blockAnimation();
      try {
        await this.applyCommunityProjection(
          this.communityProjectionSnapshot,
          canFinish
        );
      } finally {
        unblock();
      }
    }).catch((error) => {
      this.log.error('Community projection failed', error);
      throw error;
    });

    return this.communityProjectionPromise;
  }

  private async applyCommunityProjection(
    projection: CommunityProjection[],
    canFinish: () => boolean
  ) {
    const managers = bindManagersToSession(this.managers);
    if(!canFinish()) {
      return;
    }

    const isUnreadOnly = this.isUnreadOnly;
    const hasCommunityRows = this.filterId === FOLDER_ID_ALL;
    const isInFolder = ({folderId, filterIndex}: CommunityProjection['dialogs'][0]) => {
      return REAL_FOLDERS.has(this.filterId) ? folderId === this.filterId : filterIndex !== undefined;
    };
    // * among unread chats only, a community is shown while one of its chats in the folder has been
    // * unread since the list was built, like a chat
    const rowCommunityIds = new Set(
      projection.filter((item) => {
        return !isUnreadOnly || item.dialogs.some((dialog) => isInFolder(dialog) && this.keptPeerIds?.has(dialog.peerId));
      }).map(({communityId}) => communityId)
    );
    if(hasCommunityRows) {
      for(const [communityId, row] of this.communityProjectionRows) {
        if(rowCommunityIds.has(communityId)) {
          continue;
        }

        this.sortedList.delete(row, false);
        row.destroy();
        this.communityProjectionRows.delete(communityId);
      }
    }

    const hiddenPeerIds = new Set<PeerId>();
    const peerFolderIds = new Map<PeerId, number>();
    const hidePeer = (peerId: PeerId) => {
      this.sortedList.cancelPending(peerId);
      if(this.sortedList.has(peerId)) this.sortedList.delete(peerId, false);
    };
    for(const item of projection) {
      for(const {peerId, folderId, filterIndex} of item.dialogs) {
        peerFolderIds.set(peerId, folderId);
        const hiddenInFilter = REAL_FOLDERS.has(this.filterId) ?
          folderId === this.filterId :
          filterIndex !== undefined &&
            !this.filterPinnedPeerIds.has(peerId);
        if(!hiddenInFilter) continue;

        hiddenPeerIds.add(peerId);
        this.sortedList.cancelPending(peerId);
      }
    }

    for(const item of projection) {
      if(hasCommunityRows && rowCommunityIds.has(item.communityId)) {
        let row = this.communityProjectionRows.get(item.communityId);
        if(!row) {
          row = this.createCommunityProjectionRow(item.communityId);
          this.communityProjectionRows.set(item.communityId, row);
        }

        if(this.sortedList.has(row)) {
          await this.sortedList.update(row, canFinish);
        } else {
          await this.sortedList.add(row, canFinish);
        }
        if(!canFinish()) {
          return;
        }
      }

      for(const dialog of item.dialogs) {
        const {peerId, folderId} = dialog;
        peerFolderIds.set(peerId, folderId);
        const hiddenInFilter = isInFolder(dialog) &&
          (REAL_FOLDERS.has(this.filterId) || !this.filterPinnedPeerIds.has(peerId));
        if(!hiddenInFilter) {
          continue;
        }

        hiddenPeerIds.add(peerId);
        if(this.sortedList.has(peerId)) {
          this.sortedList.delete(peerId, false);
        }
      }
    }

    for(const peerId of this.projectedPeerIds) {
      if(hiddenPeerIds.has(peerId)) {
        continue;
      }

      const dialog = await managers.appMessagesManager
      .getDialogOnly(peerId);
      if(!canFinish()) {
        return;
      }
      if(
        dialog &&
        this.testDialogForFilter(dialog) &&
        this.canUpdateDialog(dialog) &&
        !this.sortedList.has(peerId)
      ) {
        await this.sortedList.add(peerId, canFinish);
        if(!canFinish()) {
          return;
        }
      }
    }

    // * among unread chats only, the count is of the chats kept (`keptPeerIds`): a chat that was
    // * never unread moving between folders shifts nothing in it
    const folderCountDelta = REAL_FOLDERS.has(this.filterId) && !isUnreadOnly ?
      getCommunityProjectionFolderCountDelta(
        this.projectedPeerFolderIds,
        peerFolderIds,
        this.filterId
      ) :
      0;
    this.projectedPeerIds = hiddenPeerIds;
    this.projectedPeerFolderIds = peerFolderIds;
    // Community rows join the list, their hidden ordinary peers leave it.
    const communityRowsCount = hasCommunityRows ? rowCommunityIds.size : 0;
    let hiddenCount = hiddenPeerIds.size;
    if(isUnreadOnly) {
      hiddenCount = 0;
      for(const peerId of hiddenPeerIds) {
        if(this.keptPeerIds?.has(peerId)) {
          ++hiddenCount;
        }
      }
    }

    this.sortedList.setTotalCountOffset(
      communityRowsCount - hiddenCount,
      folderCountDelta
    );
  }

  private createCommunityProjectionRow(communityId: ChatId) {
    let dialogElement: ReturnType<typeof createCommunityDialogListElement>;
    return new CustomSortedDialog({
      render: () => {
        dialogElement ||= createCommunityDialogListElement(
          this.appDialogsManager,
          communityId
        );
        const element = dialogElement.dom.listEl;
        if(
          this.appDialogsManager.forumTab?.peerId ===
          communityId.toPeerId(true)
        ) {
          element.classList.add('is-forum-open');
        }
        return element;
      },
      destroy: () => dialogElement?.destroy(),
      getIndex: () => {
        const dialog = apiManagerProxy.getCommunityDialog(communityId);
        if(!dialog) {
          return 0;
        }

        if(!dialog.pFlags.pinned) {
          return dialog.sortDate * 0x10000;
        }

        const reversePinnedIndex = dialog.pinnedOrderIndex === -1 ?
          dialog.pinnedOrderLength :
          dialog.pinnedOrderLength - 1 - dialog.pinnedOrderIndex;
        const pinnedDate = 0x7fff0000 + (reversePinnedIndex & 0xFFFF);
        return pinnedDate * 0x10000;
      }
    });
  }

  public getListElement(peerId: PeerId) {
    const dialogElement = this.getDialogElement(peerId);
    if(dialogElement) {
      return dialogElement.dom.listEl;
    }

    return this.communityProjectionRows
    .get(peerId.toChatId())
    ?.getElement();
  }

  /**
   * Удалит неподходящие чаты из списка, но не добавит их(!)
   */
  public async validateListForFilter() {
    const keys = new Set([
      ...this.sortedList.getAllDialogElementsMap().keys(),
      ...this.sortedList.getPendingKeys().filter((key) => typeof key === 'number')
    ]);
    keys.forEach(async(key) => {
      const dialog = await rootScope.managers.appMessagesManager.getDialogOnly(key);
      if(!dialog) {
        this.log.warn('Dialog missing during filter validation', key);
        this.sortedList.delete(key);
        return;
      }
      if(!this.testDialogForFilter(dialog)) {
        if(
          REAL_FOLDERS.has(this.filterId) &&
          this.getCollapsedCommunityId(dialog.peerId)
        ) {
          this.sortedList.delete(dialog.peerId, false);
        } else {
          this.deleteDialog(dialog);
        }
      }
    });
  }

  public updateDialog(dialog: Dialog) {
    const collapsedCommunityId = this.getCollapsedCommunityId(dialog.peerId);
    if(
      collapsedCommunityId &&
      (
        REAL_FOLDERS.has(this.filterId) ||
        !this.filterPinnedPeerIds.has(dialog.peerId)
      )
    ) {
      this.sortedList.cancelPending(dialog.peerId);
      if(
        REAL_FOLDERS.has(this.filterId) &&
        this.sortedList.has(dialog.peerId)
      ) {
        this.sortedList.delete(dialog.peerId, false);
      } else if(this.getDialogElement(dialog.peerId)) {
        this.deleteDialog(dialog);
      }
      return;
    }

    if(!this.testDialogForFilter(dialog)) {
      this.sortedList.cancelPending(dialog.peerId);
      if(this.getDialogElement(dialog.peerId)) {
        this.deleteDialog(dialog);
      }

      return;
    }

    const result = super.updateDialog(dialog);
    if(
      dialog.peer?._ === 'peerChannel' &&
      !getServerMessageId(dialog.top_message) &&
      !dialog.draft &&
      !this.sortedList.has(dialog.peerId)
    ) {
      this.watchForEmptyChannelDialog(dialog.peerId);
    }

    return result;
  }

  public setCallStatus(dom: DialogDom, visible: boolean) {
    let {callIcon, listEl} = dom;
    if(!callIcon && visible) {
      const {element} = dom.callIcon = callIcon = groupCallActiveIcon();
      element.classList.add('dialog-group-call-icon');
      listEl.append(element);

      listEl.classList.add('has-group-call-icon');
    }

    if(!callIcon) {
      return;
    }

    SetTransition({
      element: dom.callIcon.element,
      className: 'is-visible',
      forwards: visible,
      duration: BADGE_TRANSITION_TIME,
      onTransitionEnd: visible ? undefined : () => {
        dom.callIcon.element.remove();
        dom.callIcon = undefined;
        listEl.classList.remove('has-group-call-icon');
      },
      useRafs: visible ? 2 : 0
    });
  }

  public processDialogForCallStatus(peerId: PeerId, dom?: DialogDom) {
    if(!IS_GROUP_CALL_SUPPORTED) {
      return;
    }

    if(!dom) dom = this.getDialogDom(peerId);
    if(!dom) return;

    const chat = apiManagerProxy.getChat(peerId.toChatId()) as Chat.chat | Chat.channel;
    this.setCallStatus(dom, !!(chat.pFlags.call_active && chat.pFlags.call_not_empty));
  }

  protected onScrolledBottom() {
    super.onScrolledBottom();

    if(this.hasReachedTheEnd) {
      this.appDialogsManager.loadContacts();
    }
  }

  public toggleAvatarUnreadBadges(value: boolean, useRafs: number) {
    if(!value) {
      this.sortedList.getAllDialogElementsMap().forEach((dialogElement) => {
        const {dom} = dialogElement;
        if(!dom.unreadAvatarBadge) {
          return;
        }

        dialogElement.toggleBadgeByKey('unreadAvatarBadge', false, false, false);
      });

      return;
    }

    const reuseClassNames = ['unread', 'mention'];
    this.sortedList.getAllDialogElementsMap().forEach((dialogElement) => {
      const {dom} = dialogElement;
      // * not the badge's own text, which holds the rolling characters while its count changes
      const unreadContent = dialogElement.unreadText;
      if(
        !unreadContent ||
        !dom.unreadBadge ||
        dom.unreadBadge.classList.contains('backwards') ||
        dom.unreadBadge.classList.contains('dialog-pinned-icon')
      ) {
        return;
      }

      const isUnreadAvatarBadgeMounted = !!dom.unreadAvatarBadge;
      dialogElement.createUnreadAvatarBadge();
      dialogElement.toggleBadgeByKey('unreadAvatarBadge', true, isUnreadAvatarBadgeMounted);
      setRollingText({element: dom.unreadAvatarBadge, text: unreadContent, direction: 0, animate: false});
      const unreadAvatarBadgeClassList = dom.unreadAvatarBadge.classList;
      const unreadBadgeClassList = dom.unreadBadge.classList;
      reuseClassNames.forEach((className) => {
        unreadAvatarBadgeClassList.toggle(className, unreadBadgeClassList.contains(className));
      });
    });
  }

  public getDialogKey(dialog: Dialog) {
    return dialog.peerId;
  }

  public getDialogKeyFromElement(element: HTMLElement) {
    return +element.dataset.peerId;
  }

  public getDialogFromElement(element: HTMLElement) {
    return rootScope.managers.appMessagesManager.getDialogOnly(element.dataset.peerId.toPeerId());
  }

  protected canUpdateDialog(dialog: Dialog): boolean {
    if(dialog.migratedTo !== undefined || !this.testDialogForFilter(dialog)) return false;

    const channel = dialog.peer?._ === 'peerChannel' ?
      apiManagerProxy.getPeer(dialog.peerId) as Chat :
      undefined;
    if(
      dialog.peer?._ === 'peerChannel' &&
      !getServerMessageId(dialog.top_message) &&
      // Manager proxies return promises, so check the mirrored membership snapshot synchronously.
      channel?._ === 'channel' &&
      !channel.pFlags?.left &&
      !(channel as any).pFlags?.kicked
    ) {
      return true;
    }

    return super.canUpdateDialog(dialog);
  }

  private async onHasArchiveDialogChanged(hasArchiveDialog: boolean) {
    if(!this.customPinnedDialog || !this.archiveDialogState) return;

    // * the archive is no chat of its own, and its unread ones are not this list's
    if(hasArchiveDialog && !this.isUnreadOnly) {
      await this.sortedList.ensurePinned(this.customPinnedDialog);
    } else {
      this.sortedList.removePinned(this.customPinnedDialog);
    }
  }

  public clear(): void {
    ++this.communityProjectionGeneration;
    this.communityProjectionPromise = Promise.resolve();
    this.clearEmptyChannelDialogReconciliations();
    for(const row of this.communityProjectionRows.values()) {
      row.destroy();
    }
    this.communityProjectionRows.clear();
    this.projectedPeerIds.clear();
    this.projectedPeerFolderIds.clear();
    this.keptPeerIds = undefined;
    ++this.keptBuild;
    super.clear();
  }

  public destroy(): void {
    this.communityProjectionDestroyed = true;
    this.communityProjectionDispose?.();
    this.communityProjectionDispose = undefined;
    this.clearEmptyChannelDialogReconciliations();
    super.destroy();
    this.archiveDialogState?.dispose();
  }
}
