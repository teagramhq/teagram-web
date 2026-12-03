import {toastNew} from '@components/toast';
import {logger} from '@lib/logger';
import {INTERNAL_LINK_TYPE} from '@lib/internalLink';
import internalLinkProcessor from '@lib/internalLinkProcessor';
import appImManager from '@lib/appImManager';
import rootScope from '@lib/rootScope';
import {decodeFragmentLink, dispatchDefaultServerFragmentLink, encodeBase64Url, type FragmentLink} from '@lib/fragmentLink';
import {DEFAULT_SERVER_HOST} from '@config/serverHost';
import appNavigationController from '@components/appNavigationController';
import {toAppMessageId} from '@lib/privatePostLinkIds';

const log = logger('FragmentLinkOpen');
type FragmentLinkRuntime = typeof globalThis & {
  __TEAGRAM_ROUTE_CROSS_SERVER_FRAGMENT__?: (fragment: string) => Promise<boolean>,
  __TEAGRAM_CLEAR_CROSS_SERVER_PROFILE_FRAGMENT__?: (fragment: string) => void
};

// Unlike `appImManager.openUsername`, an unexpected failure reaches the caller so the code stays in the URL for a retry.
async function openUsernameOrThrow(userName: string, lastMsgId?: number) {
  let peer;
  try {
    peer = await rootScope.managers.appUsersManager.resolveUsername(userName);
  } catch(err) {
    const type = (err as {type?: string}).type;
    if(type !== 'USERNAME_NOT_OCCUPIED' && type !== 'USERNAME_INVALID') throw err;
    toastNew({langPackKey: type === 'USERNAME_INVALID' ? 'Alert.UserDoesntExists' : 'NoUsernameFound'});
    return;
  }

  return appImManager.op({peer, lastMsgId});
}

function processFragmentLink(link: FragmentLink) {
  switch(link.type) {
    case 1:
      return openUsernameOrThrow(link.username);
    case 2:
      return openUsernameOrThrow(link.username, toAppMessageId(link.messageId) as number);
    case 3:
      return internalLinkProcessor.processPrivatePostLink({
        _: INTERNAL_LINK_TYPE.PRIVATE_POST,
        channel: link.channelId.toString(),
        post: link.messageId.toString()
      });
    case 4:
      return internalLinkProcessor.processJoinChatLink({
        _: INTERNAL_LINK_TYPE.JOIN_CHAT,
        invite: encodeBase64Url(link.hash)
      }, true);
    case 6:
    case 7:
      return internalLinkProcessor.processStickerSetLink({
        _: link.type === 7 ? INTERNAL_LINK_TYPE.EMOJI_SET : INTERNAL_LINK_TYPE.STICKER_SET,
        set: link.shortName
      });
  }
}

export async function openFragmentLink(fragment: string, isDefaultServer: boolean) {
  return dispatchDefaultServerFragmentLink(fragment, processFragmentLink, isDefaultServer);
}

export type FragmentRouteHost = {
  fragmentLinksStartupReady: boolean,
  pendingStartupFragmentLink?: string,
  latestFragmentHash?: string
};

// Decides when a fragment that arrived through the address bar may open: a cold-start profile or message link
// waits for sign-in and for the dialog state, and a later route replaces it.
export function routeFragmentHash(
  host: FragmentRouteHost,
  fragment: string,
  isDefaultServer: boolean,
  reportFailure: (error: unknown) => void
) {
  if(host.latestFragmentHash !== fragment) return;
  try {
    const link = decodeFragmentLink(fragment);
    if(link.host && link.host !== DEFAULT_SERVER_HOST && link.type !== 5) {
      const route = (globalThis as FragmentLinkRuntime).__TEAGRAM_ROUTE_CROSS_SERVER_FRAGMENT__;
      void (route?.(fragment) || Promise.resolve(false)).catch(reportFailure);
      return;
    }
  } catch(error) {
    log.error('fragment route decoding failed', error);
    return;
  }
  if(!rootScope.myId || !host.fragmentLinksStartupReady) {
    host.pendingStartupFragmentLink = fragment;
    return;
  }

  return openFragmentHash(fragment, isDefaultServer);
}

export function resumePendingFragment(host: FragmentRouteHost, replay: () => void) {
  if(!host.fragmentLinksStartupReady || !rootScope.myId) return;

  const fragment = host.pendingStartupFragmentLink;
  host.pendingStartupFragmentLink = undefined;
  if(!fragment || host.latestFragmentHash !== fragment) return;

  if(location.hash !== fragment) appNavigationController.overrideHash(fragment);
  replay();
}

// Opens a fragment that arrived through the address bar: a failed target leaves its code in the URL for a retry.
export async function openFragmentHash(fragment: string, isDefaultServer: boolean) {
  try {
    await openFragmentLink(fragment, isDefaultServer);
    if(location.hash === fragment) {
      window.history.replaceState(window.history.state, '', `${location.pathname}${location.search}`);
      appNavigationController.overrideHash('');
      (globalThis as FragmentLinkRuntime).__TEAGRAM_CLEAR_CROSS_SERVER_PROFILE_FRAGMENT__?.(fragment);
    }
  } catch(error) {
    log.error('opening fragment link failed', error);
    toastNew({langPackKey: 'Error.AnError'});
  }
}
