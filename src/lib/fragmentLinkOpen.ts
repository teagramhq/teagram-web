import {toastNew} from '@components/toast';
import {logger} from '@lib/logger';
import {INTERNAL_LINK_TYPE, type InternalLink} from '@lib/internalLink';
import internalLinkProcessor from '@lib/internalLinkProcessor';
import appImManager from '@lib/appImManager';
import rootScope from '@lib/rootScope';
import {decodeFragmentLink, dispatchDefaultServerFragmentLink, encodeBase64Url, resolvePrivateUsernameV1InviteSecret, restorePrivateUsernameV1InviteSecretForRetry, toHex, type FragmentLink, type InviteSecret} from '@lib/fragmentLink';
import {isPrivateUsernameV1InviteFragment, restorePrivateUsernameV1InviteFragment, takePrivateUsernameV1InviteFragment} from '@/pages/privateUsernameInvite';
import {DEFAULT_SERVER_HOST, opensHostlessInvite} from '@config/serverHost';
import {getActiveServerHost} from '@config/serverContext';
import appNavigationController from '@components/appNavigationController';
import {toAppMessageId} from '@lib/privatePostLinkIds';
import {CANCELLED, cancelPrivatePostLink, openPrivatePostLink, openPrivatePostLinkOrThrow, retireFragment} from '@lib/openPrivatePostLink';
import {getRuntimeServerId} from '@config/serverContext';

const log = logger('FragmentLinkOpen');
type FragmentLinkRuntime = typeof globalThis & {
  __TEAGRAM_ROUTE_CROSS_SERVER_FRAGMENT__?: (fragment: string) => Promise<boolean>
};

// Unlike `appImManager.openUsername`, an unexpected failure reaches the caller so the code stays in the URL for a retry.
async function openUsernameOrThrow(userName: string, lastMsgId?: number, wholeAlbum = true) {
  let peer;
  try {
    peer = await rootScope.managers.appUsersManager.resolveUsername(userName);
  } catch(err) {
    const type = (err as {type?: string}).type;
    if(type !== 'USERNAME_NOT_OCCUPIED' && type !== 'USERNAME_INVALID') throw err;
    toastNew({langPackKey: type === 'USERNAME_INVALID' ? 'Alert.UserDoesntExists' : 'NoUsernameFound'});
    return;
  }

  return appImManager.op({peer, lastMsgId, wholeAlbum});
}

const privatePost = (link: Extract<FragmentLink, {type: 3}>, single: boolean): InternalLink.InternalLinkPrivatePost => ({
  _: INTERNAL_LINK_TYPE.PRIVATE_POST,
  channel: link.channelId.toString(),
  post: link.messageId.toString(),
  single: single ? '' : undefined
});

// A click on a private post's own link: it opens here, in the account the tab shows, when it is for the tab's
// server, and in a tab of its own otherwise.
export function openFragmentPostClick(url: string) {
  const {hash, searchParams} = new URL(url);
  let link: FragmentLink;
  try {
    link = decodeFragmentLink(hash);
  } catch(error) {
    log.error('fragment route decoding failed', error);
  }

  if(link?.type !== 3 || (link.host ? link.host !== getActiveServerHost() : getRuntimeServerId() !== 'default')) {
    // * the link host is this app's own: there is no lookalike to warn of
    window.open(url, '_blank', 'noreferrer');
    return;
  }

  return openPrivatePostLink(privatePost(link, searchParams.has('single')));
}

function processFragmentLink(link: FragmentLink, fragment: string) {
  const single = new URLSearchParams(location.search).has('single');
  switch(link.type) {
    case 1:
      return openUsernameOrThrow(link.username);
    case 2:
      return openUsernameOrThrow(link.username, toAppMessageId(link.messageId) as number, !single);
    case 3:
      return openPrivatePostLinkOrThrow(privatePost(link, single));
    case 4:
      return internalLinkProcessor.processJoinChatLink({
        _: INTERNAL_LINK_TYPE.JOIN_CHAT,
        invite: encodeBase64Url(link.hash)
      }, true);
    case 5: {
      const invite = decodeFragmentLink(fragment);
      if(invite.type !== 5) return;
      if(invite.host && invite.host !== DEFAULT_SERVER_HOST && invite.host !== getActiveServerHost()) return;
      const secret = toHex(invite.secret) as InviteSecret;
      return import('@/pages/privateUsernameInviteFlow').then(({handleSignedInInviteLink}) => {
        const opening = handleSignedInInviteLink(secret, 'v1', invite.host);
        return opening.catch((error) => {
          log.error('handling v1 invite failed', error);
          const restored = invite.host ?
            restorePrivateUsernameV1InviteSecretForRetry(secret, invite.host) :
            restorePrivateUsernameV1InviteSecretForRetry(secret);
          toastNew({langPackKey: restored ? 'Teagram.Invite.Retry' : 'Teagram.Invite.RetryUnavailable'});
        });
      });
    }
    case 6:
    case 7:
      return internalLinkProcessor.processStickerSetLink({
        _: link.type === 7 ? INTERNAL_LINK_TYPE.EMOJI_SET : INTERNAL_LINK_TYPE.STICKER_SET,
        set: link.shortName
      });
  }
}

