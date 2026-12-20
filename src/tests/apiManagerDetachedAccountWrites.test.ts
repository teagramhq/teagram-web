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

it('retries the same base DC on the next explicit save until it succeeds', async() => {
  const {manager, update, logError} = await createManager(new Error('offline'));
  manager.setBaseDcId(2);
  await vi.waitFor(() => expect(logError).toHaveBeenCalledOnce());
  expect(update).toHaveBeenCalledOnce();

  update.mockResolvedValueOnce({dcId: 2});
  manager.setBaseDcId(2);
  expect(update).toHaveBeenCalledTimes(2);
  await update.mock.results[1].value;
  manager.setBaseDcId(2);
  expect(update).toHaveBeenCalledTimes(2);
  expect(update).toHaveBeenLastCalledWith(1, {dcId: 2});
});

it('does not retry a superseded base DC write when its failure arrives late', async() => {
  const {manager, update, logError} = await createManager(new Error('offline'));
  let rejectOld: (error: Error) => void;
  update.mockReturnValueOnce(new Promise((_, reject) => { rejectOld = reject; })).mockResolvedValueOnce({dcId: 3});
  manager.getNetworker = async() => ({});
  manager.setOnDrainIfNeeded = vi.fn();
  manager.setBaseDcId(2);
  manager.setBaseDcId(3);
  rejectOld!(new Error('old write failed'));
  await vi.waitFor(() => expect(logError).toHaveBeenCalledOnce());
  manager.setBaseDcId(3);
  expect(update.mock.calls).toEqual([[1, {dcId: 2}], [1, {dcId: 3}]]);
});

it('logs a failed base DC clear without replacing the original 401', async() => {
  const error = new Error('storage is unavailable');
  const {manager, update, logError} = await createManager(error);
  const unauthorized = {code: 401, type: 'AUTH_KEY_UNREGISTERED'};
  manager.setBaseDcId(2);
  await vi.waitFor(() => expect(logError).toHaveBeenCalledWith('failed to persist base dc', error));
  manager.getNetworker = async() => ({
    wrapApiCall: vi.fn().mockRejectedValue(unauthorized),
    attachPromise: vi.fn()
  });

  await expect(manager.invokeApi('help.getConfig', {}, {noErrorBox: true})).rejects.toBe(unauthorized);
  expect(update).toHaveBeenCalledWith(1, {dcId: undefined});
  expect(logError).toHaveBeenCalledWith('failed to clear base dc', 1, 2, error);
  manager.setBaseDcId(2);
  expect(update.mock.calls).toEqual([[1, {dcId: 2}], [1, {dcId: undefined}]]);
});
