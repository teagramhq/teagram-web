import {describe, expect, test} from 'vitest';

import {STARTUP_CHUNK_GROUPS} from '../../scripts/startupChunkGroups';

describe('startup chunk groups', () => {
  test('keeps the byte comparator in the existing startup support chunk', () => {
    const startupSupport = STARTUP_CHUNK_GROUPS.find(({name}) => name === 'startup-support');

    expect(startupSupport?.test('/workspace/src/helpers/bytes/compareUint8Arrays.ts')).toBe(true);
  });
});
