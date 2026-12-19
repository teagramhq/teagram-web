import {describe, expect, test, vi} from 'vitest';

import AppStorage from '@lib/storage';

describe('AppStorage delete failures', () => {
  test('does not reject when deleting a plain non-sensitive entry fails', async() => {
    const failure = new Error('injected plain storage delete failure');
    const storage = new AppStorage<Record<string, unknown>, any>(
      {name: 'plain-delete-failure', stores: [{name: 'session'}]} as any,
      'session'
    );
    const log = {error: vi.fn()};
    (storage as any).log = log;
    (storage as any).storageState = {
      kind: 'plain',
      storage: {delete: async() => { throw failure; }}
    };

    // Ordinary passcode-off deletes keep their best-effort contract: the caller resolves while the failure is logged.
    await expect(storage.delete('entry')).resolves.toBeUndefined();
    expect(log.error).toHaveBeenCalledWith('delete error', failure, ['entry']);
  });

  test('rejects when deleting a sensitive storage entry fails', async() => {
    const failure = new Error('injected sensitive storage delete failure');
    const storage = new AppStorage<Record<string, unknown>, any>(
      {name: 'sensitive-delete-failure', stores: [{name: 'session'}]} as any,
      'session',
      ['entry']
    );
    (storage as any).storageState = {
      kind: 'plain',
      storage: {delete: async() => { throw failure; }}
    };

    await expect(storage.delete('entry')).rejects.toBe(failure);
  });
});
