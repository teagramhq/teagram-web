import appImManager from '@lib/appImManager';
import type Chat from '@components/chat/chat';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {getAccountSession, isSessionLeaving, type AccountSession} from '@lib/accounts/getCurrentAccount';
import type {AppManagers} from '@lib/managers';
import rootScope from '@lib/rootScope';
import namedPromises from '@helpers/namedPromises';
import pause from '@helpers/schedulers/pause';
import privatePostFragmentType from '@helpers/privatePostFragmentType';
import mediaSizes from '@helpers/mediaSizes';
import appNavigationController from '@components/appNavigationController';
import {toastNew} from '@components/toast';
import {logger} from '@lib/logger';
import {onNextLink, type InternalLink} from '@lib/internalLink';
import {parsePrivatePostLinkIds, toAppMessageId} from '@lib/privatePostLinkIds';
import {makeFullMid} from '@appManagers/utils/messages/fullMid';

const log = logger('PrivatePostLink');
// * the server's answers that refuse a channel, to a request made for this link
const REFUSALS: Set<ErrorType> = new Set(['PEER_ID_INVALID', 'CHANNEL_PRIVATE', 'CHANNEL_INVALID']);
const REFUSED = new Error('The channel was refused');
const MISSING = new Error('The post was not found');
// * one limit for the whole opening, from the link to the post on screen
const OPENING_TIMEOUT = 15000;

/** How an opening ends that has nothing more to say: nobody is to hear of it, and the address is left as it is. */
export const CANCELLED = new Error('The private post link was cancelled');

type Opening = {
  // * nothing may move the user once it is over
  over: boolean,
  // * the app has been asked to open the chat, and `moving` until it answers
  shown: boolean,
  // * what the user had on screen when the app was asked
  moving?: {chat: Chat, peerId: PeerId, threadId: number, change: number},
  // * the chat the link leads to, and its topic or thread once the app is about to open it: going
  // * anywhere else cancels
  peerId: PeerId,
  threadId?: number,
  // * the address when the link was asked for
  address: string,
  // * the closing of a chat that did not end in its post, and the chat it goes back to
  closing?: Promise<unknown>,
  back?: PeerId,
  // * the user has gone on to something else
  left?: boolean
};

let cancelPending: () => void;

export function cancelPrivatePostLink() {
  cancelPending?.();
}

type Listing = {walk: Promise<unknown>, whole?: boolean, stale?: boolean};
const listings: WeakMap<AccountSession, Listing> = new WeakMap();

// * the server's list of the account's chats, loaded once a run: links opened at once wait for the
// * same one, and later ones take it as it is, since a channel joined after it comes with its updates.
// * After an opening ran out of time on one still loading, the next asks anew, rather than wait out
// * its retries, and takes whichever of the two is whole first
function listServerChats(managers: AppManagers) {
  const session = getAccountSession();
  const last = listings.get(session);
  if(last && (last.whole || !last.stale)) return last.walk;

  const fresh: Promise<unknown> = managers.dialogsStorage.getServerChannelsMissingLocally(true);
  // * the first to succeed of the two, and a failure only when both fail
  const listing: Listing = {walk: last ? Promise.race([last.walk.catch(() => fresh), fresh.catch(() => last.walk)]) : fresh};
  listings.set(session, listing);
  listing.walk.then(() => {
    listing.whole = true;
  }, () => {
    if(listings.get(session) === listing) listings.delete(session);
  });
  return listing.walk;
}

// * closes the chat, and resolves once the app has said so: it takes the address as it does
function closeChat(opening: Opening, reopen?: () => Promise<unknown>) {
  // * on the chat list of a narrow screen there is nothing to close: it would show the chat instead
  if(!appImManager.tabId && mediaSizes.isFloatingLeftSidebar) return;
  opening.back = reopen ? opening.peerId : appImManager.chats?.[appImManager.chats.length - 2]?.peerId;
  const told = new Promise<unknown>((resolve) => appImManager.addEventListener('peer_changed', resolve, {once: true}));
  // * a newer link can have come in by the address already, and it keeps it
  const {hash} = location;
  const cleanup: typeof appImManager.linkCleanup = appImManager.linkCleanup = {
    peers: [opening.peerId, opening.back],
    address: hash !== opening.address && hash.startsWith('#~') ? hash : undefined
  };
  // * a throw here must not keep the opening from ending
  const closing = new Promise((resolve) => resolve(reopen ? reopen() : appImManager.setPeer()))
  .then(() => Promise.race([told, pause(500)]))
  .catch((error: unknown) => log.error('closing the chat failed', error));
  // * a link opened meanwhile waits for it, so as not to be taken for the user going elsewhere
  cleanup.done = Promise.race([closing, pause(1000)]).then(() => {
    if(appImManager.linkCleanup === cleanup) appImManager.linkCleanup = undefined;
  });
  return closing;
}

