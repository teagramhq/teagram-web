import {describe, expect, it} from 'vitest';
import privatePostFragmentType from '@helpers/privatePostFragmentType';

describe('the type of a private post\'s fragment', () => {
  it.each([
    ['#~Qw_-0', 'Q'],
    ['#~Y0abc', 'Y'],
    ['#~Q', undefined],
    // another type of link: its second letter is part of the type
    ['#~QQHDpNc', undefined],
    ['#~RQHDpNc', undefined],
    ['#@Qw_-0', undefined],
    ['', undefined],
    [undefined, undefined]
  ])('of %s is %s', (fragment, type) => {
    expect(privatePostFragmentType(fragment)).toBe(type);
  });
});
