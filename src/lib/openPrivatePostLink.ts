import appImManager from '@lib/appImManager';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import rootScope from '@lib/rootScope';
import namedPromises from '@helpers/namedPromises';
import {toastNew} from '@components/toast';
import type {InternalLink} from '@lib/internalLink';
import {parsePrivatePostLinkIds, toAppMessageId} from '@lib/privatePostLinkIds';

export async function openPrivatePostLink(link: InternalLink.InternalLinkPrivatePost) {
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

  if(!chat && !isBotforum) {
    try {
      await managers.appChatsManager.resolveChannel(chatId);
      chat = await managers.appChatsManager.getChat(chatId);
    } catch(err) {
      toastNew({langPackKey: 'LinkNotFound'});
      throw err;
    }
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
