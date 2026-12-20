import {afterEach, expect, it, vi} from 'vitest';

afterEach(() => {
  vi.resetModules();
  vi.restoreAllMocks();
});

async function createManager(error: Error) {
  const update = vi.fn().mockRejectedValue(error);
  vi.doMock('@lib/accounts/accountController', () => ({default: {update}}));

  const {ApiManager} = await import('@lib/appManagers/apiManager');
  const manager = Object.create(ApiManager.prototype) as any;
  manager.getAccountNumber = () => 1;
  const logError = vi.fn();
  manager.log = {error: logError};
  return {manager, update, logError};
}

it('logs a failed background account update when the base DC changes', async() => {
  const error = new Error('storage is unavailable');
  const {manager, update, logError} = await createManager(error);

  manager.setBaseDcId(2);

  expect(update).toHaveBeenCalledWith(1, {dcId: 2});
  await vi.waitFor(() => expect(logError).toHaveBeenCalledWith('failed to persist base dc', error));
});

it('logs a failed base DC clear without replacing the original 401', async() => {
  const error = new Error('storage is unavailable');
  const {manager, update, logError} = await createManager(error);
  const unauthorized = {code: 401, type: 'AUTH_KEY_UNREGISTERED'};
  manager.baseDcId = 2;
  manager.getNetworker = async() => ({
    wrapApiCall: vi.fn().mockRejectedValue(unauthorized),
    attachPromise: vi.fn()
  });

  await expect(manager.invokeApi('help.getConfig', {}, {noErrorBox: true})).rejects.toBe(unauthorized);
  expect(update).toHaveBeenCalledWith(1, {dcId: undefined});
  expect(logError).toHaveBeenCalledWith('failed to clear base dc', 1, 2, error);
});
