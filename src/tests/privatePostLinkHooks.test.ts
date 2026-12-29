import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import Chat from '@components/chat/chat';
import DialogsStorage from '@lib/storages/dialogs';
import internalLinkProcessor from '@lib/internalLinkProcessor';

/** What opening a private post link relies on in the chat list's storage, the chat and the link processor */

const mocks = vi.hoisted(() => ({toastNew: vi.fn(), loadFragmentLinks: vi.fn()}));
vi.mock('@components/toast', () => ({toast: mocks.toastNew, toastNew: mocks.toastNew}));
vi.mock('@helpers/loadFragmentLinks', async(importOriginal) => ({
  ...await importOriginal<typeof import('@helpers/loadFragmentLinks')>(),
  loadFragmentLinks: mocks.loadFragmentLinks
}));

beforeEach(() => vi.clearAllMocks());

describe('the server\'s list of chats', () => {
  function storage(invokeApiSingleProcess: (...args: any[]) => Promise<any>) {
    return Object.assign(Object.create(DialogsStorage.prototype), {
      // saved on an earlier run: it must not stand for the server's answer
      allDialogsLoaded: {0: true, 1: true},
      apiManager: {invokeApiSingleProcess},
      appPeersManager: {saveApiPeers: vi.fn(), mirrorApiPeers: vi.fn(), getInputPeerById: vi.fn()},
      rootScope: {collectBroadcastEvents: (_: unknown, callback: () => void) => callback()},
      log: Object.assign(vi.fn(), {error: vi.fn()})
    }) as DialogsStorage;
  }

  const page = {_: 'messages.dialogs', dialogs: [] as unknown[], messages: [] as unknown[], chats: [{_: 'channel', id: 42}], users: [] as unknown[]};

  // a member added while the app was closed is only there
  it('is asked of the server even when all chats were saved as loaded, and its chats are saved', async() => {
    const invoke = vi.fn(async(options: any) => options.processResult(page));
    const dialogs = storage(invoke);

    await dialogs.getServerChannelsMissingLocally();

    expect(invoke).toHaveBeenCalledWith(expect.objectContaining({method: 'messages.getDialogs'}));
    expect((dialogs as any).appPeersManager.saveApiPeers).toHaveBeenCalledWith(page, undefined, expect.anything(), expect.anything());
  });
});

describe('a chat that fails to open', () => {
  async function failToOpen(quiet?: boolean) {
    const chat = Object.assign(Object.create(Chat.prototype), {
      peerId: -42,
      container: document.createElement('div'),
      input: {finishPeerChange: async(): Promise<undefined> => undefined, failPeerChange: vi.fn()},
      handleBackgrounds: async(): Promise<undefined> => undefined,
      cleanup: vi.fn(),
      log: Object.assign(vi.fn(), {error: vi.fn(), warn: vi.fn()})
    }) as Chat;
    const prepared = await chat.finishPeerChange({peerId: chat.peerId, middleware: () => true, deferUiCallbacks: true, quiet});
    (prepared as any).failPeerChange();
    await new Promise((resolve) => setTimeout(resolve, 50));
    return chat;
  }

  it('says so itself', async() => {
    await failToOpen();

    expect(mocks.toastNew).toHaveBeenCalledTimes(1);
  });

  it('says nothing of its own when the caller reports the failure', async() => {
    const chat = await failToOpen(true);

    expect(chat.peerChangeFailed).toBe(true);
    expect(mocks.toastNew).not.toHaveBeenCalled();
  });
});

it('shows the general message when the code for private post links cannot load on the first click', async() => {
  mocks.loadFragmentLinks.mockRejectedValue(new TypeError('Failed to fetch dynamically imported module'));

  await internalLinkProcessor.processPrivatePostLink({_: 'internalLinkTypePrivatePost', channel: '42', post: '2'} as any);

  expect(mocks.toastNew).toHaveBeenCalledTimes(1);
  expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
});
