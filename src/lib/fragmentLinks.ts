import type {InviteSecret} from '@lib/fragmentLink';

// Fragment links load after startup; invite signup stays on demand until a type-5 link arrives.
export * from '@lib/fragmentLink';
export {openFragmentHash, openFragmentHashFromNavigation, openFragmentLink, openFragmentPostClick, resumePendingFragment, routeFragmentHash} from '@lib/fragmentLinkOpen';
export {buildFragmentLinkURL, buildFragmentLinkURLOrReport} from '@lib/fragmentLinkBuild';
export {createStickerSetShareLink} from '@lib/stickerSetShareLink';
export {openBotAddToChatLink, openChatInvitePopup} from '@lib/openChatInvitePopup';
export {openPrivatePostLink} from '@lib/openPrivatePostLink';

type PrivateUsernameInviteFlow = typeof import('@/pages/privateUsernameInviteFlow');

export function handleCapturedSignedInInviteLinks(...args: Parameters<PrivateUsernameInviteFlow['handleCapturedSignedInInviteLinks']>) {
  return import('@/pages/privateUsernameInviteFlow').then(({handleCapturedSignedInInviteLinks}) => handleCapturedSignedInInviteLinks(...args));
}

export function handleSignedInInviteLink(inviteSecret: InviteSecret, source: 'v1', inviteHost?: string): Promise<void>;
export function handleSignedInInviteLink(inviteSecret: string, source?: 'legacy'): Promise<void>;
export function handleSignedInInviteLink(inviteSecret: string, source: 'legacy' | 'v1' = 'legacy', inviteHost?: string) {
  if(source === 'v1') {
    return import('@/pages/privateUsernameInviteFlow')
    .then(({handleSignedInInviteLink}) => handleSignedInInviteLink(inviteSecret as InviteSecret, 'v1', inviteHost));
  }
  return import('@/pages/privateUsernameInviteFlow')
  .then(({handleSignedInInviteLink}) => handleSignedInInviteLink(inviteSecret, 'legacy'));
}

export function handleSignedInInviteLinks(...args: Parameters<PrivateUsernameInviteFlow['handleSignedInInviteLinks']>) {
  return import('@/pages/privateUsernameInviteFlow').then(({handleSignedInInviteLinks}) => handleSignedInInviteLinks(...args));
}
