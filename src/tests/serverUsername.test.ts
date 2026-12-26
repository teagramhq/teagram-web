import {afterEach, describe, expect, it, vi} from 'vitest';
import {SERVER_USERNAME_DRAFT_KEY} from '@config/serverSelection';
import {takeUsernameDraft} from '@helpers/serverUsername';

describe('a kept username that cannot be read', () => {
  afterEach(() => {
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('is logged without the name', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    sessionStorage.setItem(SERVER_USERNAME_DRAFT_KEY, 'Alice_123');

    expect(takeUsernameDraft('web.teagram.io')).toBe('');

    expect(logged).toHaveBeenCalledExactlyOnceWith('Could not read the kept username', 'SyntaxError');
  });
});
