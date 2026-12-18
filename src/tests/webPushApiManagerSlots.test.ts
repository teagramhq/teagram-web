import {afterEach, expect, test, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  getAccounts: vi.fn(),
  getKeysIdsBase64: vi.fn(),
  getKeysIdsWithAccounts: vi.fn(),
  invokeVoid: vi.fn()
}));

vi.mock('@lib/accounts/accountController', () => ({default: {getAccounts: mocks.getAccounts}}));
vi.mock('@lib/apiManagerProxy', () => ({default: {pushSingleManager: {
  getKeysIdsBase64: mocks.getKeysIdsBase64,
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
  mocks.getKeysIdsBase64.mockResolvedValue(['key-one', 'key-three']);
  mocks.getKeysIdsWithAccounts.mockResolvedValue([
    {keyIdBase64: 'key-one', accountNumber: 1},
    {keyIdBase64: 'key-three', accountNumber: 3}
  ]);

  const manager = new WebPushApiManager() as any;
  manager.isAvailable = true;
  manager.serviceMessagePort = {invokeVoid: mocks.invokeVoid};
  await manager.isAliveNotify();

  expect(mocks.invokeVoid).toHaveBeenCalledWith('pushPing', expect.objectContaining({
    accounts: {1: 100, 3: 300},
    keysIdsBase64: ['key-one', 'key-three'],
    keysIdsWithAccounts: [
      {keyIdBase64: 'key-one', accountNumber: 1},
      {keyIdBase64: 'key-three', accountNumber: 3}
    ]
  }));
});
