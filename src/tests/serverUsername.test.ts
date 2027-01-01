import {afterEach, describe, expect, it, vi} from 'vitest';
import {SERVER_USERNAME_DRAFT_KEY} from '@config/serverSelection';
import {cancelCarriedPress, isUsernameUnread, storeUsernameDraft, storeUsernameToSubmit, takeUsernameDraft} from '@helpers/serverUsername';

describe('a kept username that cannot be read', () => {
  afterEach(() => {
    isUsernameUnread(true);
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('is told to the card that asks, until the app\'s card has', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(isUsernameUnread()).toBe(false);
    sessionStorage.setItem(SERVER_USERNAME_DRAFT_KEY, '{');

    takeUsernameDraft('web.teagram.io');

    expect(isUsernameUnread()).toBe(true);
    expect(isUsernameUnread(true)).toBe(true);
    expect(isUsernameUnread()).toBe(false);
  });

  it('is nothing when storage does not answer whether one was kept', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });

    takeUsernameDraft('web.teagram.io');

    expect(isUsernameUnread()).toBe(false);
  });

  it('is dropped, and logged without the name', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    sessionStorage.setItem(SERVER_USERNAME_DRAFT_KEY, 'Alice_123');

    expect(takeUsernameDraft('web.teagram.io')).toBe('');

    expect(sessionStorage.getItem(SERVER_USERNAME_DRAFT_KEY)).toBeNull();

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

  it('holds a name storage refuses for this page, for that server only and once', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const setItem = Storage.prototype.setItem;
    const refusing = () => vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function(this: Storage, key: string, value: string) {
      if(key === SERVER_USERNAME_DRAFT_KEY) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });
    // an older draft that storage still has gives way to the newer name
    storeUsernameDraft(HOST, 'Older');
    storeUsernameToSubmit(HOST, 'Alice_123');
    refusing();

    cancelCarriedPress(HOST);
    cancelCarriedPress(HOST);

    expect(takeUsernameDraft(HOST)).toBe('Alice_123');
    expect(takeUsernameDraft(HOST)).toBe('');
    storeUsernameToSubmit(HOST, 'Alice_123');
    cancelCarriedPress(HOST);
    expect(takeUsernameDraft('example.org')).toBe('');
    expect(takeUsernameDraft(HOST)).toBe('');
  });

  it('forgets the held name once a newer draft is kept', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    storeUsernameToSubmit(HOST, 'Alice_123');
    const refused = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    cancelCarriedPress(HOST);
    refused.mockRestore();

    storeUsernameDraft(HOST, '');

    expect(takeUsernameDraft(HOST)).toBe('');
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
