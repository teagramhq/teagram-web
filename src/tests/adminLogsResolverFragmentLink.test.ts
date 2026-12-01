import {describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  buildFragmentLinkURL: vi.fn(async(link: {type: number, username: string}) => `https://web.teagram.io/#~${link.username}`),
  getPeerTitle: vi.fn(async() => 'Example channel')
}));

vi.mock('@helpers/fragmentLinkURL', () => ({buildFragmentLinkURL: mocks.buildFragmentLinkURL}));
vi.mock('@lib/solidjs/hotReloadGuard', () => ({useHotReloadGuard: () => ({getPeerTitle: mocks.getPeerTitle})}));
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
});
