// * the flags Settings → Experimental keeps per server take effect once the page's server id is set (setActiveContext
// * calls applyServerKeptFlags), never before: the picker runs on URL flags only, and a cold start on a custom server
// * runs on that server's own flags, in both directions, with its log buffer and its workers following

const CUSTOM_ID = `custom-${'a'.repeat(64)}`;
const DEFAULT_KEY = 'experimental_flags';
const CUSTOM_KEY = `teagram-${CUSTOM_ID}:experimental_flags`;

type RuntimeGlobal = typeof globalThis & {__TEAGRAM_ACTIVE_SERVER_ID__?: string};

// * a fresh page: what the picker sees before any server is set, then the page once its server is set
async function coldStart(serverId?: string) {
  vi.resetModules();
  const flags = await import('@config/modes');
  const debug = await import('@config/debug');
  const logsBuffer = await import('@lib/debug/logsBuffer');
  const {makeWorkerURL} = await import('@helpers/setWorkerProxy');
  const I18n = (await import('@lib/langPack')).default;
  const pickerPhase = {debug: flags.default.debug, logs: flags.default.logs, workerFlags: flags.getLoadedWorkerFlags()};

  if(serverId) {
    (globalThis as RuntimeGlobal).__TEAGRAM_ACTIVE_SERVER_ID__ = serverId;
    flags.applyServerKeptFlags();
  }

  return {
    flags,
    modes: flags.default,
    debug,
    logsBuffer,
    pickerPhase,
    I18n,
    workerFlagsOf: (url: string) => makeWorkerURL(url).searchParams
  };
}

describe('kept experimental flags per server', () => {
  beforeEach(() => {
    // * DEBUG follows Modes.debug in these tests: IS_BETA is the dev server's, not this page's
    vi.stubEnv('DEV', false);
  });

  afterEach(() => {
    delete (globalThis as RuntimeGlobal).__TEAGRAM_ACTIVE_SERVER_ID__;
    localStorage.removeItem(DEFAULT_KEY);
    localStorage.removeItem(CUSTOM_KEY);
    document.documentElement.removeAttribute('dir');
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('the picker runs on URL flags only: nothing a server keeps is on before its id is set', async() => {
    localStorage.setItem(DEFAULT_KEY, JSON.stringify(['debug', 'logs']));

    const {pickerPhase, debug, logsBuffer} = await coldStart();

    expect(pickerPhase).toEqual({debug: false, logs: false, workerFlags: []});
    expect(debug.DEBUG).toBe(false);
    expect(logsBuffer.isLogBufferEnabled()).toBe(false);
  });

  it('a cold start on a custom server with its own flags off runs with them off, though the default server keeps them on', async() => {
    localStorage.setItem(DEFAULT_KEY, JSON.stringify(['debug', 'logs']));
    localStorage.setItem(CUSTOM_KEY, JSON.stringify([]));

    const {modes, debug, logsBuffer, flags, workerFlagsOf} = await coldStart(CUSTOM_ID);

    expect(modes.debug).toBe(false);
    expect(modes.logs).toBe(false);
    expect(debug.DEBUG).toBe(false);
    expect(logsBuffer.isLogBufferEnabled()).toBe(false);
    expect(flags.getLoadedWorkerFlags()).toEqual([]);
    expect(workerFlagsOf('https://example.test/src/lib/mainWorker/index.worker.ts').get('debug')).toBeNull();
  });

  it('a cold start on a custom server with its own flags on runs with them on, though the default server keeps them off', async() => {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(['debug', 'logs']));

    const {modes, debug, logsBuffer, flags, workerFlagsOf} = await coldStart(CUSTOM_ID);

    expect(modes.debug).toBe(true);
    expect(modes.logs).toBe(true);
    expect(debug.DEBUG).toBe(true);
    expect(logsBuffer.isLogBufferEnabled()).toBe(true);
    expect(flags.getLoadedWorkerFlags()).toEqual(['debug']);
    expect(workerFlagsOf('https://example.test/src/lib/mainWorker/index.worker.ts').get('debug')).toBe('1');
  });

  it('a cold start on the default server runs on the default server\'s flags', async() => {
    localStorage.setItem(DEFAULT_KEY, JSON.stringify(['debug', 'logs']));
    localStorage.setItem(CUSTOM_KEY, JSON.stringify([]));

    const {modes, logsBuffer} = await coldStart('default');

    expect(modes.debug).toBe(true);
    expect(modes.logs).toBe(true);
    expect(logsBuffer.isLogBufferEnabled()).toBe(true);
  });

  it('a kept right-to-left flag lays the page out right to left once its server is set, not before', async() => {
    localStorage.setItem(DEFAULT_KEY, JSON.stringify(['rtl']));

    const {I18n, flags} = await coldStart();
    I18n.applyDirection('en');
    expect(document.documentElement.dir).toBe('ltr');

    (globalThis as RuntimeGlobal).__TEAGRAM_ACTIVE_SERVER_ID__ = 'default';
    flags.applyServerKeptFlags();

    expect(I18n.getIsRTL()).toBe(true);
    expect(document.documentElement.dir).toBe('rtl');
  });

  it('a server set in place after the start keeps the flags the page started with', async() => {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(['debug']));
    localStorage.setItem(DEFAULT_KEY, JSON.stringify(['logs']));

    const {modes, flags} = await coldStart(CUSTOM_ID);
    (globalThis as RuntimeGlobal).__TEAGRAM_ACTIVE_SERVER_ID__ = 'default';
    flags.applyServerKeptFlags();

    expect(modes.debug).toBe(true);
    expect(modes.logs).toBe(false);
  });
});
