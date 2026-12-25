import {beforeEach, describe, expect, it, vi} from 'vitest';
import '@helpers/peerIdPolyfill';
import type {PopupPeerButtonCallbackCheckboxes, PopupPeerOptions} from '@components/popups/peer';
import type {PeerType} from '@appManagers/appPeersManager';

const mocks = vi.hoisted(() => ({
  showPeerPopup: vi.fn(),
  toastNew: vi.fn(),
  managers: {
    appPeersManager: {
      isSavedDialog: vi.fn(),
      getDialogType: vi.fn()
    },
    appChatsManager: {
      hasRights: vi.fn(),
      leave: vi.fn(),
      delete: vi.fn()
    },
    appMessagesManager: {
      flushHistory: vi.fn()
    }
  }
}));

vi.mock('@components/popups/peer', () => ({default: mocks.showPeerPopup}));
vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));
vi.mock('@components/wrappers/peerTitle', () => ({default: vi.fn(async() => 'Title')}));
vi.mock('@lib/rootScope', () => ({default: {managers: mocks.managers}}));

import showDeleteDialogPopup from '@components/popups/deleteDialog';

const peerId = -100 as PeerId;
const chatId = 100 as ChatId;
const {appPeersManager, appChatsManager, appMessagesManager} = mocks.managers;

// * opened the way the menus open it: without a callback
async function open(peerType: PeerType, isCreator = false, openedPeerId = peerId, threadId?: number) {
  appPeersManager.getDialogType.mockResolvedValue(peerType);
  appChatsManager.hasRights.mockResolvedValue(isCreator);
  await showDeleteDialogPopup(openedPeerId, undefined, undefined, threadId);
  return mocks.showPeerPopup.mock.lastCall[1] as PopupPeerOptions;
}

async function confirm(options: PopupPeerOptions, checked?: string) {
  const checkboxes = options.checkboxes && new Set(checked ? [checked] : []);
  options.buttons[0].callback({} as MouseEvent, checkboxes as PopupPeerButtonCallbackCheckboxes);
  await new Promise((resolve) => setTimeout(resolve));
}

beforeEach(() => {
  vi.clearAllMocks();
  appPeersManager.isSavedDialog.mockResolvedValue(false);
  appChatsManager.leave.mockResolvedValue(undefined);
  appChatsManager.delete.mockResolvedValue(undefined);
  appMessagesManager.flushHistory.mockResolvedValue(undefined);
});

describe('delete dialog opened without a callback', () => {
  it('leaves a basic group and clears it from the list', async() => {
    await confirm(await open('group'));

    expect(appChatsManager.leave).toHaveBeenCalledExactlyOnceWith(chatId);
    expect(appMessagesManager.flushHistory).toHaveBeenCalledExactlyOnceWith({peerId});
    expect(appChatsManager.delete).not.toHaveBeenCalled();
    expect(mocks.toastNew).not.toHaveBeenCalled();
  });

  it('leaves a channel', async() => {
    await confirm(await open('channel'));

    expect(appChatsManager.leave).toHaveBeenCalledExactlyOnceWith(chatId);
    expect(appChatsManager.delete).not.toHaveBeenCalled();
  });

  it('leaves or deletes a channel for its creator, as the box says', async() => {
    await confirm(await open('channel', true));

    expect(appChatsManager.leave).toHaveBeenCalledExactlyOnceWith(chatId);
    expect(appChatsManager.delete).not.toHaveBeenCalled();

    vi.clearAllMocks();
    await confirm(await open('channel', true), 'DeleteChannelForAll');

    expect(appChatsManager.delete).toHaveBeenCalledExactlyOnceWith(chatId);
    expect(appChatsManager.leave).not.toHaveBeenCalled();
  });

  it('tells the creator of a basic group that it is deleted for everyone, and deletes it', async() => {
    const options = await open('group', true);

    expect(options.descriptionLangKey).toBe('Teagram.DeleteGroupForEveryone');
    expect(options.descriptionLangArgs).toEqual(['Title']);
    expect(options.checkboxes).toBeUndefined();

    await confirm(options);

    expect(appChatsManager.delete).toHaveBeenCalledExactlyOnceWith(chatId);
    expect(appChatsManager.leave).not.toHaveBeenCalled();
  });

  it('shows an error and clears nothing when the server refuses', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    appChatsManager.leave.mockRejectedValue({type: 'PEER_ID_INVALID'});

    await confirm(await open('group'));

    expect(mocks.toastNew).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Error.AnError'});
    expect(appMessagesManager.flushHistory).not.toHaveBeenCalled();
  });

  it('shows an error once and clears nothing when the delete is refused', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    appChatsManager.delete.mockRejectedValue({type: 'CHAT_ADMIN_REQUIRED'});

    await confirm(await open('group', true));

    expect(mocks.toastNew).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Error.AnError'});
    expect(appMessagesManager.flushHistory).not.toHaveBeenCalled();
  });

  it('does not call a finished leave refused when clearing the history fails', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    appMessagesManager.flushHistory.mockRejectedValue({type: 'INTERNAL'});

    await confirm(await open('group'));

    expect(mocks.toastNew).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Teagram.LeftGroupNotCleared'});
  });

  it('leaves a supergroup without asking to clear it, which the server cannot do', async() => {
    await confirm(await open('megagroup'));

    expect(appChatsManager.leave).toHaveBeenCalledExactlyOnceWith(chatId);
    expect(appMessagesManager.flushHistory).not.toHaveBeenCalled();
  });
});

describe('delete dialog for what is not left', () => {
  const userId = 5 as PeerId;

  it.each([
    ['', false],
    ['DeleteMessagesOptionAlso', true]
  ])('deletes a private chat, box "%s"', async(checked, revoke) => {
    await confirm(await open('chat', false, userId), checked);

    expect(appMessagesManager.flushHistory).toHaveBeenCalledExactlyOnceWith({peerId: userId, justClear: false, revoke});
  });

  it('deletes Saved Messages', async() => {
    await confirm(await open('saved', false, userId));

    expect(appMessagesManager.flushHistory).toHaveBeenCalledExactlyOnceWith({peerId: userId, justClear: false, revoke: undefined});
  });

  it('deletes a topic', async() => {
    await confirm(await open('megagroup', false, peerId, 7));

    expect(appMessagesManager.flushHistory).toHaveBeenCalledExactlyOnceWith({peerId, justClear: false, revoke: true, threadOrSavedId: 7});
    expect(appChatsManager.leave).not.toHaveBeenCalled();
    expect(appChatsManager.delete).not.toHaveBeenCalled();
  });
});
