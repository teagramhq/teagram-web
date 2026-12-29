import appImManager from '@lib/appImManager';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import rootScope from '@lib/rootScope';
import namedPromises from '@helpers/namedPromises';
import {toastNew} from '@components/toast';
import {logger} from '@lib/logger';
import type {InternalLink} from '@lib/internalLink';
import {parsePrivatePostLinkIds, toAppMessageId} from '@lib/privatePostLinkIds';

const log = logger('PrivatePostLink');
// * the server's answers that refuse a channel for the access hash it was asked with
const REFUSALS: Set<ErrorType> = new Set(['PEER_ID_INVALID', 'CHANNEL_PRIVATE', 'CHANNEL_INVALID']);

// Throws what is not a refusal, so that the address bar can keep the link for another try.
export async function openPrivatePostLinkOrThrow(link: InternalLink.InternalLinkPrivatePost) {
  const managers = bindManagersToSession(rootScope.managers);
  const channelId = BigInt(link.channel);
  const numericChannelId = Number(channelId);
  if(!Number.isSafeInteger(numericChannelId) || BigInt(numericChannelId) !== channelId) {
    throw new Error('The channel ID cannot be represented by this client');
  }
  const {postId, commentId, threadId} = parsePrivatePostLinkIds(link);
  const appPostId = toAppMessageId(postId);
  const appCommentId = commentId === undefined ? undefined : toAppMessageId(commentId);
  const appThreadId = threadId === undefined ? undefined : toAppMessageId(threadId);
  const chatId = numericChannelId.toChatId();
  const userId = numericChannelId.toUserId();

  let {chat, isBotforum, user} = await namedPromises({
    chat: managers.appChatsManager.getChat(chatId),
    isBotforum: managers.appUsersManager.isBotforum(userId),
    user: managers.appUsersManager.getUser(userId)
  });

  let refusal: ErrorType;
  if(!chat && !isBotforum) {
    try {
      await managers.appChatsManager.resolveChannel(chatId);
    } catch(err) {
      refusal = (err as ApiError).type;
      if(!REFUSALS.has(refusal)) throw err;
      // * an unloaded channel was asked for without its hash, which refuses a member too;
      // * a member's hash comes with the dialogs
      await managers.appMessagesManager.fillConversations();
    }
    chat = await managers.appChatsManager.getChat(chatId);
  }

  // refused just now, or earlier: a former member's channel stays cached as forbidden
  if(!isBotforum && (!chat || chat._ === 'channelForbidden')) {
    log.warn('no access to the channel of a private post link', link.channel, refusal || chat?._ || 'no chat');
    toastNew({langPackKey: 'LinkNotFound'});
    return;
  }

  return appImManager.op({
    peer: chat || user,
    lastMsgId: appPostId,
    commentId: appCommentId,
    threadId: appThreadId,
    pollOption: link.option,
    stack: link.stack,
    mediaTimestamp: link.t && +link.t,
    wholeAlbum: link.single === undefined
  });
}

// For a click, where nobody else reports a failure.
export function openPrivatePostLink(link: InternalLink.InternalLinkPrivatePost) {
  return openPrivatePostLinkOrThrow(link).catch((error) => {
    log.error('opening a private post link failed', error);
    toastNew({langPackKey: 'Error.AnError'});
  });
}