type Destination = {peerId?: PeerId, threadId?: number, monoforumThreadId?: PeerId};
const leadsTo = ({peerId, threadId}: Opening, to: Destination) =>
  to.peerId === peerId && to.threadId === threadId && !to.monoforumThreadId;

/**
 * Stops a chat that is still opening when its link is given up: what of it is still on its way lands
 * nowhere, and the next opening of the chat starts over.
 */
function abandon(opening: Opening, from: Opening['moving']) {
  const {peerId} = opening;
  const {chat} = appImManager;
  // * not reached yet, which `dropped` sees to, or something else has taken its place
  if(!leadsTo(opening, chat) || (chat === from.chat && chat.bubbles?.peerChangeId === from.change)) return;
  chat.bubbles.cancelPeerChange();
  chat.peerChangeFailed = true;

  // * a jump within the chat the user was in leaves them in it
  const {threadId, type} = chat;
  return closeChat(opening, chat === from.chat && peerId === from.peerId ?
    () => appImManager.setInnerPeer({peerId, threadId, type}) :
    undefined);
}

// * a request made for this link, and not sent once its opening is over: nobody would hear the answer
const ask = <T>(opening: Opening, send: () => Promise<T>) => opening.over ?
  Promise.reject(CANCELLED) :
  send().catch((error: ApiError): never => {
    throw REFUSALS.has(error?.type) ? REFUSED : error;
  });

// * this opening's own read of the post, never one already waiting out its retries
const readPost = (managers: AppManagers, opening: Opening, offsetId: number) =>
  ask(opening, () => managers.appMessagesManager.requestHistory({peerId: opening.peerId, offsetId, limit: 1, fresh: true}));

/**
 * A channel the client does not hold is asked for without its access hash, which refuses a member
 * too. A member's hash comes with their chats, so only the server's list without it is a refusal.
 */
async function findListedChat(managers: AppManagers, chatId: ChatId, opening: Opening) {
  if(opening.over) throw CANCELLED;
  let listed = false, failure: unknown;
  const listing = listServerChats(managers).then(() => {
    listed = true;
  }, (error: unknown) => {
    listed = true;
    failure = error;
  });

  while(!opening.over) {
    const wasListed = listed;
    const chat = await managers.appChatsManager.getChat(chatId);
    if(chat) return chat;
    if(wasListed) {
      if(failure) throw failure;
      return;
    }

    await Promise.race([listing, pause(200)]);
  }
}

async function findChat(managers: AppManagers, chatId: ChatId, opening: Opening) {
  const chat = await managers.appChatsManager.getChat(chatId);
  if(chat) {
    // * the user may have been let back in
    if(chat._ !== 'channelForbidden') return chat;
    await ask(opening, () => managers.appChatsManager.getChannels([chatId]));
    return managers.appChatsManager.getChat(chatId);
  }

  try {
    await ask(opening, () => managers.appChatsManager.resolveChannel(chatId, true));
  } catch(error) {
    if(error !== REFUSED) throw error;
  }

  const found = await managers.appChatsManager.getChat(chatId) || await findListedChat(managers, chatId, opening);
  if(!found) throw REFUSED;
  return found;
}

async function open(
  managers: AppManagers,
  link: InternalLink.InternalLinkPrivatePost,
  chatId: ChatId,
  userId: UserId,
  opening: Opening,
  move: (options: Parameters<typeof appImManager.op>[0]) => Promise<unknown>
) {
  const {postId, commentId, threadId} = parsePrivatePostLinkIds(link);
  const appPostId = toAppMessageId(postId);
  const appCommentId = commentId === undefined ? undefined : toAppMessageId(commentId);
  const appThreadId = threadId === undefined ? undefined : toAppMessageId(threadId);
  const options = {
    lastMsgId: appPostId,
    commentId: appCommentId,
    threadId: appThreadId,
    pollOption: link.option,
    stack: link.stack,
    mediaTimestamp: link.t && +link.t,
    wholeAlbum: link.single === undefined
  };

  const {isBotforum, user} = await namedPromises({
    isBotforum: managers.appUsersManager.isBotforum(userId),
    user: managers.appUsersManager.getUser(userId)
  });
  if(isBotforum) {
    opening.peerId = userId.toPeerId(false);
    return move({...options, peer: user});
  }

  const chat = await findChat(managers, chatId, opening);
  const mid = await managers.appMessagesIdsManager.generateMessageId(appPostId, chatId);

  // * the comments are read by the server for every opening, and live in the discussion group
  if(appCommentId !== undefined && appThreadId === undefined) {
    const message = await ask(opening, () => managers.appMessagesManager.getDiscussionMessage(opening.peerId, mid, false, 0, true));
    if(!message) throw new Error('The post has no comments to show');
    const group = await managers.appChatsManager.getChat(message.peerId.toChatId());
    opening.peerId = message.peerId;
    return move({...options, peer: group, lastMsgId: appCommentId, threadId: message.mid});
  }

  // * a post the device holds is shown as it is. Otherwise the server decides, by reading it: what
  // * is cached around it says nothing about who may read it now
  const held = chat._ !== 'channelForbidden' && await managers.appMessagesManager.getMessageByPeer(opening.peerId, mid);
  if(!held) {
    await readPost(managers, opening, mid);
  }

  // * the read can have brought the channel itself where only its forbidden form was held, and the app
  // * finds the post in the first alone
  return move({...options, peer: held ? chat : await managers.appChatsManager.getChat(chatId)});
}

