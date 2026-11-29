export function parsePrivatePostLinkIds(link: {post: string, comment?: string, thread?: string}) {
  return {
    postId: BigInt(link.post),
    commentId: link.comment ? BigInt(link.comment) : undefined,
    threadId: link.thread ? BigInt(link.thread) : undefined
  };
}

export function toAppMessageId(messageId: bigint) {
  const number = Number(messageId);
  if(!Number.isSafeInteger(number) || BigInt(number) !== messageId) {
    throw new Error('The message ID cannot be represented by this client');
  }
  return number;
}
