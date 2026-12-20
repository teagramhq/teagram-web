import {afterEach, beforeEach, expect, it, vi} from 'vitest';

const logError = vi.hoisted(() => vi.fn());
vi.mock('@lib/logger', () => ({logger: () => ({error: logError})}));

const session = vi.hoisted(() => ({
  cached: {} as Record<string, any>,
  persisted: {} as Record<string, any>,
  writes: [] as Record<string, any>[]
}));

vi.mock('@lib/sessionStorage', () => ({default: {
  get: async(key: string) => session.cached[key],
  getFresh: async(key: string) => session.persisted[key],
  set: async(values: Record<string, any>) => {
    session.writes.push(values);
    Object.assign(session.persisted, values);
  },
  delete: async(key: string) => { delete session.persisted[key]; },
  flush: async() => {}
}}));

vi.mock('@config/app', () => ({default: {baseDcId: 2}}));
vi.mock('@config/serverContext', async(importOriginal) => {
  const original = await importOriginal<typeof import('@config/serverContext')>();
  return {...original, getServerStoragePrefix: () => ''};
});

import AccountController from '@lib/accounts/accountController';

beforeEach(() => {
  session.cached = {
    account2: {
      userId: 2,
      dcId: 2,
      dc2_auth_key: 'cached credential'
    }
  };
  session.persisted = {};
  session.writes.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('does not restore a cleared account from its cached backfill source', async() => {
  await AccountController.get(2);

  expect(session.persisted.account2).toBeUndefined();
  expect(session.writes.some((values) => Object.prototype.hasOwnProperty.call(values, 'account2'))).toBe(false);
});

it('keeps the account update successful when the account-count refresh fails', async() => {
  const error = new Error('storage is unavailable');
  vi.spyOn(AccountController, 'getTotalAccounts').mockRejectedValue(error);
  vi.spyOn(AccountController, 'updateStorageForLegacy').mockResolvedValue(undefined);

  const updated = await AccountController.update(1, {userId: 2});

  expect(updated.userId).toBe(2);
  await vi.waitFor(() => expect(logError).toHaveBeenCalledWith('failed to refresh number_of_accounts', error));
  expect(session.persisted.number_of_accounts).toBeUndefined();
});
