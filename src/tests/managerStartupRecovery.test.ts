import {describe, expect, it, vi} from 'vitest';

import {recoverFromManagerStartupFailure} from '@lib/mainWorker/managerStartupRecovery';

describe('manager startup recovery', () => {
  it('notifies the user of a non-slot startup failure without restarting the worker', () => {
    const error = new Error('manager initialization failed');
    const log = {warn: vi.fn(), error: vi.fn()};
    const restart = vi.fn();
    const notifyFailure = vi.fn();

    recoverFromManagerStartupFailure(error, log, restart, notifyFailure);

    expect(log.error).toHaveBeenCalledWith('failed to initialize account managers', error);
    expect(restart).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
    expect(notifyFailure).toHaveBeenCalledOnce();
  });

  it('restarts tabs and the worker when the account slot changed during startup', () => {
    const error = Object.assign(new Error('account slot changed'), {type: 'GUEST_ACCOUNT_SLOT_CHANGED'});
    const log = {warn: vi.fn(), error: vi.fn()};
    const restart = vi.fn();
    const notifyFailure = vi.fn();

    recoverFromManagerStartupFailure(error, log, restart, notifyFailure);

    expect(log.warn).toHaveBeenCalledWith('account changed during worker startup; reloading tabs', error);
    expect(log.error).not.toHaveBeenCalled();
    expect(restart).toHaveBeenCalledOnce();
    expect(notifyFailure).not.toHaveBeenCalled();
  });
});
