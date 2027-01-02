import {SERVER_REGISTER_AFTER_SELECTION_KEY} from '@config/serverSelection';
import {storeUsernameToSubmit, takeUsernameDraft, takeUsernameToSubmit} from '@helpers/serverUsername';
import {dismissRefusedServerLink, dropWaitingLink, getRefusedServerLink, refuseOpenedLinks, refuseServerLink, subscribeToRefusedServerLink} from '@helpers/refusedServerLink';
import {capturePrivateUsernameInviteFragment, getCapturedPrivateUsernameInvite} from '@helpers/capturePrivateUsernameInvite';
import {chatLink, inviteLink} from './helpers/fragmentLink';

describe('a refused link', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  test('is still told in this document when storage refuses the write', () => {
    const denied = () => { throw new DOMException('denied', 'QuotaExceededError'); };
    vi.stubGlobal('sessionStorage', {getItem: (): null => null, setItem: denied, removeItem: denied});
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    refuseServerLink('Teagram.Server.LinkRefused', 'chat.example');

    expect(logged).toHaveBeenCalledWith('Could not keep the refused link', expect.any(DOMException));
    expect(getRefusedServerLink('chat.example')).toBe('Teagram.Server.LinkRefused');
    logged.mockClear();
    expect(getRefusedServerLink('chat.example', true)).toBe('Teagram.Server.LinkRefused');
    expect(logged).toHaveBeenCalledWith('Could not forget the refused link', expect.any(DOMException));
    expect(getRefusedServerLink('chat.example')).toBeUndefined();
  });

  test('is not told on another server, and is dropped there', () => {
    refuseServerLink('Teagram.Server.LinkRefused', 'example.org');

    expect(getRefusedServerLink('web.teagram.io', true)).toBeUndefined();
    expect(getRefusedServerLink('example.org')).toBeUndefined();
    expect(sessionStorage.getItem('teagram.server-link-refused.v1')).toBeNull();
  });

  test('is nothing when none was refused, also before a server is active', () => {
    expect(getRefusedServerLink(undefined, true)).toBeUndefined();
  });

  test('is still told when what was kept cannot be read', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    sessionStorage.setItem('teagram.server-link-refused.v1', '{');

    expect(getRefusedServerLink('chat.example')).toBe('Teagram.Server.LinkRefused');
    expect(getRefusedServerLink('web.teagram.io', true)).toBe('Teagram.Server.LinkUnopened');

    expect(getRefusedServerLink('chat.example')).toBeUndefined();
    expect(logged).toHaveBeenCalledWith('Could not read the refused link', 'SyntaxError');
  });

  test('is not made up when storage does not answer', () => {
    vi.stubGlobal('sessionStorage', {getItem: () => { throw new DOMException('denied', 'SecurityError'); }, removeItem: () => {}});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(getRefusedServerLink('chat.example')).toBeUndefined();
  });

  test('is told once after the reload', () => {
    sessionStorage.setItem('teagram.server-link-refused.v1', JSON.stringify({key: 'Teagram.Server.LinkUnopened', host: 'chat.example'}));

    expect(getRefusedServerLink('chat.example', true)).toBe('Teagram.Server.LinkUnopened');
    expect(getRefusedServerLink('chat.example')).toBeUndefined();
  });
});

const HOSTLESS = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';

