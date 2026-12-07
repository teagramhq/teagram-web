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
    appMessagesManager: {reloadConversation: vi.fn()},
    getDialogOnly: vi.fn(),
    log: {error: vi.fn()}
  });

  const result = await storage.searchFolderDialogs('needle', FOLDER_ID_ARCHIVE);

  expect(result).toEqual({peerIds: [cachedPeerId], incomplete: true});
  expect(searchContacts).toHaveBeenCalledWith('needle', 20);
});
