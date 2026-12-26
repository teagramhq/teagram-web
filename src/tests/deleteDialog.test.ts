import {beforeEach, describe, expect, it, vi} from 'vitest';
import '@helpers/peerIdPolyfill';
import type {PopupPeerButtonCallbackCheckboxes, PopupPeerOptions} from '@components/popups/peer';
import type {PeerType} from '@appManagers/appPeersManager';

const mocks = vi.hoisted(() => ({
  showPeerPopup: vi.fn(),
  toast: vi.fn(),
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
vi.mock('@components/toast', () => ({toast: mocks.toast, toastNew: mocks.toastNew}));
vi.mock('@components/wrappers/peerTitle', () => ({default: vi.fn(async() => 'Title')}));
vi.mock('@lib/rootScope', () => ({default: {
  managers: mocks.managers,
  addEventListener: vi.fn(),
  dispatchEvent: vi.fn(),
  dispatchEventSingle: vi.fn()
}}));

import showDeleteDialogPopup, {leaveChat} from '@components/popups/deleteDialog';
import I18n, {i18n} from '@lib/langPack';

const WARNING = 'Teagram.DeleteGroupForEveryone';
const NOT_CLEARED = 'Teagram.LeftNotCleared';
const WARNING_TEXT = 'This deletes the group Title for all members.';
const NOT_CLEARED_TEXT = 'You left, but the history wasn\'t cleared.';

const deleted = (key: string) => ({_: 'langPackStringDeleted' as const, key});
const toasted = () => mocks.toast.mock.calls.map(([content]) => (content as Node).textContent);

// * the description on screen, built as the popup builds it
function renderWarning(options: PopupPeerOptions) {
  const element = document.createElement('p');
  if(options.descriptionLangKey) element.append(i18n(options.descriptionLangKey, options.descriptionLangArgs));
  else element.append(options.description as Node);
  document.body.replaceChildren(element);
  return element;
}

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
  // * a leave that clears the history loads its wording first
  await vi.dynamicImportSettled();
  await new Promise((resolve) => setTimeout(resolve));
}

beforeEach(() => {
  vi.clearAllMocks();
  appPeersManager.isSavedDialog.mockResolvedValue(false);
  appChatsManager.leave.mockResolvedValue(undefined);
  appChatsManager.delete.mockResolvedValue(undefined);
  appMessagesManager.flushHistory.mockResolvedValue(undefined);

  // * the pack a returning tab has cached: from before these strings were added
  vi.restoreAllMocks();
  vi.spyOn(I18n, 'getCacheLangPack').mockResolvedValue({
    _: 'langPackDifference',
    lang_code: 'en',
    from_version: 0,
    version: 1,
    strings: []
  });
  vi.spyOn(I18n, 'saveLangPack').mockImplementation((langPack) => langPack);
  I18n.strings.delete(WARNING);
  I18n.strings.delete(NOT_CLEARED);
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

    expect(renderWarning(options).textContent).toBe(WARNING_TEXT);
    expect(options.checkboxes).toBeUndefined();

    await confirm(options);

    expect(appChatsManager.delete).toHaveBeenCalledExactlyOnceWith(chatId);
    expect(appChatsManager.leave).not.toHaveBeenCalled();
  });

  it('words the warning from the bundle for a cached pack that lacks it, before anything is deleted', async() => {
    const options = await open('group', true);

    expect(renderWarning(options).textContent).toBe(WARNING_TEXT);
    expect(I18n.saveLangPack).toHaveBeenCalledWith(expect.objectContaining({
      strings: [expect.objectContaining({key: WARNING})]
    }), true);
    expect(appChatsManager.delete).not.toHaveBeenCalled();
  });

  it('words the warning from the bundle when the pack marks it deleted', async() => {
    I18n.strings.set(WARNING, deleted(WARNING));
    vi.mocked(I18n.getCacheLangPack).mockResolvedValue({
      _: 'langPackDifference',
      lang_code: 'en',
      from_version: 0,
      version: 1,
      strings: [deleted(WARNING)]
    });

    const options = await open('group', true);

    expect(renderWarning(options).textContent).toBe(WARNING_TEXT);
    expect(I18n.saveLangPack).toHaveBeenCalledWith(expect.objectContaining({
      strings: [expect.objectContaining({_: 'langPackString', key: WARNING})]
    }), true);
  });

  it('keeps the warning on screen when an update deletes it under the open dialog', async() => {
    // * gives the module a current language, without which it applies no pack
    await I18n.getCacheLangPackAndApply();
    const element = renderWarning(await open('group', true));

    I18n.applyLangPack({_: 'langPackDifference', lang_code: 'en', from_version: 1, version: 2, strings: [deleted(WARNING)]});

    expect(element.textContent).toBe(WARNING_TEXT);
  });

  it.each([
    ['deleted', deleted(WARNING)],
    ['blank', {_: 'langPackString' as const, key: WARNING, value: '  '}]
  ])('offers no delete for everyone when the warning is %s in both packs', async(_, string) => {
    vi.mocked(I18n.getCacheLangPack).mockResolvedValue({_: 'langPackDifference', lang_code: 'en', from_version: 0, version: 1, strings: [string]});
    vi.spyOn(I18n, 'loadLocalLangPack').mockResolvedValue({_: 'langPackDifference', lang_code: 'en', from_version: 0, version: 1, strings: [string]});
    I18n.strings.set(WARNING, string);
    appPeersManager.getDialogType.mockResolvedValue('group');
    appChatsManager.hasRights.mockResolvedValue(true);

    await showDeleteDialogPopup(peerId);

    expect(mocks.showPeerPopup).not.toHaveBeenCalled();
    expect(mocks.toastNew).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Error.AnError'});
  });

  it('offers no delete for everyone when the warning cannot be worded', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(I18n, 'loadLocalLangPack').mockRejectedValue(new Error('offline'));
    appPeersManager.getDialogType.mockResolvedValue('group');
    appChatsManager.hasRights.mockResolvedValue(true);

    await showDeleteDialogPopup(peerId);

    expect(mocks.showPeerPopup).not.toHaveBeenCalled();
    expect(appChatsManager.delete).not.toHaveBeenCalled();
    expect(mocks.toastNew).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Error.AnError'});
  });

  it('reads no pack for a warning that is already loaded', async() => {
    I18n.strings.set(WARNING, {_: 'langPackString', key: WARNING, value: 'Loaded warning'});
    const loadLocal = vi.spyOn(I18n, 'loadLocalLangPack');

    await open('group', true);

    expect(I18n.getCacheLangPack).not.toHaveBeenCalled();
    expect(loadLocal).not.toHaveBeenCalled();
  });

  it('logs why the fallback did not load, and offers no delete', async() => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.doMock('@components/popups/serverLangPackFallback', () => {
      throw new Error('chunk gone');
    });
    appPeersManager.getDialogType.mockResolvedValue('group');
    appChatsManager.hasRights.mockResolvedValue(true);

    try {
      await showDeleteDialogPopup(peerId);
    } finally {
      vi.doUnmock('@components/popups/serverLangPackFallback');
    }

    expect(log).toHaveBeenCalledWith(expect.any(Error));
    expect(mocks.toastNew).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Error.AnError'});
    expect(mocks.showPeerPopup).not.toHaveBeenCalled();
  });

  it('words an uncleared history before leaving, so a connection lost after it still tells', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    appChatsManager.leave.mockImplementation(async() => {
      // * the connection drops once we are out: nothing more loads
      vi.spyOn(I18n, 'loadLocalLangPack').mockRejectedValue(new Error('offline'));
    });
    appMessagesManager.flushHistory.mockRejectedValue({type: 'INTERNAL'});

    await confirm(await open('group'));

    await vi.waitFor(() => expect(toasted()).toEqual([NOT_CLEARED_TEXT]));
  });

  it('only logs an uncleared history it has no words for, since the leave went through', async() => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const refusal = {type: 'INTERNAL'};
    appMessagesManager.flushHistory.mockRejectedValue(refusal);
    vi.spyOn(I18n, 'loadLocalLangPack').mockRejectedValue(new Error('offline'));

    await confirm(await open('group'));
    // * the flush's error and the pack's
    await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve));

    expect(appChatsManager.leave).toHaveBeenCalledExactlyOnceWith(chatId);
    expect(log).toHaveBeenCalledWith(refusal);
    expect(mocks.toastNew).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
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

    await vi.waitFor(() => expect(toasted()).toEqual([NOT_CLEARED_TEXT]));
    expect(mocks.toastNew).not.toHaveBeenCalled();
  });

  it('leaves a supergroup without asking to clear it, which the server cannot do', async() => {
    await confirm(await open('megagroup'));

    expect(appChatsManager.leave).toHaveBeenCalledExactlyOnceWith(chatId);
    expect(appMessagesManager.flushHistory).not.toHaveBeenCalled();
  });
});

describe('overlapping leaves', () => {
  it('share one load of the wording, and still leave and clear each group', async() => {
    const loadLocal = vi.spyOn(I18n, 'loadLocalLangPack');
    const otherPeerId = -200 as PeerId;

    await Promise.all([leaveChat(peerId, true), leaveChat(otherPeerId, true)]);

    expect(loadLocal).toHaveBeenCalledOnce();
    expect(I18n.saveLangPack).toHaveBeenCalledOnce();
    expect(appChatsManager.leave.mock.calls).toEqual([[chatId], [200]]);
    expect(appMessagesManager.flushHistory.mock.calls).toEqual([[{peerId}], [{peerId: otherPeerId}]]);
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
