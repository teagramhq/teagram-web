import {describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  buildFragmentLinkURL: vi.fn(async(link: {type: number, username: string}) => `https://web.teagram.io/#~${link.username}`),
  getPeerTitle: vi.fn(async() => 'Example channel')
}));

vi.mock('@helpers/fragmentLinkURL', () => ({
  buildFragmentLinkURL: mocks.buildFragmentLinkURL,
  buildFragmentLinkURLOrReport: async(getLink: () => {type: number, username: string}) => mocks.buildFragmentLinkURL(getLink())
}));
vi.mock('@lib/solidjs/hotReloadGuard', () => ({useHotReloadGuard: () => ({getPeerTitle: mocks.getPeerTitle})}));
vi.mock('@lib/logger', () => ({logger: () => ({error: vi.fn()})}));
vi.mock('@lib/langPack', () => ({i18n: (key: string) => key, default: {format: (key: string) => key}}));
vi.mock('@lib/richTextProcessor/wrapTelegramUrlToAnchor', () => ({
  default: (url: string) => {
    const anchor = document.createElement('a');
    anchor.href = url;
    return anchor;
  }
}));
vi.mock('@components/space', () => ({default: (): undefined => undefined}));
vi.mock('@components/chat/bubbleParts/adminLogsResolver/reply', () => ({
  Reply: (props: {text: string}) => props.text
}));
vi.mock('@helpers/date/makeDateFromTimestamp', () => ({makeDateFromTimestamp: () => new Date(0)}));
vi.mock('@helpers/date', () => ({
  formatDate: () => {
    const element = document.createElement('span');
    element.textContent = 'formatted date';
    return element;
  }
}));
vi.mock('@appManagers/utils/chats/getParticipantPeerId', () => ({default: vi.fn()}));
vi.mock('@appManagers/utils/chats/isBannedParticipant', () => ({isBannedParticipant: vi.fn()}));
vi.mock('@appManagers/utils/chats/removeChatBannedRightsFromParticipant', () => ({default: vi.fn()}));
vi.mock('@components/sidebarRight/tabs/adminRecentActions/adminRightsI18nResolver', () => ({resolveAdminRightFlagI18n: vi.fn()}));
vi.mock('@components/sidebarRight/tabs/adminRecentActions/participantRightsMap', () => ({participantRightsMap: {}}));
vi.mock('@components/sidebarRight/tabs/adminRecentActions/utils', () => ({diffFlags: vi.fn()}));
vi.mock('@helpers/prepareTextWithEntitiesForCopying', () => ({default: vi.fn()}));
vi.mock('@helpers/formatDuration', () => ({default: vi.fn()}));
vi.mock('@components/wrappers/wrapDuration', () => ({wrapFormattedDuration: vi.fn()}));

import * as copyTextHelpers from '@components/chat/bubbleParts/adminLogsResolver/copyTextHelpers';
import AdminLogUsernameLink from '@components/chat/bubbleParts/adminLogsResolver/usernameLink';
import {createComponent} from 'solid-js';
import {render} from 'solid-js/web';

describe('admin log username link copy text', () => {
  it('uses v1 profile links for changed and previous usernames', async() => {
    mocks.buildFragmentLinkURL.mockClear();
    const copyText = await (copyTextHelpers as any).createUsernameChangeCopyText(
      1,
      1 as PeerId,
      (peerTitle: string) => `Link changed for ${peerTitle}`,
      'new_name',
      'old_name',
      () => 'Previous link'
    );

    expect(mocks.buildFragmentLinkURL).toHaveBeenNthCalledWith(1, {type: 1, username: 'new_name'});
    expect(mocks.buildFragmentLinkURL).toHaveBeenNthCalledWith(2, {type: 1, username: 'old_name'});
    expect(copyText.text).toContain('https://web.teagram.io/#~new_name');
    expect(copyText.text).toContain('Previous link: https://web.teagram.io/#~old_name');
    expect(copyText.text).not.toContain('https://t.me/');
  });

  it('renders v1 links for changed and previous usernames after building them', async() => {
    mocks.buildFragmentLinkURL.mockClear();
    const newLinkContainer = document.createElement('div');
    const previousLinkContainer = document.createElement('div');
    const disposeNew = render(() => createComponent(AdminLogUsernameLink, {username: 'new_name'}), newLinkContainer);
    const disposePrevious = render(() => createComponent(AdminLogUsernameLink, {
      username: 'old_name',
      peerId: 1 as PeerId,
      previous: true
    }), previousLinkContainer);

    await vi.waitFor(() => {
      expect(mocks.buildFragmentLinkURL).toHaveBeenCalledTimes(2);
      expect(newLinkContainer.querySelector('a')?.href).toBe('https://web.teagram.io/#~new_name');
      expect(previousLinkContainer.textContent).toContain('https://web.teagram.io/#~old_name');
    });
    expect(newLinkContainer.textContent + previousLinkContainer.textContent).not.toContain('https://t.me/');
    disposeNew();
    disposePrevious();
  });
});
