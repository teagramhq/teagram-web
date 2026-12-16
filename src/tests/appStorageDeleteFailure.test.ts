import {describe, expect, test} from 'vitest';

import AppStorage from '@lib/storage';

describe('AppStorage delete failures', () => {
  test('rejects when deleting a plain storage entry fails', async() => {
    const failure = new Error('injected plain storage delete failure');
    const storage = new AppStorage<Record<string, unknown>, any>(
      {name: 'plain-delete-failure', stores: [{name: 'session'}]} as any,
      'session'
    );
    (storage as any).storage = {
      delete: async() => { throw failure; }
    };

    await expect(storage.delete('entry')).rejects.toBe(failure);
  });
});
