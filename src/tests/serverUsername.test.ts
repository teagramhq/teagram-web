import {afterEach, describe, expect, it, vi} from 'vitest';
import {SERVER_USERNAME_DRAFT_KEY} from '@config/serverSelection';
import {cancelCarriedPress, storeUsernameToSubmit, takeUsernameDraft} from '@helpers/serverUsername';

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

describe('a press taken back', () => {
  const HOST = 'web.teagram.io';

  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  it('keeps its name as a draft, and answers nothing', () => {
    storeUsernameToSubmit(HOST, 'Alice_123');

    expect(cancelCarriedPress(HOST)).toBe('');
    expect(takeUsernameDraft(HOST)).toBe('Alice_123');
  });

  it('answers the name that can\'t be kept as a draft', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    storeUsernameToSubmit(HOST, 'Alice_123');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });

    expect(cancelCarriedPress(HOST)).toBe('Alice_123');
  });
});
