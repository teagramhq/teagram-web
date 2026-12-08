import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.hoisted(() => {
  class IntersectionObserverMock {
    public observe() {}
    public unobserve() {}
    public disconnect() {}
    public takeRecords(): IntersectionObserverEntry[] { return []; }
  }

  const observerWindow = typeof window === 'undefined' ? globalThis : window;
  Object.defineProperty(observerWindow, 'IntersectionObserver', {
    configurable: true,
    value: IntersectionObserverMock
  });
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    configurable: true,
    value: IntersectionObserverMock
  });
});

vi.mock('@lib/appImManager', () => ({default: {}}));
vi.mock('@lib/appDialogsManager', () => ({default: {}, AppDialogsManager: class {}, DialogElement: class {}}));
vi.mock('@components/archiveDialog', () => ({default: class {}, createArchiveDialogState: vi.fn()}));
vi.mock('@components/communities/communityDialog', () => ({createCommunityDialogListElement: vi.fn()}));
vi.mock('@components/groupCallActiveIcon', () => ({default: vi.fn()}));
vi.mock('@components/scrollable', () => ({default: class {}}));
vi.mock('@components/singleTransition', () => ({default: vi.fn()}));
vi.mock('@components/sortedDialogList', () => ({default: class {}, CustomPinnedDialog: class {}, CustomSortedDialog: class {}}));
vi.mock('@environment/groupCallSupport', () => ({default: false}));
vi.mock('@lib/apiManagerProxy', () => ({default: {getPeer: vi.fn()}}));
vi.mock('@lib/rootScope', () => ({default: {managers: {}, addEventListener: vi.fn(), dispatchEvent: vi.fn()}}));
vi.mock('@lib/solidjs/hotReloadGuardProvider', () => ({default: class {}}));
vi.mock('@lib/solidjs/runWithHotReloadGuard', () => ({runWithHotReloadGuard: (callback: () => unknown) => callback()}));
vi.mock('@stores/communities', () => ({useCommunities: () => ({}), useCommunityDialogs: () => ({})}));

import type {Dialog} from '@appManagers/appMessagesManager';
import {AutonomousDialogListBase} from '@components/autonomousDialogList/base';
import apiManagerProxy from '@lib/apiManagerProxy';
import rootScope from '@lib/rootScope';
import {AutonomousDialogList} from '@components/autonomousDialogList/dialogs';
import {reconcilePeer} from '@stores/peers';
import '@helpers/peerIdPolyfill';

type ChannelMembership = 'active' | 'left' | 'kicked' | 'forbidden' | 'unknown';

const lists = new Set<any>();

const createList = (membership: ChannelMembership = 'active') => {
  const mirroredPeer = membership === 'unknown' ?
    undefined :
    membership === 'forbidden' ?
    {_:'channelForbidden', id: 990020} :
    {_:'channel', id: 990020, pFlags: membership === 'left' ? {left: true} : membership === 'kicked' ? {kicked: true} : {}};
  const getPeer = (apiManagerProxy as any).getPeer;
  getPeer.mockReset();
  getPeer.mockReturnValue(mirroredPeer);
  const renderedPeerIds = new Set<PeerId>();
  const sortedList = {
    add: (key: PeerId) => renderedPeerIds.add(key),
    delete: (key: PeerId) => renderedPeerIds.delete(key),
    getDialogElement: (): undefined => undefined,
    cancelPending: () => {},
    getSortedItems: () => [{index: 100}],
    has: (key: PeerId) => renderedPeerIds.has(key)
  };
  const list = Object.create(AutonomousDialogList.prototype) as any;
  Object.assign(list, {
    filterId: 0,
    log: {warn: vi.fn()},
    indexKey: 'index_0',
    hasReachedTheEnd: false,
    sortedList,
    projectedPeerIds: new Set(),
    filterPinnedPeerIds: new Set(),
    managers: {dialogsStorage: {}},
    emptyChannelDialogReconcileDisposers: new Map(),
    emptyChannelDialogReconcilePromises: new Map(),
    emptyChannelDialogReconcileRequested: new Set(),
    emptyChannelDialogReconcileUpdatingDialogs: new Set(),
    emptyChannelDialogReconcileGeneration: 0,
    getCollapsedCommunityId: vi.fn(() => undefined),
    testDialogForFilter: vi.fn(() => true)
  });
  list.appDialogsManager = {xd: list};
  lists.add(list);

  return {list, sortedList};
};