describe('a link dropped before another server is contacted', () => {
  afterEach(() => {
    getCapturedPrivateUsernameInvite(true);
    sessionStorage.clear();
  });

  it.each([
    ['without a host', HOSTLESS],
    ['that names web.teagram.io', inviteLink('web.teagram.io')]
  ])('takes an invite %s out of memory', async(_name, fragment) => {
    capturePrivateUsernameInviteFragment(fragment);

    await dropWaitingLink('chat.example');

    expect(getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(getRefusedServerLink('chat.example', true)).toBe('Teagram.Server.LinkRefused');
  });

  it('leaves a link that arrives while the waiting invite is read', async() => {
    history.replaceState(null, '', `/${chatLink()}`);
    capturePrivateUsernameInviteFragment(inviteLink('web.teagram.io'));

    const dropped = dropWaitingLink('chat.example');
    history.replaceState(null, '', `/${chatLink('third.example')}`);
    await dropped;

    expect(location.hash).toBe(chatLink('third.example'));
    expect(getRefusedServerLink('chat.example', true)).toBe('Teagram.Server.LinkRefused');
    history.replaceState(null, '', '/');
  });

  it('keeps an invite for a third server', async() => {
    const fragment = inviteLink('other.example');
    capturePrivateUsernameInviteFragment(fragment);

    await dropWaitingLink('chat.example');

    expect(getCapturedPrivateUsernameInvite()).toBe(fragment);
    expect(getRefusedServerLink('chat.example')).toBeUndefined();
  });

  it('takes a capture that startup rejected, whatever it names', async() => {
    const fragment = inviteLink('other.example');
    capturePrivateUsernameInviteFragment(fragment);

    await dropWaitingLink('server.teagram.io', false, fragment);

    expect(getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(getRefusedServerLink('server.teagram.io', true)).toBe('Teagram.Server.LinkUnopened');
  });
});

describe('a chat link opened once the app runs on another server', () => {
  let stop: () => void;
  let unsubscribe: () => void;
  const told = vi.fn();

  // the decoder loads on demand, which on a busy machine takes longer than a test waits
  beforeAll(async() => {
    await import('@helpers/validateFragmentLink');
    await import('@lib/fragmentLink');
  }, 60_000);

  // as a browser does it, which fires `popstate` while the address is set; jsdom does so later
  function go(hash: string) {
    history.replaceState(null, '', `/${hash}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }

  function open(server: string, hash: string) {
    stop = refuseOpenedLinks(server);
    unsubscribe = subscribeToRefusedServerLink(told);
    go(hash);
  }

  afterEach(() => {
    stop();
    unsubscribe();
    told.mockReset();
    history.replaceState(null, '', '/');
    getCapturedPrivateUsernameInvite(true);
    sessionStorage.clear();
  });

  it.each([
    ['without a host', chatLink(), 'chat.example', 'Teagram.Server.LinkRefused'],
    ['that names web.teagram.io', chatLink('web.teagram.io'), 'chat.example', 'Teagram.Server.LinkRefused'],
    ['that names web.teagram.io, on server.teagram.io', chatLink('web.teagram.io'), 'server.teagram.io', 'Teagram.Server.LinkUnopened'],
    ['that cannot be read', '#~RA', 'chat.example', 'Teagram.Server.LinkUnopened']
  ])('tells that one %s was not opened', async(_name, hash, server, key) => {
    open(server, hash);

    await vi.waitFor(() => expect(told).toHaveBeenCalledOnce());
    expect(getRefusedServerLink(server, true)).toBe(key);
  });

  it.each(['#~YA__', '#~ZA__'])('logs %s, which names a host and cannot be read, and says so', async(hash) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    open('chat.example', hash);

    await vi.waitFor(() => expect(told).toHaveBeenCalledOnce());
    expect(getRefusedServerLink('chat.example', true)).toBe('Teagram.Server.LinkUnopened');
    expect(logged).toHaveBeenCalledWith('Could not read the link', expect.any(Error));
    expect(location.hash).toBe('');
    logged.mockRestore();
  });

  it('is dropped on a second try when the first fails, which is logged', async() => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    open('chat.example', chatLink());
    const refusing = vi.spyOn(history, 'replaceState').mockImplementationOnce(() => {
      throw new DOMException('denied', 'SecurityError');
    });

    await vi.waitFor(() => expect(told).toHaveBeenCalledOnce());
    expect(logged).toHaveBeenCalledWith('Could not drop the waiting link', expect.any(DOMException));
    expect(location.hash).toBe('');
    expect(getRefusedServerLink('chat.example', true)).toBe('Teagram.Server.LinkUnopened');
    refusing.mockRestore();
    logged.mockRestore();
  });

  it('leaves the address and says so when the second try fails too', async() => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    open('chat.example', chatLink());
    const denied = () => { throw new DOMException('denied', 'SecurityError'); };
    const refusing = vi.spyOn(history, 'replaceState').mockImplementationOnce(denied).mockImplementationOnce(denied);

    await vi.waitFor(() => expect(told).toHaveBeenCalledOnce());
    expect(logged).toHaveBeenCalledWith('Could not drop the waiting link on the second try', expect.any(DOMException));
    expect(logged).not.toHaveBeenCalledWith('Could not read the opened link', expect.anything());
    expect(location.hash).toBe('');
    expect(getRefusedServerLink('chat.example', true)).toBe('Teagram.Server.LinkUnopened');
    refusing.mockRestore();
    logged.mockRestore();
  });

  it.each([
    ['a chat link', () => go(chatLink())],
    ['a link for a third server', () => go(chatLink('third.example'))],
    ['an invite', () => { capturePrivateUsernameInviteFragment(inviteLink()); }]
  ])('takes back a "Next" and "Create account" still carried for that server, for %s', async(_name, arrive) => {
    storeUsernameToSubmit('chat.example', 'Alice_123');
    sessionStorage.setItem(SERVER_REGISTER_AFTER_SELECTION_KEY, '1');
    stop = refuseOpenedLinks('chat.example');
    unsubscribe = subscribeToRefusedServerLink(told);

    arrive();

    expect(takeUsernameToSubmit('chat.example')).toBe('');
    expect(takeUsernameDraft('chat.example')).toBe('Alice_123');
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBeNull();
    // the link itself is read and dropped after this
    await new Promise((resolve) => setTimeout(resolve, 50));
    getRefusedServerLink('chat.example', true);
  });

  describe('while it is still being read', () => {
    const cleared = vi.fn();
    beforeEach(() => { (window as any).__TEAGRAM_CLEAR_APP_HASH__ = cleared; });
    afterEach(() => {
      cleared.mockReset();
      delete (window as any).__TEAGRAM_CLEAR_APP_HASH__;
    });

    const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

    it('is left to a newer link, which stays in the address', async() => {
      open('chat.example', chatLink());
      go(chatLink('third.example'));
      await settle();

      expect(location.hash).toBe(chatLink('third.example'));
      expect(cleared).not.toHaveBeenCalled();
      expect(told).not.toHaveBeenCalled();
      expect(getRefusedServerLink('chat.example')).toBeUndefined();
    });

    it('is left to a newer invite, which the capture takes', async() => {
      open('chat.example', chatLink());
      history.replaceState(null, '', '/');
      capturePrivateUsernameInviteFragment(inviteLink('other.example'));
      await settle();

      expect(getCapturedPrivateUsernameInvite()).toBe(inviteLink('other.example'));
      expect(told).not.toHaveBeenCalled();
    });

    it('is told once when the newer link is Teagram\'s too', async() => {
      open('chat.example', chatLink());
      go(chatLink('web.teagram.io'));
      await settle();

      expect(location.hash).toBe('');
      expect(told).toHaveBeenCalledOnce();
    });

    // the app drops a link it can't open, which is not a newer link
    it('is still told when the app clears the address first', async() => {
      open('chat.example', chatLink());
      history.replaceState(null, '', '/');

      await vi.waitFor(() => expect(told).toHaveBeenCalledOnce());
      expect(getRefusedServerLink('chat.example', true)).toBe('Teagram.Server.LinkRefused');
    });
  });

  it.each([
    ['for a third server', chatLink('third.example')],
    // its own capture refuses it, so it is told once
    ['that is an invite', HOSTLESS]
  ])('says nothing about one %s', async(_name, hash) => {
    open('chat.example', hash);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(told).not.toHaveBeenCalled();
    expect(getRefusedServerLink('chat.example')).toBeUndefined();
  });
});

describe('a chat link opened when the link decoder does not load', () => {
  afterEach(() => {
    vi.doUnmock('@lib/fragmentLink');
    vi.restoreAllMocks();
    history.replaceState(null, '', '/');
    sessionStorage.clear();
  });

  it.each([
    ['that names a host', chatLink('web.teagram.io')],
    ['without a host', chatLink()]
  ])('takes one %s out of the address and says so', async(_name, hash) => {
    vi.resetModules();
    vi.doMock('@lib/fragmentLink', () => { throw new TypeError('Failed to fetch dynamically imported module'); });
    const fresh = await import('@helpers/refusedServerLink');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const told = vi.fn();
    const stop = fresh.refuseOpenedLinks('chat.example');
    fresh.subscribeToRefusedServerLink(told);

    history.replaceState(null, '', `/${hash}`);
    window.dispatchEvent(new PopStateEvent('popstate'));

    await vi.waitFor(() => expect(told).toHaveBeenCalledOnce());
    expect(location.hash).toBe('');
    expect(fresh.getRefusedServerLink('chat.example', true)).toBe('Teagram.Server.LinkUnopened');
    // the first failure and the retry's, from whichever reads the link
    expect(logged.mock.calls.flat()).toContain(hash === chatLink() ?
      'loading the link decoder failed, retrying' : 'Could not load the link decoder, retrying');
    stop();
  }, 60_000);
});

describe('a chat link opened when its check does not load', () => {
  afterEach(() => {
    vi.doUnmock('@lib/fragmentLink');
    vi.doUnmock('@helpers/validateFragmentLink');
    vi.restoreAllMocks();
    history.replaceState(null, '', '/');
    sessionStorage.clear();
  });

  const fail = () => { throw new TypeError('Failed to fetch dynamically imported module'); };

  async function open(hash: string, held?: string) {
    const fresh = await import('@helpers/refusedServerLink');
    const capture = await import('@helpers/capturePrivateUsernameInvite');
    if(held) capture.capturePrivateUsernameInviteFragment(held);
    const told = vi.fn();
    const stop = fresh.refuseOpenedLinks('chat.example');
    fresh.subscribeToRefusedServerLink(told);
    history.replaceState(null, '', `/${hash}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await vi.waitFor(() => expect(told).toHaveBeenCalled());
    stop();
    return {fresh, capture};
  }

  it('takes it out of the address and says it could not be opened', async() => {
    vi.resetModules();
    vi.doMock('@helpers/validateFragmentLink', fail);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const {fresh} = await open(chatLink());

    expect(location.hash).toBe('');
    expect(fresh.getRefusedServerLink('chat.example', true)).toBe('Teagram.Server.LinkUnopened');
    expect(logged).toHaveBeenCalledWith('Could not check the link', expect.anything());
  }, 60_000);

  it('leaves a newer invite that arrives while the held one is read', async() => {
    vi.resetModules();
    vi.doMock('@helpers/validateFragmentLink', fail);
    let release: () => void;
    const held = new Promise<void>((resolve) => release = resolve);
    const loading = vi.fn();
    vi.doMock('@lib/fragmentLink', async() => {
      loading();
      await held;
      return fail();
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fresh = await import('@helpers/refusedServerLink');
    const capture = await import('@helpers/capturePrivateUsernameInvite');
    capture.capturePrivateUsernameInviteFragment(inviteLink('web.teagram.io'));
    const stop = fresh.refuseOpenedLinks('chat.example');
    history.replaceState(null, '', `/${chatLink()}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await vi.waitFor(() => expect(loading).toHaveBeenCalled());

    const newer = inviteLink('other.example');
    capture.capturePrivateUsernameInviteFragment(newer);
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(capture.getCapturedPrivateUsernameInvite()).toBe(newer);
    stop();
  }, 60_000);

  it('takes it out also while an invite it cannot place is held', async() => {
    vi.resetModules();
    vi.doMock('@lib/fragmentLink', fail);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const {capture} = await open(chatLink(), inviteLink('web.teagram.io'));

    expect(location.hash).toBe('');
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
  }, 60_000);
});

describe('forgetting a refused link', () => {
  const KEY = 'teagram.server-link-refused.v1';
  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.removeItem(KEY);
  });

  it('removes a stored value that cannot be read', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sessionStorage.setItem(KEY, '{');

    dismissRefusedServerLink();

    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('logs a failed removal as such', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failure = new Error('denied');
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw failure;
    });

    dismissRefusedServerLink();

    expect(error.mock.calls).toEqual([['Could not forget the refused link', failure]]);
  });
});