/**
 * Resolves once the post is shown, or the link is refused and the user told so. Throws what is not a
 * refusal, so that the address bar can keep the link for another try, and CANCELLED, which is also how
 * an opening ends whose post is not there.
 */
export async function openPrivatePostLinkOrThrow(link: InternalLink.InternalLinkPrivatePost) {
  cancelPrivatePostLink();
  // * when the link was asked for, if its code had to be loaded first
  const askedAt = appImManager.linkAskedAt || Date.now();
  const managers = bindManagersToSession(rootScope.managers);
  const channelId = BigInt(link.channel);
  const numericChannelId = Number(channelId);
  if(!Number.isSafeInteger(numericChannelId) || BigInt(numericChannelId) !== channelId) {
    throw new Error('The channel ID cannot be represented by this client');
  }
  const chatId = numericChannelId.toChatId();
  const session = getAccountSession();
  const address = location.hash;
  const opening: Opening = {over: false, shown: false, peerId: chatId.toPeerId(true), address};

  let stop: (reason: Error) => void;
  const stopped = new Promise<never>((_, reject) => stop = reject);
  const end = (reason: Error) => {
    if(opening.over) return;
    opening.over = true;
    // * an account switch closes its chats itself
    if(opening.moving && !isSessionLeaving(session)) opening.closing = abandon(opening, opening.moving);
    stop(reason);
  };
  const cancel = cancelPending = () => {
    opening.left = true;
    end(CANCELLED);
  };
  const timeout = setTimeout(() => {
    if(isSessionLeaving(session)) return end(CANCELLED);
    const listing = listings.get(session);
    if(listing) listing.stale = true;
    end(new Error('The post was not shown in time'));
  }, askedAt + OPENING_TIMEOUT - Date.now());

  // * another chat or link opened meanwhile takes the place of this one
  const onClick = (e: Event) => {
    const anchor = (e.target as Element).closest?.<HTMLElement>('a[href]');
    if(!anchor) return;
    const {peerId, threadId} = anchor.dataset;
    // * the chat list's row of the very chat that is opening asks for nothing else
    if(opening.over || !leadsTo(opening, {peerId: +peerId, threadId: threadId ? +threadId : undefined})) cancel();
  };
  // * once it is over, the closing of its own chat is still under way, and moves the app by itself
  const away = (to: Destination) => opening.over ?
    !!to.peerId && to.peerId !== opening.back :
    !leadsTo(opening, to);
  // * the chat is told before it takes the peer
  const onPeerChanging = (chat: Chat) => queueMicrotask(() => {
    if(chat === appImManager.chat && away(chat)) cancel();
  });
  const onChatChanging = ({to}: {to: Chat}) => {
    if(to.peerId && away(to)) cancel();
  };
  document.addEventListener('click', onClick, true);
  // * a link can be followed with no click on an anchor, such as by a bot's button
  onNextLink.push(cancel);
  appImManager.addEventListener('peer_changing', onPeerChanging);
  appImManager.addEventListener('chat_changing', onChatChanging);

  // * what the user had on screen before a chat that could not be opened
  let failedFrom: Opening['moving'];
  const move = (options: Parameters<typeof appImManager.op>[0]) => {
    if(opening.over || isSessionLeaving(session)) throw CANCELLED;
    const {chat} = appImManager;
    const from = opening.moving = {chat, peerId: chat.peerId, threadId: chat.threadId, change: chat.bubbles?.peerChangeId};
    opening.shown = true;
    // * the app's own lookups are behind once it asks: an account switch can have begun during them
    const dropped = (to: Destination) => {
      if(opening.over || isSessionLeaving(session)) return true;
      // * not always the chat asked for: the app follows a group to the one that took its place
      opening.peerId = to.peerId;
      opening.threadId = to.threadId;
      return false;
    };
    // * `fresh`: the chat's render must not wait on a request of an earlier try
    const target = {...options, waitForRender: true, quiet: true, fresh: true, dropped};
    return appImManager.op(target).then(async() => {
      // * a bot's topic has no post to show
      if(opening.over || target.peer?._ === 'user') return;
      // * for a post that is not there the chat goes to a neighbour of it, or nowhere
      const {chat} = appImManager;
      // * the app takes a post that is gone for a topic: one that is there has only lost its first message
      if(!target.lastMsgId && await managers.dialogsStorage.getForumTopic(chat.peerId, target.threadId)) return;
      const shown = target.lastMsgId && await chat.bubbles.getMountedBubble(makeFullMid(chat.peerId, target.lastMsgId));
      if(!shown) throw MISSING;
    }, (error: ApiError) => {
      failedFrom = from;
      // * the chat reads more than the post, the old group of an upgraded one too: only an answer for
      // * the history the link leads to refuses it
      const read = error?.historyOf;
      throw read && REFUSALS.has(error.type) && read.peerId === opening.peerId && read.threadId === opening.threadId ? REFUSED : error;
    }).finally(() => opening.moving = undefined);
  };

  const unlisten = () => {
    document.removeEventListener('click', onClick, true);
    appImManager.removeEventListener('peer_changing', onPeerChanging);
    appImManager.removeEventListener('chat_changing', onChatChanging);
    if(cancelPending === cancel) cancelPending = undefined;
  };
  let restored: Promise<void>;

  try {
    await Promise.race([open(managers, link, chatId, numericChannelId.toUserId(), opening, move), stopped]);
    if(isSessionLeaving(session)) throw CANCELLED;
  } catch(error) {
    if(error === CANCELLED) throw CANCELLED;
    if(isSessionLeaving(session)) {
      log.warn('a private post link failed as its account was left', error);
      throw CANCELLED;
    }
    const {chat} = appImManager;
    // * a chat the link took the user to stays selected when it fails, and does not always say that it
    // * failed: not for a history that fails once its answer has started. One given up has been seen to
    const taken = failedFrom && leadsTo(opening, chat) && (chat !== failedFrom.chat || !leadsTo(opening, failedFrom));
    if(!opening.over && opening.shown && chat.peerId === opening.peerId && (chat.peerChangeFailed || taken)) {
      opening.closing = closeChat(opening);
    }
    opening.over = true;

    // * the column that showed had taken the address, and takes it again as it closes
    if(opening.shown && error !== REFUSED && address.startsWith('#~')) {
      restored = Promise.resolve(opening.closing).then(() => {
        // * closing takes a moment, and the user may have gone on meanwhile
        if(!opening.left && !isSessionLeaving(session)) appNavigationController.overrideHash(address);
      });
    }

    if(error === MISSING) {
      // * in place of the chat's own word on it, not after it
      toastNew({langPackKey: 'MessageNotFound'});
      throw CANCELLED;
    }
    if(error !== REFUSED) throw error;
    log.warn('no access to the channel of a private post link', link.channel);
    toastNew({langPackKey: 'LinkNotFound'});
  } finally {
    clearTimeout(timeout);
    // * until the link is back in the address, going elsewhere still counts
    if(restored) void restored.catch((error) => log.error('restoring the link failed', error)).then(unlisten);
    else unlisten();
  }
}

/** Takes a link's fragment out of the address bar, and out of what a linked server's tab holds of it. */
export function retireFragment(fragment: string) {
  history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  appNavigationController.overrideHash('');
  (globalThis as {__TEAGRAM_CLEAR_CROSS_SERVER_PROFILE_FRAGMENT__?: (fragment: string) => void})
  .__TEAGRAM_CLEAR_CROSS_SERVER_PROFILE_FRAGMENT__?.(fragment);
}

// For a click, where nobody else reports a failure.
export function openPrivatePostLink(link: InternalLink.InternalLinkPrivatePost) {
  // * a private post's link still in the address gives way to this one: a reload would open it again
  if(privatePostFragmentType(location.hash)) retireFragment(location.hash);
  return openPrivatePostLinkOrThrow(link).catch((error) => {
    if(error === CANCELLED) return;
    log.error('opening a private post link failed', error);
    toastNew({langPackKey: 'Error.AnError'});
  });
}
