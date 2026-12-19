import {afterEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  networkerOptions: undefined as any,
  updateAccount: vi.fn()
}));

vi.mock('@lib/mtproto/networker', () => ({
  default: class {
    constructor(options: any) {
      mocks.networkerOptions = options;
    }
  }
}));

vi.mock('@lib/accounts/accountController', () => ({
  default: {update: mocks.updateAccount}
}));

import {NetworkerFactory} from '@appManagers/networkerFactory';

afterEach(() => {
  vi.clearAllMocks();
  mocks.networkerOptions = undefined;
});

describe('NetworkerFactory server salt persistence', () => {
  it('handles a failed account write from the server salt callback', async() => {
    const error = new Error('storage is unavailable');
    const logError = vi.fn();
    mocks.updateAccount.mockRejectedValue(error);

    const factory = Object.create(NetworkerFactory.prototype);
    Object.assign(factory, {
      accountNumber: 1,
      customDeviceModel: '',
      language: 'en',
      log: {error: logError},
      networkers: [],
      rootScope: {dispatchEvent: vi.fn()},
      timeManager: {},
      updatesProcessor: undefined,
      akStopped: false
    });

    factory.getNetworker({dcId: 2} as any);
    mocks.networkerOptions.onServerSalt(new Uint8Array([1, 2]));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mocks.updateAccount).toHaveBeenCalledWith(1, {dc2_server_salt: '0102'});
    expect(logError).toHaveBeenCalledWith('failed to persist updated server salt', error);
  });
});
