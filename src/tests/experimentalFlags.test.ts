// * the flags Settings → Experimental keeps on for the site: what is stored, what Modes makes of it as the page
// * starts, and what reaches the workers (which have no localStorage of their own)

const STORAGE_KEY = 'experimental_flags';

async function loadFresh() {
  vi.resetModules();
  const flags = await import('@config/modes');
  return {
    flags,
    writes: await import('@config/keptFlagsWrite'),
    modes: flags.default,
    workerProxy: await import('@helpers/setWorkerProxy')
  };
}

describe('experimental flags', () => {
  afterEach(() => {
    localStorage.removeItem(STORAGE_KEY);
    delete (globalThis as {__TEAGRAM_ACTIVE_SERVER_ID__?: string}).__TEAGRAM_ACTIVE_SERVER_ID__;
    delete (globalThis as {__TEAGRAM_WORKER_SEARCH__?: string}).__TEAGRAM_WORKER_SEARCH__;
    vi.restoreAllMocks();
  });

  test('keeps only the flags it knows, in its own order, and forgets the key when none is left', async() => {
    const {flags, writes} = await loadFresh();
    expect(flags.getKeptFlags().size).toBe(0);

    writes.setKeptFlags(new Set(['noPfs', 'debug']));
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY))).toEqual(['debug', 'noPfs']);

    localStorage.setItem(STORAGE_KEY, JSON.stringify(['a11y', 'whatever', 1]));
    expect([...flags.getKeptFlags()]).toEqual(['a11y']);

    writes.setKeptFlag('a11y', false);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  test('a stored value that is not a list counts as nothing', async() => {
    localStorage.setItem(STORAGE_KEY, '{"debug": true}');
    const {flags, modes} = await loadFresh();
    expect(flags.getKeptFlags().size).toBe(0);
    expect(modes.debug).toBe(false);
  });

  test('reports a failed kept-flags read', async() => {
    const error = new DOMException('Storage is temporarily unavailable.', 'SecurityError');
    const originalGetItem = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function(this: Storage, key: string) {
      if(key === STORAGE_KEY) throw error;
      return originalGetItem.call(this, key);
    });
    const reportError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const {flags} = await loadFresh();

    expect(flags.getKeptFlags().size).toBe(0);
    expect(reportError).toHaveBeenCalledWith('could not read the experimental flags', error);
  });

  test('Modes starts with the kept flags once its server is set, as it does with the URL\'s', async() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(['debug', 'logs', 'noPfs', 'a11y', 'noMultipleTransports']));
    const {flags, modes} = await loadFresh();
    expect(modes.debug).toBe(false);
    (globalThis as {__TEAGRAM_ACTIVE_SERVER_ID__?: string}).__TEAGRAM_ACTIVE_SERVER_ID__ = 'default';
    flags.applyServerKeptFlags();
    expect(modes.debug).toBe(true);
    expect(modes.logs).toBe(true);
    expect(modes.pfs).toBe(false);
    expect(modes.a11y).toBe(true);
    expect(modes.multipleTransports).toBe(false);
    // * the test servers are the URL's alone
    expect(modes.test).toBe(false);
  });

  test('a change made after the start waits for the next one', async() => {
    const {flags, modes, writes} = await loadFresh();
    writes.setKeptFlag('debug', true);
    expect(modes.debug).toBe(false);
    expect(flags.LOADED_KEPT_FLAGS.has('debug')).toBe(false);
  });

  test('does not overwrite saved flags when a read fails once', async() => {
    const {writes} = await loadFresh();
    expect(writes.setKeptFlags(new Set(['noPfs']))).toBe(true);

    const originalGetItem = Storage.prototype.getItem;
    let failRead = true;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function(this: Storage, key: string) {
      if(key === STORAGE_KEY && failRead) {
        failRead = false;
        throw new DOMException('Storage is temporarily unavailable.', 'SecurityError');
      }
      return originalGetItem.call(this, key);
    });
    const reportError = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(writes.setKeptFlag('rtl', true)).toBe(false);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY))).toEqual(['noPfs']);
    expect(reportError).toHaveBeenCalledWith('could not read the experimental flags', expect.any(DOMException));
  });

  test('a flag switched off leaves the URL, and the rest of it stays', async() => {
    const {flags} = await loadFresh();
    const initial = location.href;
    history.replaceState(null, '', '/k/?noPfs=1&debug=1&account=2#@durov');
    try {
      expect(flags.getURLWithoutFlags(['rtl'])).toBeUndefined();
      const url = flags.getURLWithoutFlags(['noPfs', 'rtl']);
      expect(url.searchParams.has('noPfs')).toBe(false);
      expect(url.searchParams.get('debug')).toBe('1');
      expect(url.searchParams.get('account')).toBe('2');
      expect(url.hash).toBe('#@durov');
    } finally {
      history.replaceState(null, '', initial);
    }
  });

  test('matches an exact URL flag on the page and in the worker URL', async() => {
    const initial = location.href;
    history.replaceState(null, '', '/k/?dialogs=1');
    try {
      const {flags, modes, workerProxy} = await loadFresh();
      expect(flags.isFlagInURL('logs')).toBe(false);
      expect(modes.logs).toBe(false);

      const workerURL = workerProxy.makeWorkerURL('https://web.telegram.org/k/worker.js');
      expect(workerURL.searchParams.get('dialogs')).toBe('1');
      (globalThis as {__TEAGRAM_WORKER_SEARCH__?: string}).__TEAGRAM_WORKER_SEARCH__ = workerURL.search;

      const worker = await loadFresh();
      expect(worker.flags.isFlagInURL('logs')).toBe(false);
      expect(worker.modes.logs).toBe(false);
    } finally {
      history.replaceState(null, '', initial);
    }
  });

  test('a worker gets the kept flags in its URL, but not the ones only the page reads', async() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(['debug', 'logs', 'rtl', 'noObjectUrlRevoke']));
    const {flags, workerProxy} = await loadFresh();
    (globalThis as {__TEAGRAM_ACTIVE_SERVER_ID__?: string}).__TEAGRAM_ACTIVE_SERVER_ID__ = 'default';
    flags.applyServerKeptFlags();
    const url = workerProxy.makeWorkerURL('https://web.telegram.org/k/worker.js');
    expect(url.searchParams.get('debug')).toBe('1');
    expect(url.searchParams.get('noObjectUrlRevoke')).toBe('1');
    expect(url.searchParams.has('logs')).toBe(false);
    expect(url.searchParams.has('rtl')).toBe(false);
  });

  test('nor the page\'s own URL flags that only the page reads, while its own ?logs=1 goes on', async() => {
    const initial = location.href;
    history.replaceState(null, '', '/k/?rtl=1&memoryWatch=1&logs=1&noPfs=1');
    try {
      const {workerProxy} = await loadFresh();
      const url = workerProxy.makeWorkerURL('https://web.telegram.org/k/worker.js');
      expect(url.searchParams.get('noPfs')).toBe('1');
      // * a worker of its own, collecting from its start: a tab without the flag never turns it off
      expect(url.searchParams.get('logs')).toBe('1');
      expect(['rtl', 'memoryWatch'].filter((flag) => url.searchParams.has(flag))).toEqual([]);
    } finally {
      history.replaceState(null, '', initial);
    }
  });
});

