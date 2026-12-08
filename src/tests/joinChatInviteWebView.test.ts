import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  importChatInvite: vi.fn(),
  open: vi.fn(),
  openJoinChatWebView: vi.fn()
}));

vi.mock('@components/popups', () => ({
  default: {createPopup: vi.fn()},
  addCancelButton: vi.fn((buttons: any[]) => buttons)
}));
vi.mock('@components/popups/indexTsx', () => ({
  default: {},
  addCancelButton: vi.fn((buttons) => buttons),
  createPopup: vi.fn()
}));
vi.mock('@components/popups/peer', () => ({default: class PopupPeer {}}));
vi.mock('@components/mediaHeader', () => ({default: {Sticker: (): null => null, Title: (): null => null, Subtitle: (): null => null}}));
vi.mock('@helpers/middleware', () => ({getMiddleware: () => ({get: vi.fn(), destroy: vi.fn()})}));
vi.mock('@lib/rootScope', () => ({
  default: {
    addEventListener: vi.fn(),
    managers: {appChatInvitesManager: {importChatInvite: mocks.importChatInvite}}
  }
}));
vi.mock('@lib/appImManager', () => ({
  default: {open: mocks.open, openJoinChatWebView: mocks.openJoinChatWebView}
}));
vi.mock('@lib/langPack', () => ({i18n: vi.fn(), _i18n: vi.fn()}));
vi.mock('@lib/richTextProcessor/wrapEmojiText', () => ({default: vi.fn()}));
vi.mock('@components/avatarNew', () => ({avatarNew: vi.fn(), wrapPhotoToAvatar: vi.fn()}));
vi.mock('@components/generateTitleIcons', () => ({default: vi.fn()}));
vi.mock('@components/toast', () => ({toastNew: vi.fn()}));

import {importChatInvite} from '@/components/popups/joinChatInvite';
import {registerHotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

registerHotReloadGuard({appImManager: {open: mocks.open, openJoinChatWebView: mocks.openJoinChatWebView} as any});

describe('v1 join confirmation results', () => {
  beforeEach(() => {
    mocks.importChatInvite.mockReset();
    mocks.open.mockReset();
    mocks.openJoinChatWebView.mockReset();
  });

  it('opens the joined chat without launching the returned webview', async() => {
    const peerId = 42 as PeerId;
    mocks.importChatInvite.mockResolvedValue({
      _: 'chatInviteJoinWebView',
      botId: 7,
      queryId: 'query-id',
      peerId
    });

    await importChatInvite('invite-hash', 'Community', true);

    expect(mocks.open).toHaveBeenCalledWith({peerId});
    expect(mocks.openJoinChatWebView).not.toHaveBeenCalled();
  });

  it('keeps the generic invite webview behavior', async() => {
    const result = {_: 'chatInviteJoinWebView', botId: 7, queryId: 'query-id'};
    mocks.importChatInvite.mockResolvedValue(result);

    await importChatInvite('invite-hash', 'Community');

    expect(mocks.openJoinChatWebView).toHaveBeenCalledWith(result, 'Community');
  });
});
