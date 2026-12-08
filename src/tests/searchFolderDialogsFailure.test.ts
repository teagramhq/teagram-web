import {expect, test, vi} from 'vitest';
import '@helpers/peerIdPolyfill';
import DialogsStorage from '@lib/storages/dialogs';
import {FOLDER_ID_ARCHIVE} from '@appManagers/constants';

test('keeps cached archive matches and reports an incomplete server search', async() => {
  const cachedPeerId = 101 as PeerId;
  const searchContacts = vi.fn().mockRejectedValue(new Error('server search failed'));
  const storage = Object.create(DialogsStorage.prototype) as DialogsStorage & any;
  Object.assign(storage, {
    isDialogsLoaded: vi.fn().mockReturnValue(false),
    getDialogs: vi.fn().mockResolvedValue({dialogs: [{peerId: cachedPeerId}]}),
    appUsersManager: {searchContacts},
    appMessagesManager: {reloadConversationOrThrow: vi.fn()},
    getDialogOnly: vi.fn(),
    log: {error: vi.fn()}
  });

  const result = await storage.searchFolderDialogs('needle', FOLDER_ID_ARCHIVE);

  expect(result).toEqual({peerIds: [cachedPeerId], incomplete: true});
  expect(searchContacts).toHaveBeenCalledWith('needle', 20);
});

test('keeps cached matches and reports an incomplete result when a remote dialog cannot load', async() => {
  const cachedPeerId = 101 as PeerId;
  const remotePeerId = 202 as PeerId;
  const error = new Error('dialog reload failed');
  const reloadConversationOrThrow = vi.fn().mockRejectedValue(error);
  const storage = Object.create(DialogsStorage.prototype) as DialogsStorage & any;
  Object.assign(storage, {
    isDialogsLoaded: vi.fn().mockReturnValue(false),
    getDialogs: vi.fn().mockResolvedValue({dialogs: [{peerId: cachedPeerId}]}),
    appUsersManager: {searchContacts: vi.fn().mockResolvedValue({my_results: [remotePeerId]})},
    appMessagesManager: {reloadConversationOrThrow},
    getDialogOnly: vi.fn(),
    log: {error: vi.fn()}
  });

  const result = await storage.searchFolderDialogs('needle', FOLDER_ID_ARCHIVE);

  expect(result).toEqual({peerIds: [cachedPeerId], incomplete: true});
  expect(reloadConversationOrThrow).toHaveBeenCalledWith(remotePeerId);
  expect(storage.log.error).toHaveBeenCalledWith('folder dialog search result load failed', remotePeerId, error);
});

test('reports a complete search when local and remote archive matches load', async() => {
  const cachedPeerId = 101 as PeerId;
  const remotePeerId = 202 as PeerId;
  const searchContacts = vi.fn().mockResolvedValue({my_results: [remotePeerId]});
  const reloadConversationOrThrow = vi.fn().mockResolvedValue({peerId: remotePeerId, folder_id: FOLDER_ID_ARCHIVE});
  const storage = Object.create(DialogsStorage.prototype) as DialogsStorage & any;
  Object.assign(storage, {
    isDialogsLoaded: vi.fn().mockReturnValue(false),
    getDialogs: vi.fn().mockResolvedValue({dialogs: [{peerId: cachedPeerId}]}),
    appUsersManager: {searchContacts},
    appMessagesManager: {reloadConversationOrThrow},
    getDialogOnly: vi.fn(),
    log: {error: vi.fn()}
  });

  const result = await storage.searchFolderDialogs('needle', FOLDER_ID_ARCHIVE);

  expect(result).toEqual({peerIds: [cachedPeerId, remotePeerId], incomplete: false});
  expect(searchContacts).toHaveBeenCalledWith('needle', 20);
  expect(reloadConversationOrThrow).toHaveBeenCalledWith(remotePeerId);
  expect(storage.log.error).not.toHaveBeenCalled();
});
