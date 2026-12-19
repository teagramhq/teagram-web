import {afterEach, expect, test, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  getManagersByAccount: vi.fn(),
  isUsingPasscode: vi.fn(async() => false),
  getAccount: vi.fn(async() => ({push_key: ''}))
}));

vi.mock('@config/debug', () => ({MOUNT_CLASS_TO: {}}));
vi.mock('@appManagers/appManagersManager', () => ({default: {getManagersByAccount: mocks.getManagersByAccount}}));
vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {isUsingPasscode: mocks.isUsingPasscode}}));
vi.mock('@lib/accounts/accountController', () => ({default: {get: mocks.getAccount}}));
vi.mock('@lib/crypto/cryptoMessagePort', () => ({default: {invokeCrypto: vi.fn()}}));
vi.mock('@lib/rootScope', () => ({default: {addEventListener: vi.fn()}}));
vi.mock('@lib/logger', () => ({logger: () => Object.assign(vi.fn(), {error: vi.fn(), warn: vi.fn()})}));
vi.mock('@helpers/bytes/bytesToBase64', () => ({default: () => ''}));

import {PushSingleManager} from '@appManagers/pushSingleManager';

afterEach(() => vi.clearAllMocks());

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
