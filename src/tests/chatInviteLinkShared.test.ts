import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => {
  return {
    buildFragmentLinkURL: vi.fn(),
    copyTextToClipboard: vi.fn(),
    toastNew: vi.fn(),
    logError: vi.fn(),
    shareUrlToPeers: vi.fn()
  };
});

vi.mock('@helpers/fragmentLinkURL', () => ({
  buildFragmentLinkURLOrReport: async(getLink: () => unknown, onError?: () => void) => {
    try {
      return await mocks.buildFragmentLinkURL(getLink());
    } catch(error) {
      mocks.logError('Could not build a link', error);
      onError?.();
    }
  }
}));
vi.mock('@helpers/clipboard', () => ({copyTextToClipboard: mocks.copyTextToClipboard}));
vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));
vi.mock('@lib/logger', () => ({logger: () => ({error: mocks.logError})}));
vi.mock('@components/popups/shareUrl', () => ({default: mocks.shareUrlToPeers}));
vi.mock('@helpers/dom/clickEvent', () => ({attachClickEvent: vi.fn()}));
vi.mock('@components/ripple', () => ({default: vi.fn()}));
vi.mock('@components/buttonIcon', () => ({default: () => document.createElement('div')}));
vi.mock('@components/buttonMenuToggle', () => ({default: () => document.createElement('div')}));
vi.mock('@components/button', () => ({
  default: (_className: string, options: {text?: string} = {}) => {
    const button = document.createElement('button');
    button.append(document.createElement('span'));
    if(options.text) button.firstElementChild!.textContent = options.text;
    return button;
  }
}));
vi.mock('@lib/langPack', () => ({i18n: (key: string) => key}));
vi.mock('@lib/lottie/lottieLoader', () => ({default: {loadAnimationFromURLManually: vi.fn()}}));
vi.mock('@lib/rootScope', () => ({default: {addEventListener: vi.fn()}}));
vi.mock('@lib/appManagers/utils/chats/hasRights', () => ({default: vi.fn()}));
vi.mock('@lib/apiManagerProxy', () => ({default: {getChat: vi.fn()}}));
vi.mock('@components/appSelectPeers', () => ({default: class AppSelectPeers {}}));

import ListenerSetter from '@helpers/listenerSetter';
import {ChatInviteLink} from '@/components/sidebarRight/tabs/chatInviteLinkShared';

const actions = {
  revokeLink: vi.fn(),
  deleteLink: vi.fn(),
  editLink: vi.fn()
};

describe('ChatInviteLink username links', () => {
  beforeEach(() => {
    mocks.buildFragmentLinkURL.mockReset();
    mocks.copyTextToClipboard.mockReset();
    mocks.toastNew.mockReset();
    mocks.logError.mockReset();
  });

  it('disables copy and share until the username URL is ready', async() => {
    let resolveUrl!: (url: string) => void;
    mocks.buildFragmentLinkURL.mockReturnValue(new Promise<string>((resolve) => { resolveUrl = resolve; }));
    const link = new ChatInviteLink({listenerSetter: new ListenerSetter(), actions});

    const building = link.setChatInvite('alice');

    expect(link.button.disabled).toBe(true);
    link.copyLink();
    link.shareLink();
    expect(mocks.copyTextToClipboard).not.toHaveBeenCalled();
    expect(mocks.shareUrlToPeers).not.toHaveBeenCalled();
    expect(mocks.toastNew).not.toHaveBeenCalled();

    resolveUrl('https://web.teagram.io/#~QQHDpNc');
    await building;

    expect(link.button.disabled).toBe(false);
    expect(link.url).toBe('https://web.teagram.io/#~QQHDpNc');
  });

  it('keeps actions disabled and reports a username URL build failure', async() => {
    const failure = new Error('server host unavailable');
    mocks.buildFragmentLinkURL.mockRejectedValue(failure);
    const link = new ChatInviteLink({listenerSetter: new ListenerSetter(), actions});

    await link.setChatInvite('alice');

    expect(link.button.disabled).toBe(true);
    expect(link.url).toBeUndefined();
    expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
    expect(mocks.logError).toHaveBeenCalledWith('Could not build a link', failure);
  });
});