describe('experimental flags per server', () => {
  const runtime = globalThis as any;
  const customServer = (character: string) => `custom-${character.repeat(64)}`;

  afterEach(() => {
    delete runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
    localStorage.clear();
    vi.restoreAllMocks();
  });

  test('two servers on the origin keep their own flags, and the default server keeps the plain key', async() => {
    runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = customServer('a');
    const {flags, modes, writes} = await loadFresh();
    expect(writes.setKeptFlags(new Set(['debug']))).toBe(true);
    expect(localStorage.getItem(`teagram-${customServer('a')}:${STORAGE_KEY}`)).toBe('["debug"]');
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(modes.debug).toBe(false);

    runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = customServer('b');
    const other = await loadFresh();
    expect(other.flags.getKeptFlags().size).toBe(0);
    expect(other.modes.debug).toBe(false);
    other.writes.setKeptFlag('logs', false);
    expect(localStorage.getItem(`teagram-${customServer('a')}:${STORAGE_KEY}`)).toBe('["debug"]');

    delete runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
    const defaults = await loadFresh();
    expect(defaults.flags.getKeptFlags().size).toBe(0);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  test('a flag saved for one server does not turn logging on for another', async() => {
    runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = customServer('a');
    const first = await loadFresh();
    first.writes.setKeptFlag('logs', true);

    runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = customServer('b');
    const second = await loadFresh();
    expect(second.flags.getKeptFlags().has('logs')).toBe(false);
    expect(second.modes.logs).toBe(false);
  });

  test('a save the browser refuses reports so, and the stored flags stay as they were', async() => {
    const {writes} = await loadFresh();
    expect(writes.setKeptFlags(new Set(['noPfs']))).toBe(true);

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    });
    expect(writes.setKeptFlag('logs', true)).toBe(false);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY))).toEqual(['noPfs']);
    vi.restoreAllMocks();

    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    expect(writes.setKeptFlags(new Set())).toBe(false);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY))).toEqual(['noPfs']);
  });
});