export async function openFragmentLink(fragment: string, isDefaultServer: boolean) {
  // * whatever this link is, it takes the place of a private post still on its way
  cancelPrivatePostLink();
  if(!isDefaultServer) {
    let link: FragmentLink;
    try {
      link = decodeFragmentLink(fragment);
    } catch(error) {
      log.error('fragment route decoding failed', error);
      return;
    }
    if(link.type === 5 && (link.host ? link.host === getActiveServerHost() : opensHostlessInvite(link.host, getActiveServerHost()))) {
      return processFragmentLink(link, fragment);
    }
  }
  const dispatch = (link: FragmentLink) => processFragmentLink(link, fragment);
  return dispatchDefaultServerFragmentLink(fragment, dispatch, isDefaultServer, getActiveServerHost());
}

export type FragmentRouteHost = {
  phase: 'starting' | 'ready',
  sequence: number,
  routeId?: number,
  pending?: {fragment: string, routeId: number}
};

// Decides when a fragment that arrived through the address bar may open: a cold-start profile or message link
// waits for sign-in and for the dialog state, and a later route replaces it.
export function routeFragmentHash(
  host: FragmentRouteHost,
  fragment: string,
  routeId: number,
  isDefaultServer: boolean,
  alreadyCaptured: boolean,
  reportFailure: (error: unknown) => void
) {
  if(host.routeId !== routeId) return;
  host.pending = undefined;
  // an invite for the connected server waits, signed out, for the sign-in card
  let invitedHere = isDefaultServer;
  try {
    const link = decodeFragmentLink(fragment);
    invitedHere ||= opensHostlessInvite(link.host, getActiveServerHost());
    if(link.host && link.host !== DEFAULT_SERVER_HOST && (link.type !== 5 || isDefaultServer || link.host !== getActiveServerHost())) {
      const route = (globalThis as FragmentLinkRuntime).__TEAGRAM_ROUTE_CROSS_SERVER_FRAGMENT__;
      void (route?.(fragment) || Promise.resolve(false)).catch(reportFailure);
      return;
    }
  } catch(error) {
    log.error('fragment route decoding failed', error);
    return;
  }
  if(invitedHere && isPrivateUsernameV1InviteFragment(fragment) && !rootScope.myId) {
    restorePrivateUsernameV1InviteFragment(fragment);
    if(location.hash === fragment) appNavigationController.overrideHash('');
    if(host.routeId === routeId) host.routeId = undefined;
    return;
  }
  if(!isPrivateUsernameV1InviteFragment(fragment) && (!rootScope.myId || host.phase !== 'ready')) {
    host.pending = {fragment, routeId};
    return;
  }

  const opening = openFragmentHashFromNavigation(fragment, isDefaultServer, alreadyCaptured);
  if(!isPrivateUsernameV1InviteFragment(fragment)) return opening;

  return Promise.resolve(opening).finally(() => {
    if(host.routeId === routeId) host.routeId = undefined;
  });
}

export function resumePendingFragment(host: FragmentRouteHost, replay: () => void) {
  if(host.phase !== 'ready' || !rootScope.myId) return;

  const pending = host.pending;
  host.pending = undefined;
  if(!pending || pending.routeId !== host.routeId) return;

  if(location.hash !== pending.fragment) appNavigationController.overrideHash(pending.fragment);
  replay();
}

// A v1 invite secret leaves the address bar at once; other fragments stay until their target opens.
export function openFragmentHashFromNavigation(fragment: string, isDefaultServer: boolean, alreadyCaptured: boolean) {
  const isInviteFragment = alreadyCaptured ?
    isPrivateUsernameV1InviteFragment(fragment) :
    restorePrivateUsernameV1InviteFragment(fragment);
  if(isInviteFragment && location.hash) appNavigationController.overrideHash('');
  return openFragmentHash(fragment, isDefaultServer);
}

// Opens a fragment that arrived through the address bar: a failed target leaves its code in the URL for a retry.
export async function openFragmentHash(fragment: string, isDefaultServer: boolean) {
  // The chunk is loaded, so the held copy of an invite code is no longer needed.
  if(isPrivateUsernameV1InviteFragment(fragment)) takePrivateUsernameV1InviteFragment();
  try {
    await openFragmentLink(fragment, isDefaultServer);
    if(location.hash === fragment) retireFragment(fragment);
  } catch(error) {
    // * the address belongs to whatever took this link's place
    if(error === CANCELLED) return;
    log.error('opening fragment link failed', error);
    if(isPrivateUsernameV1InviteFragment(fragment)) {
      if(!resolvePrivateUsernameV1InviteSecret(fragment)) {
        toastNew({langPackKey: 'Teagram.Invite.RetryUnavailable'});
        return;
      }

      void import('@/pages/privateUsernameInviteFlow')
      .then(({handleSignedInInviteLinks}) => handleSignedInInviteLinks())
      .catch((error) => {
        log.error('handling captured v1 invite failed', error);
        toastNew({langPackKey: 'Teagram.Invite.Retry'});
      });
    } else {
      toastNew({langPackKey: 'Error.AnError'});
    }
  }
}
