import {afterEach, expect, test, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  getManagersByAccount: vi.fn(),
  isUsingPasscode: vi.fn(async() => false),
  getAccount: vi.fn(async() => ({push_key: ''}))
}));

vi.mock('@config/debug', () => ({MOUNT_CLASS_TO: {}}));
vi.mock('@appManagers/appManagersManager', () => ({default: {getManagersByAccount: mocks.getManagersByAccount}}));
vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {isUsingPasscode: mocks.isUsingPasscode}}));
vi.mock('@lib/accounts/accountController', () => ({default: {get: mocks.getAccount, isSignedIn: () => true}}));
vi.mock('@lib/crypto/cryptoMessagePort', () => ({default: {invokeCrypto: vi.fn()}}));
vi.mock('@lib/rootScope', () => ({default: {addEventListener: vi.fn()}}));
vi.mock('@lib/logger', () => ({logger: () => Object.assign(vi.fn(), {error: vi.fn(), warn: vi.fn()})}));
vi.mock('@helpers/bytes/bytesToBase64', () => ({default: () => ''}));

import {PushSingleManager} from '@appManagers/pushSingleManager';

afterEach(() => vi.clearAllMocks());

test('a notification lookup uses the current slot even while registration has the old key', async() => {
  const manager = new PushSingleManager();
  (manager as any).keys = Promise.resolve([{idBase64: 'old', accountNumber: 2}]);
  const account = {push_key: 'current'};
  mocks.isUsingPasscode.mockResolvedValueOnce(true);
  mocks.getAccount.mockResolvedValueOnce(account);
  const lookup = vi.spyOn(manager as any, 'getKeyForAccountNumber').mockResolvedValue({idBase64: 'new'});
  await expect(manager.getKeysIdsWithAccounts(2)).resolves.toEqual([['new', 2]]);
  expect(mocks.getAccount).toHaveBeenCalledWith(2, true);
  expect(lookup).toHaveBeenCalledWith(2, true, account);
  await expect(manager.getKeysIdsWithAccounts()).resolves.toEqual([['old', 2]]);
});

test('a notification lookup ignores the cached key when the slot has been emptied', async() => {
  const manager = new PushSingleManager();
  (manager as any).keys = Promise.resolve([{idBase64: 'old', accountNumber: 2}]);
  mocks.isUsingPasscode.mockResolvedValueOnce(true);
  await expect(manager.getKeysIdsWithAccounts(2)).resolves.toEqual([]);
  expect(mocks.getAccount).toHaveBeenCalledWith(2, true);
});

test('retries key lookup through the push manager after account-manager startup fails', async() => {
  const startupError = new Error('account managers are not ready');
  const peerId = {toUserId: () => 100};
  mocks.getManagersByAccount
  .mockRejectedValueOnce(startupError)
  .mockResolvedValueOnce({1: {appPeersManager: {peerId}}});

  const manager = new PushSingleManager();

  await expect(manager.getKeysIdsWithAccounts()).rejects.toBe(startupError);
  await expect(manager.getKeysIdsWithAccounts()).resolves.toEqual([['', 1]]);

  expect(mocks.getManagersByAccount).toHaveBeenCalledTimes(2);
  expect(mocks.getAccount).toHaveBeenCalledWith(1);
});
