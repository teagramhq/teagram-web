import appImManager from '@lib/appImManager';
import type Chat from '@components/chat/chat';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {getAccountSession, isSessionLeaving, type AccountSession} from '@lib/accounts/getCurrentAccount';
import type {AppManagers} from '@lib/managers';
import rootScope from '@lib/rootScope';
import namedPromises from '@helpers/namedPromises';
import pause from '@helpers/schedulers/pause';
import mediaSizes from '@helpers/mediaSizes';
import appNavigationController from '@components/appNavigationController';
import {toastNew} from '@components/toast';
import {logger} from '@lib/logger';
import type {InternalLink} from '@lib/internalLink';
import {parsePrivatePostLinkIds, toAppMessageId} from '@lib/privatePostLinkIds';

const log = logger('PrivatePostLink');
// * the server's answers that refuse a channel, to a request made for this link
const REFUSALS: Set<ErrorType> = new Set(['PEER_ID_INVALID', 'CHANNEL_PRIVATE', 'CHANNEL_INVALID']);
const REFUSED = new Error('The channel was refused');
// * one limit for the whole opening, from the link to the post on screen
const OPENING_TIMEOUT = 15000;

/** How a cancelled opening ends: nobody is to hear of it, and the address is no longer its own. */
export const CANCELLED = new Error('The private post link was cancelled');

type Opening = {
  // * nothing may move the user once it is over
  over: boolean,
  // * the app has been asked to open the chat, and `moving` until it answers
  shown: boolean,
  moving?: boolean,
  // * the chat the link leads to, and its topic or thread once the app is about to open it: going
  // * anywhere else cancels
  peerId: PeerId,
  threadId?: number,
  // * what the user had on screen when it was asked
  from?: {chat: Chat, peerId: PeerId, change: number},
  // * the closing of a chat that did not end in its post
  closing?: Promise<unknown>
};

let cancelPending: () => void;

export function cancelPrivatePostLink() {
  cancelPending?.();
}

type Listing = {walk: Promise<unknown>, stale?: boolean};
const listings: WeakMap<AccountSession, Listing> = new WeakMap();

// * the server's list of the account's chats; links opened at once wait for the same one. After an
// * opening ran out of time on it the next one asks anew, rather than wait out its retries, and
// * takes whichever of the two is whole first
function listServerChats(managers: AppManagers) {
  const session = getAccountSession();
  const last = listings.get(session);
  if(last && !last.stale) return last.walk;

  const fresh: Promise<unknown> = managers.dialogsStorage.getServerChannelsMissingLocally();
  // * the first to succeed of the two, and a failure only when both fail
  const listing: Listing = {walk: last ? Promise.race([last.walk.catch(() => fresh), fresh.catch(() => last.walk)]) : fresh};
  listings.set(session, listing);
  const forget = () => {
    if(listings.get(session) === listing) listings.delete(session);
  };
  listing.walk.then(forget, forget);
  return listing.walk;
}

// * closes the chat, and resolves once the app has said so: it takes the address as it does
function closeChat(reopen?: () => Promise<unknown>) {
  // * on the chat list of a narrow screen there is nothing to close: it would show the chat instead
  if(!appImManager.tabId && mediaSizes.isFloatingLeftSidebar) return;
  const told = new Promise<unknown>((resolve) => appImManager.addEventListener('peer_changed', resolve, {once: true}));
  return (reopen ? reopen() : appImManager.setPeer())
  .then(() => Promise.race([told, pause(500)]))
  .catch((error: unknown) => log.error('closing the chat failed', error));
}

type Destination = {peerId?: PeerId, threadId?: number, monoforumThreadId?: PeerId};
const leadsTo = ({peerId, threadId}: Opening, to: Destination) =>
  to.peerId === peerId && to.threadId === threadId && !to.monoforumThreadId;

/**
 * Stops a chat that is still opening when its link is given up: what of it is still on its way lands
 * nowhere, and the next opening of the chat starts over.
 */
function abandon(opening: Opening) {
  const {peerId, from} = opening;
  const {chat} = appImManager;
  // * not reached yet, which `dropped` sees to, or something else has taken its place
  if(!leadsTo(opening, chat) || (chat === from.chat && chat.bubbles?.setPeerTempId === from.change)) return;
  chat.bubbles.setPeerTempId++;
  chat.peerChangeFailed = true;

  // * a jump within the chat the user was in leaves them in it
  const {threadId, type} = chat;
  return closeChat(chat === from.chat && peerId === from.peerId ?
    () => appImManager.setInnerPeer({peerId, threadId, type}) :
    undefined);
}

const ask = <T>(request: Promise<T>) => request.catch((error: ApiError): never => {
  throw REFUSALS.has(error.type) ? REFUSED : error;
});

/**
 * A channel the client does not hold is asked for without its access hash, which refuses a member
 * too. A member's hash comes with their chats, so only the server's list without it is a refusal.
 */
