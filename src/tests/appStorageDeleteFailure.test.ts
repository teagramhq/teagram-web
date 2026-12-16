import {describe, expect, test} from 'vitest';

import AppStorage from '@lib/storage';

describe('AppStorage delete failures', () => {
  test('does not reject when deleting a plain non-sensitive entry fails', async() => {
    const failure = new Error('injected plain storage delete failure');
    const storage = new AppStorage<Record<string, unknown>, any>(
      {name: 'plain-delete-failure', stores: [{name: 'session'}]} as any,
      'session'
    );
    (storage as any).storage = {
      delete: async() => { throw failure; }
    };

    await expect(storage.delete('entry')).resolves.toBeUndefined();
  });

  test('rejects when deleting a sensitive storage entry fails', async() => {
    const failure = new Error('injected sensitive storage delete failure');
    const storage = new AppStorage<Record<string, unknown>, any>(
      {name: 'sensitive-delete-failure', stores: [{name: 'session'}]} as any,
      'session',
      ['entry']
    );
    (storage as any).storage = {
      delete: async() => { throw failure; }
    };

    await expect(storage.delete('entry')).rejects.toBe(failure);
  });
});
