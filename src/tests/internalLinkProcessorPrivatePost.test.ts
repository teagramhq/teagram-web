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

  it('rejects message IDs that the app navigation APIs cannot represent exactly', () => {
    expect(toAppMessageId(BigInt(42))).toBe(42);
    expect(() => toAppMessageId(BigInt('9007199254740993'))).toThrow(/cannot be represented/);
  });
});
