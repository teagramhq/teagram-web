import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  loaderModuleLoaded: vi.fn(),
  loadV1InviteSecret: vi.fn(async() => 'a'.repeat(64))
}));

vi.mock('@helpers/loadFragmentLinks', () => {
  mocks.loaderModuleLoaded();
  return {loadV1InviteSecret: mocks.loadV1InviteSecret};
});

describe('private username invite parsing', () => {
  beforeEach(() => {
    vi.resetModules();
    mocks.loaderModuleLoaded.mockClear();
    mocks.loadV1InviteSecret.mockClear();
  });

  it('loads the v1 decoder only when a v1 invite is pasted', async() => {
    const {parsePrivateUsernameInviteSecret} = await import('@/pages/privateUsernameInvite');

    expect(mocks.loaderModuleLoaded).not.toHaveBeenCalled();
    await expect(parsePrivateUsernameInviteSecret('not-an-invite')).resolves.toBeUndefined();
    expect(mocks.loaderModuleLoaded).not.toHaveBeenCalled();

    await expect(parsePrivateUsernameInviteSecret('https://web.teagram.io/#~RQexample')).resolves.toBe('a'.repeat(64));
    expect(mocks.loaderModuleLoaded).toHaveBeenCalledOnce();
    expect(mocks.loadV1InviteSecret).toHaveBeenCalledOnce();
    expect(mocks.loadV1InviteSecret).toHaveBeenCalledWith('#~RQexample');
  });
});
