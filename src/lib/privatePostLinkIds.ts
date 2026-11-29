export function parsePrivatePostLinkIds(link: {post: string, comment?: string, thread?: string}) {
  return {
    postId: BigInt(link.post),
    commentId: link.comment ? BigInt(link.comment) : undefined,
    threadId: link.thread ? BigInt(link.thread) : undefined
  };
}

export function toAppMessageId(messageId: bigint) {
  const number = Number(messageId);
  return Number.isSafeInteger(number) && BigInt(number) === messageId ? number : messageId;
}