const createDialog = (topMessage: number) => ({
  _: 'dialog',
  peer: {_: 'peerChannel', channel_id: 990020},
  peerId: (990020 as ChatId).toPeerId(true),
  top_message: topMessage,
  folder_id: 0,
  pFlags: {},
  index_0: 1
} as Dialog);

const loadDialogs = async(list: any) => {
  const baseLoad = vi.spyOn(AutonomousDialogListBase.prototype as any, 'loadDialogsInner')
  .mockResolvedValue({cursor: 1, count: 1, totalCount: 0});
  const scheduleProjection = vi.spyOn(list as any, 'scheduleCommunityProjection').mockResolvedValue(undefined);
  list.sortedList.blockAnimation = () => () => {};
  list.sortedList.itemsLength = () => 0;

  try {
    await list.loadDialogsInner({offsetIndex: 0, canFinish: () => true});
  } finally {
    baseLoad.mockRestore();
    scheduleProjection.mockRestore();
  }
};

async function attachQueuedList(list: any) {
  const {default: SortedDialogList} = await vi.importActual<typeof import('@components/sortedDialogList')>('@components/sortedDialogList');
  const scrollable = document.createElement('div');
  list.sortedList = new SortedDialogList({
    appDialogsManager: {} as any, managers: {} as any, indexKey: 'index_0',
    scrollable: {container: scrollable} as any, requestItemForIdx: () => {},
    onListShrinked: () => {}, itemSize: 'medium' as any
  });
  return vi.spyOn(list.sortedList, 'createItemForKey').mockImplementation(async(key: any) => ({
    id: key, index: 101, value: {type: 'custom-sorted-dialog', value: {render: () => document.createElement('li')}} as any
  }));
}