async function findListedChat(managers: AppManagers, chatId: ChatId, opening: Opening) {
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
    await ask(managers.appChatsManager.getChannels([chatId]));
    return managers.appChatsManager.getChat(chatId);
  }

  try {
    await ask(managers.appChatsManager.resolveChannel(chatId));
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
    const message = await ask(managers.appMessagesManager.getDiscussionMessage(opening.peerId, mid, true));
    if(!message) throw new Error('The post has no comments to show');
    const group = await managers.appChatsManager.getChat(message.peerId.toChatId());
    opening.peerId = message.peerId;
    return move({...options, peer: group, lastMsgId: appCommentId, threadId: message.mid});
  }

  // * a post the device holds is shown as it is. Otherwise the server decides, by reading it: what
  // * is cached around it says nothing about who may read it now
  const held = chat._ !== 'channelForbidden' && await managers.appMessagesManager.getMessageByPeer(opening.peerId, mid);
  if(!held) {
    await ask(managers.appMessagesManager.requestHistory({peerId: opening.peerId, offsetId: mid, limit: 1}, true));
  }

  return move({...options, peer: chat});
}

/**
 * Resolves once the post is shown, or the link is refused and the user told so. Throws what is not a
 * refusal, so that the address bar can keep the link for another try, and CANCELLED.
 */
export async function openPrivatePostLinkOrThrow(link: InternalLink.InternalLinkPrivatePost) {
  cancelPrivatePostLink();
  const managers = bindManagersToSession(rootScope.managers);
  const channelId = BigInt(link.channel);
  const numericChannelId = Number(channelId);
  if(!Number.isSafeInteger(numericChannelId) || BigInt(numericChannelId) !== channelId) {
    throw new Error('The channel ID cannot be represented by this client');
  }
  const chatId = numericChannelId.toChatId();
  const session = getAccountSession();
  const address = location.hash;
  const opening: Opening = {over: false, shown: false, peerId: chatId.toPeerId(true)};

  let stop: (reason: Error) => void;
  const stopped = new Promise<never>((_, reject) => stop = reject);
  const end = (reason: Error) => {
    if(opening.over) return;
    opening.over = true;
    // * an account switch closes its chats itself
    if(opening.moving && !isSessionLeaving(session)) opening.closing = abandon(opening);
    stop(reason);
  };
  const cancel = cancelPending = () => end(CANCELLED);
  const timeout = setTimeout(() => {
    if(isSessionLeaving(session)) return end(CANCELLED);
    const listing = listings.get(session);
    if(listing) listing.stale = true;
    end(new Error('The post was not shown in time'));
  }, OPENING_TIMEOUT);

  // * another chat or link opened meanwhile takes the place of this one
  const onClick = (e: Event) => {
    const anchor = (e.target as Element).closest?.<HTMLElement>('a[href]');
    if(!anchor) return;
    const {peerId, threadId} = anchor.dataset;
    // * the chat list's row of the very chat that is opening asks for nothing else
    if(!leadsTo(opening, {peerId: +peerId, threadId: threadId ? +threadId : undefined})) cancel();
  };
  // * the chat is told before it takes the peer
  const onPeerChanging = (chat: Chat) => queueMicrotask(() => {
    if(chat === appImManager.chat && !leadsTo(opening, chat)) cancel();
  });
  const onChatChanging = ({to}: {to: Chat}) => {
    if(to.peerId && !leadsTo(opening, to)) cancel();
  };
  document.addEventListener('click', onClick, true);
  appImManager.addEventListener('peer_changing', onPeerChanging);
  appImManager.addEventListener('chat_changing', onChatChanging);

  const move = (options: Parameters<typeof appImManager.op>[0]) => {
    if(opening.over || isSessionLeaving(session)) throw CANCELLED;
    const {chat} = appImManager;
    opening.from = {chat, peerId: chat.peerId, change: chat.bubbles?.setPeerTempId};
    opening.shown = opening.moving = true;
    // * the app's own lookups are behind once it asks: an account switch can have begun during them
    const dropped = (to: Destination) => {
      if(opening.over || isSessionLeaving(session)) return true;
      // * not always the chat asked for: the app follows a group to the one that took its place
      opening.peerId = to.peerId;
      opening.threadId = to.threadId;
      return false;
    };
    return ask(appImManager.op({...options, waitForRender: true, quiet: true, dropped}))
    .finally(() => opening.moving = false);
  };

  try {
    await Promise.race([open(managers, link, chatId, numericChannelId.toUserId(), opening, move), stopped]);
    if(isSessionLeaving(session)) throw CANCELLED;
  } catch(error) {
    if(error === CANCELLED || isSessionLeaving(session)) throw CANCELLED;
    const {chat} = appImManager;
    // * a chat that failed to open stays hidden by itself; one given up has been seen to already
    if(!opening.over && opening.shown && chat.peerId === opening.peerId && chat.peerChangeFailed) {
      opening.closing = closeChat();
    }
    opening.over = true;

    // * the column that showed had taken the address, and takes it again as it closes
    if(opening.shown && error !== REFUSED && address.startsWith('#~')) {
      void Promise.resolve(opening.closing).then(() => appNavigationController.overrideHash(address));
    }

    if(error !== REFUSED) throw error;
    log.warn('no access to the channel of a private post link', link.channel);
    toastNew({langPackKey: 'LinkNotFound'});
  } finally {
    clearTimeout(timeout);
    document.removeEventListener('click', onClick, true);
    appImManager.removeEventListener('peer_changing', onPeerChanging);
    appImManager.removeEventListener('chat_changing', onChatChanging);
    if(cancelPending === cancel) cancelPending = undefined;
  }
}

// For a click, where nobody else reports a failure.
export function openPrivatePostLink(link: InternalLink.InternalLinkPrivatePost) {
  return openPrivatePostLinkOrThrow(link).catch((error) => {
    if(error === CANCELLED) return;
    log.error('opening a private post link failed', error);
    toastNew({langPackKey: 'Error.AnError'});
  });
}
