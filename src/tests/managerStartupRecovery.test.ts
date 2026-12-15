import {describe, expect, it, vi} from 'vitest';

import {recoverFromManagerStartupFailure} from '@lib/mainWorker/managerStartupRecovery';

describe('manager startup recovery', () => {
  it('reloads tabs and terminates the worker after a non-slot startup failure', () => {
    const error = new Error('manager initialization failed');
    const log = {warn: vi.fn(), error: vi.fn()};
    const restart = vi.fn();

    recoverFromManagerStartupFailure(error, log, restart);

    expect(log.error).toHaveBeenCalledWith('failed to initialize account managers', error);
    expect(restart).toHaveBeenCalledOnce();
    expect(log.warn).not.toHaveBeenCalled();
  });
});