describe('invited channel dialog rows', () => {
  beforeEach(() => {
    reconcilePeer((990020 as ChatId).toPeerId(true));
  });

  afterEach(() => {
    vi.useRealTimers();
    for(const list of lists) {
      list.clearEmptyChannelDialogReconciliations?.();
    }
    lists.clear();
    reconcilePeer((990020 as ChatId).toPeerId(true));
  });

  it('does not insert a queued dialog after it is excluded by the filter', async() => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const {list} = createList();
    const create = await attachQueuedList(list);
    const dialog = createDialog(1);
    dialog.index_0 = 101;
    list.updateDialog(dialog);
    list.testDialogForFilter.mockReturnValue(false);
    list.updateDialog(dialog);
    await vi.runAllTimersAsync();
    expect(create).not.toHaveBeenCalled();
    expect(list.sortedList.has(dialog.peerId)).toBe(false);
    list.sortedList.destroy();
  });

  it('cancels a queued dialog when its community is collapsed', async() => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const {list} = createList();
    const create = await attachQueuedList(list);
    const dialog = createDialog(1);
    dialog.index_0 = 101;
    list.updateDialog(dialog);
    list.getCollapsedCommunityId.mockReturnValue(123);
    list.updateDialog(dialog);
    await vi.runAllTimersAsync();
    expect(create).not.toHaveBeenCalled();
    expect(list.sortedList.has(dialog.peerId)).toBe(false);
    list.sortedList.destroy();
  });

  it('discards a dialog excluded while row creation is in flight', async() => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const {list} = createList();
    const create = await attachQueuedList(list);
    let finish!: (item: any) => void;
    create.mockImplementation(() => new Promise((resolve) => finish = resolve));
    const dialog = createDialog(1);
    dialog.index_0 = 101;
    list.updateDialog(dialog);
    await vi.advanceTimersToNextTimerAsync();
    list.testDialogForFilter.mockReturnValue(false);
    list.updateDialog(dialog);
    const destroy = vi.fn();
    finish({id: dialog.peerId, index: 101, value: {type: 'dialog', value: {destroy}}});
    await vi.runAllTimersAsync();
    expect(destroy).toHaveBeenCalledOnce();
    expect(list.sortedList.has(dialog.peerId)).toBe(false);
    list.sortedList.destroy();
  });

  it('revalidates queued dialogs when a filter changes without a dialog update', async() => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const {list} = createList();
    const create = await attachQueuedList(list);
    const dialog = createDialog(1);
    dialog.index_0 = 101;
    list.updateDialog(dialog);
    list.testDialogForFilter.mockReturnValue(false);
    const managers = rootScope.managers as any;
    const previous = managers.appMessagesManager;
    managers.appMessagesManager = {getDialogOnly: vi.fn().mockResolvedValue(dialog)};
    try {
      await list.validateListForFilter();
      await Promise.resolve();
      await vi.runAllTimersAsync();
      expect(create).not.toHaveBeenCalled();
      expect(list.sortedList.has(dialog.peerId)).toBe(false);
    } finally {
      managers.appMessagesManager = previous;
      list.sortedList.destroy();
    }
  });

  it('cancels a queued dialog if it disappears during filter validation', async() => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    const {list} = createList();
    const create = await attachQueuedList(list);
    const dialog = createDialog(1);
    dialog.index_0 = 101;
    list.updateDialog(dialog);
    const managers = rootScope.managers as any;
    const previous = managers.appMessagesManager;
    managers.appMessagesManager = {getDialogOnly: vi.fn().mockResolvedValue(undefined)};
    list.testDialogForFilter.mockImplementation((value: Dialog) => !!value && value.peerId !== dialog.peerId);
    try {
      await list.validateListForFilter();
      await Promise.resolve();
      await vi.runAllTimersAsync();
      expect(create).not.toHaveBeenCalled();
      expect(list.sortedList.has(dialog.peerId)).toBe(false);
      expect(list.log.warn).toHaveBeenCalledWith('Dialog missing during filter validation', dialog.peerId);
    } finally {
      managers.appMessagesManager = previous;
      list.sortedList.destroy();
    }
  });

  it('adds an empty invited channel older than the loaded page', () => {
    const peerId = (990020 as ChatId).toPeerId(true);
    const dialog = createDialog(0);
    const {list, sortedList} = createList();

    list.updateDialog(dialog);

    expect(sortedList.has(peerId)).toBe(true);
  });

  it('keeps a channel visible when its first dialog arrives after an empty manager cache', () => {
    const peerId = (990020 as ChatId).toPeerId(true);
    const {list, sortedList} = createList();
    const managerDialogs = new Map<PeerId, Dialog>();

    expect(managerDialogs.get(peerId)).toBeUndefined();
    const firstDialog = createDialog(0);
    managerDialogs.set(peerId, firstDialog);
    list.updateDialog(managerDialogs.get(peerId));

    expect(sortedList.has(peerId)).toBe(true);

    firstDialog.top_message = 1;
    firstDialog.index_0 = 101;
    list.updateDialog(firstDialog);

    expect(sortedList.has(peerId)).toBe(true);
  });

  it('keeps an active empty channel visible when its draft is cleared below the loaded page', () => {
    const peerId = (990020 as ChatId).toPeerId(true);
    const dialog = createDialog(0);
    dialog.draft = {
      _: 'draftMessage',
      date: 2,
      message: 'draft',
      pFlags: {}
    } as any;
    dialog.index_0 = 101;
    const {list, sortedList} = createList();

    list.updateDialog(dialog);
    expect(sortedList.has(peerId)).toBe(true);

    dialog.draft = undefined;
    dialog.index_0 = 1;
    list.updateDialog(dialog);

    expect(sortedList.has(peerId)).toBe(true);
  });

  it('keeps a channel with messages below the loaded page out', () => {
    const peerId = (990020 as ChatId).toPeerId(true);
    const {list, sortedList} = createList();

    list.updateDialog(createDialog(1));

    expect(sortedList.has(peerId)).toBe(false);
  });

  it('reconciles a cached empty channel when peer metadata arrives after list load', async() => {
    const peerId = (990020 as ChatId).toPeerId(true);
    const dialog = createDialog(0);
    const {list, sortedList} = createList('unknown');
    list.managers.dialogsStorage = {
      getCachedDialogs: vi.fn().mockResolvedValue([dialog])
    };
    list.managers.appMessagesManager = {
      getDialogOnly: vi.fn().mockResolvedValue(dialog)
    };

    await loadDialogs(list);
    expect(sortedList.has(peerId)).toBe(false);

    const channel = {_:'channel', id: 990020, pFlags: {}} as any;
    (apiManagerProxy as any).getPeer.mockReturnValue(channel);
    reconcilePeer(peerId, channel);

    await vi.waitFor(() => expect(sortedList.has(peerId)).toBe(true));
  });

  it('retries a watched empty dialog after peer metadata arrives before its cache entry', async() => {
    const peerId = (990020 as ChatId).toPeerId(true);
    const dialog = createDialog(0);
    const {list, sortedList} = createList('unknown');
    const cache: {dialog?: Dialog} = {};
    list.managers.appMessagesManager = {
      getDialogOnly: vi.fn(() => Promise.resolve(cache.dialog))
    };
    (apiManagerProxy as any).getPeer.mockReturnValue({_:'channel', id: 990020, pFlags: {}});
    reconcilePeer(peerId, {_:'channel', id: 990020, pFlags: {}} as any);

    await list.handleChatUpdate(990020 as ChatId);
    expect(sortedList.has(peerId)).toBe(false);

    cache.dialog = dialog;
    list.managers.dialogsStorage = {
      getCachedDialogs: vi.fn().mockResolvedValue([dialog])
    };
    await loadDialogs(list);

    await vi.waitFor(() => expect(sortedList.has(peerId)).toBe(true));
  });

  it('fetches a missing empty dialog after active channel membership arrives', async() => {
    const peerId = (990020 as ChatId).toPeerId(true);
    const dialog = createDialog(0);
    const {list, sortedList} = createList('unknown');
    let cachedDialog: Dialog | undefined;
    const reloadConversation = vi.fn(async() => {
      cachedDialog = dialog;
      return dialog;
    });
    list.managers.appMessagesManager = {
      getDialogOnly: vi.fn(() => Promise.resolve(cachedDialog)),
      reloadConversation
    };
    const channel = {_:'channel', id: 990020, pFlags: {}} as any;
    (apiManagerProxy as any).getPeer.mockReturnValue(channel);
    reconcilePeer(peerId, channel);

    await list.handleChatUpdate(990020 as ChatId);

    await vi.waitFor(() => expect(sortedList.has(peerId)).toBe(true));
    expect(reloadConversation).toHaveBeenCalledExactlyOnceWith(peerId);
  });

  it('restores a dialog skipped before its active peer mirror arrives', async() => {
    const peerId = (990020 as ChatId).toPeerId(true);
    const dialog = createDialog(0);
    const {list, sortedList} = createList('unknown');
    list.managers.appMessagesManager = {
      getDialogOnly: vi.fn().mockResolvedValue(dialog)
    };

    list.updateDialog(dialog);
    expect(sortedList.has(peerId)).toBe(false);

    const channel = {_:'channel', id: 990020, pFlags: {}} as any;
    (apiManagerProxy as any).getPeer.mockReturnValue(channel);
    reconcilePeer(peerId, channel);

    await vi.waitFor(() => expect(sortedList.has(peerId)).toBe(true));
  });

  it('retries only watched peers identified by a dialog update', () => {
    const {list} = createList();
    const first = (-101) as PeerId;
    const second = (-102) as PeerId;
    list.emptyChannelDialogReconcileDisposers.set(first, vi.fn());
    list.emptyChannelDialogReconcileDisposers.set(second, vi.fn());
    const request = list.requestEmptyChannelDialogReconcile = vi.fn();
    const updateDialog = list.updateDialog = vi.fn();
    const dialog = {_: 'dialog', peerId: second} as Dialog;

    list.handleDialogsMultiupdate(new Map([[second, {dialog}]]), {reconcilePeerIds: [second, (-999) as PeerId]});
    expect(updateDialog).toHaveBeenCalledExactlyOnceWith(dialog);
    expect(request).toHaveBeenCalledExactlyOnceWith(second);

    request.mockClear();
    list.handleDialogsMultiupdate(new Map(), {reconcilePeerIds: []});
    expect(request).not.toHaveBeenCalled();

    list.handleDialogsMultiupdate(new Map());
    expect(request).not.toHaveBeenCalled();

    list.handleDialogsMultiupdate(new Map([[second, {}]]));
    expect(request).toHaveBeenCalledExactlyOnceWith(second);
  });

  it('restores a watched empty channel when its page notification names it', async() => {
    const peerId = (990020 as ChatId).toPeerId(true);
    const dialog = createDialog(0);
    const {list, sortedList} = createList('unknown');
    const cache: {dialog?: Dialog} = {};
    const reloadConversation = vi.fn().mockResolvedValue(undefined);
    list.managers.appMessagesManager = {
      getDialogOnly: vi.fn(() => Promise.resolve(cache.dialog)),
      reloadConversation
    };
    const channel = {_:'channel', id: 990020, pFlags: {}} as any;
    (apiManagerProxy as any).getPeer.mockReturnValue(channel);
    reconcilePeer(peerId, channel);

    list.handleChatUpdate(990020 as ChatId);
    await vi.waitFor(() => expect(reloadConversation).toHaveBeenCalled());
    await vi.waitFor(() => expect(list.emptyChannelDialogReconcilePromises.size).toBe(0));
    cache.dialog = dialog;

    list.handleDialogsMultiupdate(new Map(), {reconcilePeerIds: [peerId]});
    await vi.waitFor(() => expect(sortedList.has(peerId)).toBe(true));
  });

  it('keeps watcher retries proportional to affected peers at scale', () => {
    const {list} = createList();
    const peers = Array.from({length: 1000}, (_, index) => (-(index + 1)) as PeerId);
    peers.forEach((peerId) => list.emptyChannelDialogReconcileDisposers.set(peerId, vi.fn()));
    const request = list.requestEmptyChannelDialogReconcile = vi.fn();

    peers.slice(0, 50).forEach((peerId) => {
      list.handleDialogsMultiupdate(new Map([[peerId, {}]]), {reconcilePeerIds: [peerId]});
    });

    expect(request).toHaveBeenCalledTimes(50);
    expect(request.mock.calls.map((call: any[]) => call[0] as PeerId)).toEqual(peers.slice(0, 50));
  });

  it.each([
    {membership: 'left' as const},
    {membership: 'kicked' as const},
    {membership: 'forbidden' as const}
  ])(
    'does not restore a stale empty dialog after the user is $membership', ({membership}) => {
      const dialog = createDialog(0);
      const {list, sortedList} = createList(membership);

      list.updateDialog(dialog);

      expect(sortedList.has(dialog.peerId)).toBe(false);
      expect((apiManagerProxy as any).getPeer).toHaveBeenCalledWith(dialog.peerId);
    }
  );
});
