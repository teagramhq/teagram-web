import {describe, expect, it, vi} from 'vitest';

import {
  createManagerStartupFailureNotifications,
  recoverFromManagerStartupFailure
} from '@lib/mainWorker/managerStartupRecovery';

describe('manager startup recovery', () => {
  it('notifies connected and late tabs but skips disconnected tabs', () => {
    const notifications: string[] = [];
    const startupFailure = createManagerStartupFailureNotifications(
      (source: string) => notifications.push(source),
      () => {}
    );

    startupFailure.tabConnected('tab 1');
    startupFailure.tabConnected('tab 2');
    startupFailure.tabConnected('disconnected tab');
    startupFailure.tabDisconnected('disconnected tab');

    startupFailure.managerStartupFailed();
    expect(notifications).toEqual(['tab 1', 'tab 2']);

    startupFailure.tabConnected('late tab');
    expect(notifications).toEqual(['tab 1', 'tab 2', 'late tab']);
  });

  it('sends readiness before replaying a startup failure to a late tab', () => {
    const notifications: string[] = [];
    const startupFailure = createManagerStartupFailureNotifications(
      (source: string) => notifications.push(`failure: ${source}`),
      (source: string) => notifications.push(`ready: ${source}`)
    );

    startupFailure.managerStartupFailed();
    startupFailure.tabConnected('late tab');

    expect(notifications).toEqual(['ready: late tab', 'failure: late tab']);
  });

  it('stops replaying a startup failure after a request-driven retry resolves', async() => {
    const notifications: string[] = [];
    const startupFailure = createManagerStartupFailureNotifications(
      (source: string) => notifications.push(source),
      () => {}
    );
    let resolveManagers!: (managers: object) => void;
    const managers = new Promise<object>((resolve) => {
      resolveManagers = resolve;
    });

    startupFailure.managerStartupFailed();
    const pendingManagers = startupFailure.resolveManagers(managers);
    startupFailure.tabConnected('tab during retry');
    expect(notifications).toEqual(['tab during retry']);

    resolveManagers({});
    await pendingManagers;
    startupFailure.tabConnected('tab after recovery');

    expect(notifications).toEqual(['tab during retry']);
  });

  it('recovers once per manager creation attempt and restarts on a slot change during retry', async() => {
    const notifications: string[] = [];
    const log = {warn: vi.fn(), error: vi.fn()};
    const restart = vi.fn();
    let markStartupFailed = () => {};
    const startupFailure = createManagerStartupFailureNotifications(
      (source: string) => notifications.push(source),
      () => {},
      (error: unknown) => recoverFromManagerStartupFailure(error, log, restart, () => markStartupFailed())
    );
    markStartupFailed = startupFailure.managerStartupFailed;

    startupFailure.tabConnected('first tab');
    const storageError = new Error('storage initialization failed');
    const failedAttempt = Promise.reject(storageError);
    const firstWaiter = startupFailure.resolveManagers(failedAttempt);
    const secondWaiter = startupFailure.resolveManagers(failedAttempt);
    await Promise.all([firstWaiter.catch((): undefined => undefined), secondWaiter.catch((): undefined => undefined)]);

    expect(log.error).toHaveBeenCalledOnce();
    expect(notifications).toEqual(['first tab']);

    startupFailure.tabConnected('retrying tab');
    const slotError = Object.assign(new Error('account slot changed'), {type: 'GUEST_ACCOUNT_SLOT_CHANGED'});
    const retryAttempt = Promise.reject(slotError);
    const firstRetry = startupFailure.resolveManagers(retryAttempt);
    const secondRetry = startupFailure.resolveManagers(retryAttempt);
    await Promise.all([firstRetry.catch((): undefined => undefined), secondRetry.catch((): undefined => undefined)]);

    expect(log.warn).toHaveBeenCalledOnce();
    expect(restart).toHaveBeenCalledOnce();
    expect(notifications).toEqual(['first tab', 'retrying tab']);
  });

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
