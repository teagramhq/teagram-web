import {afterEach, expect, it, vi} from 'vitest';

afterEach(() => {
  vi.resetModules();
  vi.restoreAllMocks();
});

it('handles a failed background account update when the base DC changes', async() => {
  const error = new Error('storage is unavailable');
  const catchHandler = vi.fn();
  const update = vi.fn().mockReturnValue({
    catch: (handler: (error: Error) => void) => {
      catchHandler(handler(error));
      return Promise.resolve();
    }
  });
  vi.doMock('@lib/accounts/accountController', () => ({default: {update}}));

  const {ApiManager} = await import('@lib/appManagers/apiManager');
  const manager = Object.create(ApiManager.prototype) as any;
  manager.getAccountNumber = () => 1;

  manager.setBaseDcId(2);

  expect(update).toHaveBeenCalledWith(1, {dcId: 2});
  expect(catchHandler).toHaveBeenCalledOnce();
});
