import {describe, expect, it} from 'vitest';

import {parsePrivatePostLinkIds, toAppMessageId} from '@/lib/privatePostLinkIds';

describe('private post link IDs', () => {
  it('keeps 63-bit post, comment, and thread IDs exact', () => {
    expect(parsePrivatePostLinkIds({
      post: '9007199254740993',
      comment: '9007199254740995',
      thread: '9007199254740997'
    })).toEqual({
      postId: BigInt('9007199254740993'),
      commentId: BigInt('9007199254740995'),
      threadId: BigInt('9007199254740997')
    });
  });

  it('uses numbers only when the message ID is exactly representable', () => {
    expect(toAppMessageId(BigInt(42))).toBe(42);
    expect(toAppMessageId(BigInt('9007199254740993'))).toBe(BigInt('9007199254740993'));
  });
});
