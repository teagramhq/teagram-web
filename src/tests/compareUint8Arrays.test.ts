import {describe, expect, test} from 'vitest';

import compareUint8Arrays from '@helpers/bytes/compareUint8Arrays';

describe('compareUint8Arrays', () => {
  test('compares large aligned views and detects differences in each section', () => {
    const leftBuffer = new Uint8Array(132);
    const rightBuffer = new Uint8Array(136);
    const left = leftBuffer.subarray(1, 130);
    const right = rightBuffer.subarray(5, 134);
    left.forEach((_, index) => { left[index] = index % 251; });
    right.set(left);

    expect(compareUint8Arrays(left, right)).toBe(true);

    for(const index of [0, 3, 64, 126, 127, 128]) {
      right[index] ^= 0xff;
      expect(compareUint8Arrays(left, right)).toBe(false);
      right[index] ^= 0xff;
    }
  });

  test('uses the byte path for differently aligned views', () => {
    const left = new Uint8Array(129).subarray(1);
    const right = new Uint8Array(130).subarray(2);
    left.fill(7);
    right.set(left);

    expect(compareUint8Arrays(left, right)).toBe(true);
    right[100] = 8;
    expect(compareUint8Arrays(left, right)).toBe(false);
  });

  test('rejects different lengths', () => {
    expect(compareUint8Arrays(new Uint8Array(64), new Uint8Array(65))).toBe(false);
  });
});
