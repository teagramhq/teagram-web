import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  changeAccount: vi.fn(),
  sessionGet: vi.fn(),
  sessionSet: vi.fn(),
  sessionDelete: vi.fn(),
  leave: vi.fn()
}));

vi.mock('@lib/accounts/changeAccount', () => ({changeAccount: mocks.changeAccount}));
vi.mock('@lib/accounts/getValidatedAccount', () => ({getValidatedAccount: (value: number) => value}));
vi.mock('@lib/sessionStorage', () => ({
  default: {get: mocks.sessionGet, set: mocks.sessionSet, delete: mocks.sessionDelete}
}));

import {backToPreviousAccount} from '@/pages/backToPreviousAccount';

describe('backToPreviousAccount', () => {
  beforeEach(() => {
    mocks.changeAccount.mockReset();
    mocks.sessionGet.mockReset().mockResolvedValue(3);
    mocks.sessionSet.mockReset().mockResolvedValue(undefined);
    mocks.sessionDelete.mockReset().mockResolvedValue(undefined);
    mocks.leave.mockReset().mockResolvedValue(undefined);
  });

  it('gives no back handler on the first slot, where there is no account to return to', () => {
    expect(backToPreviousAccount(1)).toBeUndefined();
  });

  it('on another slot, leaves and switches back to the account it was added from', async() => {
    const back = backToPreviousAccount(2);

    await back({leave: mocks.leave, back: vi.fn()});

    expect(mocks.sessionSet).toHaveBeenCalledWith({should_animate_main: 1});
    expect(mocks.sessionGet).toHaveBeenCalledWith('previous_account');
    expect(mocks.sessionDelete).toHaveBeenCalledWith('previous_account');
    expect(mocks.leave).toHaveBeenCalledOnce();
    expect(mocks.changeAccount).toHaveBeenCalledWith(3);
  });
});
