import {afterEach, expect, test, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  getAccounts: vi.fn(),
  getKeysIdsWithAccounts: vi.fn(),
  invokeVoid: vi.fn()
}));

vi.mock('@lib/accounts/accountController', () => ({default: {getAccounts: mocks.getAccounts}}));
vi.mock('@lib/apiManagerProxy', () => ({default: {pushSingleManager: {
  getKeysIdsWithAccounts: mocks.getKeysIdsWithAccounts
}}}));
vi.mock('@lib/langPack', () => ({default: {format: (key: string) => key}}));
vi.mock('@lib/singleInstance', () => ({default: {}}));
vi.mock('@components/appNavigationController', () => ({default: {}}));

import {WebPushApiManager} from '@lib/webPushApiManager';

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllTimers();
  vi.clearAllMocks();
});

test('sends push key IDs with their sparse account slots', async() => {
  vi.useFakeTimers();
  mocks.getAccounts.mockResolvedValue([
    [1, {userId: 100}],
    [3, {userId: 300}]
  ]);
  mocks.getKeysIdsWithAccounts.mockResolvedValue([
    ['key-one', 1],
    ['key-three', 3]
  ]);

  const manager = new WebPushApiManager() as any;
  manager.isAvailable = true;
  manager.serviceMessagePort = {invokeVoid: mocks.invokeVoid};
  await manager.isAliveNotify();

  expect(mocks.invokeVoid).toHaveBeenCalledWith('pushPing', expect.objectContaining({
    accounts: {1: 100, 3: 300},
    keysIdsBase64: ['key-one', 'key-three'],
    keysIdsWithAccounts: [['key-one', 1], ['key-three', 3]]
  }));
});

test('reschedules a failed ping and sends it after push managers recover', async() => {
  vi.useFakeTimers();
  mocks.getAccounts.mockResolvedValue([[1, {userId: 100}]]);
  mocks.getKeysIdsWithAccounts
  .mockRejectedValueOnce(new Error('account managers are still starting'))
  .mockResolvedValueOnce([['key-one', 1]]);

  const manager = new WebPushApiManager() as any;
  manager.isAvailable = true;
  manager.serviceMessagePort = {invokeVoid: mocks.invokeVoid};

  await expect(manager.isAliveNotify()).resolves.toBeUndefined();
  expect(mocks.invokeVoid).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(1);

  await vi.advanceTimersByTimeAsync(10000);

  expect(mocks.getKeysIdsWithAccounts).toHaveBeenCalledTimes(2);
  expect(mocks.invokeVoid).toHaveBeenCalledWith('pushPing', expect.objectContaining({
    accounts: {1: 100},
    keysIdsWithAccounts: [['key-one', 1]]
  }));
});
