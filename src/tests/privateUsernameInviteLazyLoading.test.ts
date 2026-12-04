import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  loadV1InviteSecret: vi.fn(async() => 'a'.repeat(64))
}));

vi.mock('@lib/fragmentLink', () => ({
  FragmentLinkError: class FragmentLinkError extends Error {},
  decodeV1InviteSecret: mocks.loadV1InviteSecret
}));

import {parsePrivateUsernameInviteSecret} from '@/pages/privateUsernameInviteParse';

describe('private username invite parsing', () => {
  beforeEach(() => mocks.loadV1InviteSecret.mockClear());

  it('loads the v1 decoder only when a v1 invite is pasted', async() => {
    await expect(parsePrivateUsernameInviteSecret('not-an-invite')).resolves.toBeUndefined();
    await expect(parsePrivateUsernameInviteSecret(`${'b'.repeat(64)}`)).resolves.toBe('b'.repeat(64));
    expect(mocks.loadV1InviteSecret).not.toHaveBeenCalled();

    await expect(parsePrivateUsernameInviteSecret('https://web.teagram.io/#~QQexample')).resolves.toBe('a'.repeat(64));
    expect(mocks.loadV1InviteSecret).toHaveBeenCalledOnce();
    expect(mocks.loadV1InviteSecret).toHaveBeenCalledWith('#~QQexample');
  });

  it('keeps the parser out of the startup invite helpers', async() => {
    const startupModule = await import('@/pages/privateUsernameInvite');

    expect('parsePrivateUsernameInviteSecret' in startupModule).toBe(false);
  });
});
