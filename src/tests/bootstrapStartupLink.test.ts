import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {SERVER_CHANGE_KEY, SERVER_CHOICE_KEY, SERVER_READY_KEY} from '@config/serverSelection';
import {chatLink} from './helpers/fragmentLink';

const mocks = vi.hoisted(() => ({
  // run once, as the startup link is validated or decoded
  duringValidation: undefined as () => void,
  duringDecode: undefined as () => void,
  route: vi.fn(async() => {}),
  saved: vi.fn(async() => {}),
  resolveServerProfile: vi.fn(),
  change: vi.fn(async() => {}),
  own: vi.fn(async() => {}),
  getSavedServerTarget: vi.fn()
}));

vi.mock('@config/deploymentConfig', () => ({fetchTeagramDeploymentConfig: async(): Promise<undefined> => undefined}));
vi.mock('@config/serverSelection', async(importOriginal) => ({
  ...await importOriginal<typeof import('@config/serverSelection')>(),
  isServerSelectionOrigin: (host: string) => host !== 'chat.example',
  getSavedServerTarget: mocks.getSavedServerTarget,
  resolveServerProfile: mocks.resolveServerProfile
}));
vi.mock('@helpers/themeController', () => ({default: {setThemeListener: vi.fn()}}));
vi.mock('../index', () => ({}));
vi.mock('@helpers/validateFragmentLink', async(importOriginal) => {
  const actual = await importOriginal<typeof import('@helpers/validateFragmentLink')>();
  const run = (key: 'duringValidation' | 'duringDecode') => {
    const hook = mocks[key];
    mocks[key] = undefined;
    hook?.();
  };
  return {
    ...actual,
    validateStartupFragment: async(...args: Parameters<typeof actual.validateStartupFragment>) => {
      const valid = await actual.validateStartupFragment(...args);
      run('duringValidation');
      return valid;
    },
    isReadableFragment: async(fragment: string) => {
      const readable = await actual.isReadableFragment(fragment);
      run('duringDecode');
      return readable;
    }
  };
});
vi.mock('@lib/crossServerFragmentBoot', () => ({routeHostedStartupFragment: mocks.route}));
const cardMock = () => ({createServerCard: () => ({saved: mocks.saved, change: mocks.change, own: mocks.own})});
vi.mock('../bootstrapServerCard', () => cardMock());

const OLDER = chatLink();
const THIRD = chatLink('third.example');
const INVITE = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
const REFUSED = 'teagram.server-link-refused.v1';

const open = (hash: string) => history.replaceState(null, '', `/${hash}`);

async function start(before?: (capture: typeof import('@helpers/capturePrivateUsernameInvite')) => void) {
  vi.resetModules();
  const capture = await import('@helpers/capturePrivateUsernameInvite');
  before?.(capture);
  const {startBootstrap} = await import('@/bootstrap');
  await startBootstrap();
  return capture;
}

describe('a startup link replaced while it is read, with another server saved', () => {
  // what the address held when the server's card was asked for, which contacts the server
  let atCard: string;

  beforeEach(() => {
    localStorage.setItem(SERVER_CHOICE_KEY, 'chat.example');
    mocks.saved.mockImplementation(async() => { atCard = location.hash; });
  });

  afterEach(() => {
    mocks.duringValidation = mocks.duringDecode = undefined;
    mocks.route.mockReset();
    mocks.saved.mockReset();
    mocks.change.mockReset();
    localStorage.clear();
    sessionStorage.clear();
    open('');
  });

  it('leaves a newer link for a third server, which startup takes instead', async() => {
    open(OLDER);
    mocks.duringValidation = () => open(THIRD);

    await start();

    expect(atCard).toBe(THIRD);
    expect(mocks.route).toHaveBeenCalledWith(THIRD, expect.anything(), expect.anything());
    expect(sessionStorage.getItem(REFUSED)).toBeNull();
    expect(mocks.saved).toHaveBeenCalledOnce();
  }, 60_000);

  it('refuses a newer link for Teagram\'s server before that server is contacted', async() => {
    open(THIRD);
    mocks.duringValidation = () => open(OLDER);

    await start();

    expect(atCard).toBe('');
    expect(JSON.parse(sessionStorage.getItem(REFUSED))).toEqual({key: 'Teagram.Server.LinkRefused', host: 'chat.example'});
    expect(mocks.saved).toHaveBeenCalledOnce();
  }, 60_000);

  it.each(['#~YA__', '#~ZA__'])('logs %s, which cannot be read, and says so', async(hash) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    open(hash);

    await start();

    expect(atCard).toBe('');
    expect(JSON.parse(sessionStorage.getItem(REFUSED))).toEqual({key: 'Teagram.Server.LinkUnopened', host: 'chat.example'});
    expect(logged).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.stringContaining('BOOT'), 'the startup link cannot be read', expect.any(Error));
    logged.mockRestore();
  }, 60_000);

  it.each([
    ['server change', SERVER_CHANGE_KEY, 'Could not forget the server change'],
    ['checked server', SERVER_READY_KEY, 'Could not forget the checked server']
  ])('says so when storage keeps the %s flag', async(_name, key, message) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    sessionStorage.setItem(SERVER_READY_KEY, 'chat.example');
    const removeItem = Storage.prototype.removeItem;
    const refusing = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function(this: Storage, item: string) {
      if(item === key) throw new DOMException('denied', 'SecurityError');
      removeItem.call(this, item);
    });

    await start();

    expect(logged).toHaveBeenCalledWith(message, expect.any(DOMException));
    refusing.mockRestore();
    logged.mockRestore();
  }, 60_000);

  it('drops the older invite for a newer link, and keeps a server change under way', async() => {
    sessionStorage.setItem(SERVER_CHANGE_KEY, 'chat.example');
    mocks.duringDecode = () => open(THIRD);

    const capture = await start((capture) => capture.capturePrivateUsernameInviteFragment(INVITE));

    expect(location.hash).toBe(THIRD);
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(sessionStorage.getItem(REFUSED)).toBeNull();
    expect(mocks.change).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem(SERVER_CHANGE_KEY)).toBeNull();
  }, 60_000);
});

describe('a link opened while the server card loads, with another server saved', () => {
  afterEach(() => {
    vi.doMock('../bootstrapServerCard', () => cardMock());
    mocks.resolveServerProfile.mockReset();
    document.body.replaceChildren();
    localStorage.clear();
    sessionStorage.clear();
    open('');
  });

  it('leaves the address and is refused before that server is contacted', async() => {
    localStorage.setItem(SERVER_CHOICE_KEY, 'chat.example');
    // nothing listens for it yet
    vi.doMock('../bootstrapServerCard', async() => {
      open(OLDER);
      return vi.importActual('../bootstrapServerCard');
    });
    let atDiscovery: string;
    mocks.resolveServerProfile.mockImplementation(() => {
      atDiscovery = location.hash;
      return new Promise(() => {});
    });

    void start();

    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled(), {timeout: 30_000});
    expect(atDiscovery).toBe('');
    expect(JSON.parse(sessionStorage.getItem(REFUSED))).toEqual({key: 'Teagram.Server.LinkRefused', host: 'chat.example'});
    // the card shows after a moment
    await vi.waitFor(() => expect(document.body.textContent).toContain('This link is for Teagram\'s server'), {timeout: 5_000});
  }, 60_000);
});

describe('a startup link whose decoder does not load', () => {
  beforeEach(() => {
    vi.doMock('@lib/fragmentLink', () => { throw new TypeError('Failed to fetch dynamically imported module'); });
  });

  afterEach(() => {
    vi.doUnmock('@lib/fragmentLink');
    vi.restoreAllMocks();
    mocks.saved.mockClear();
    mocks.own.mockClear();
    document.body.replaceChildren();
    localStorage.clear();
    sessionStorage.clear();
    open('');
  });

  it.each([
    ['another server is saved', 'chat.example', chatLink(), 'chat.example', 'saved'],
    ['another server is saved, and it names a host', 'chat.example', chatLink('web.teagram.io'), 'chat.example', 'saved'],
    ['no server is saved', '', chatLink(), 'web.teagram.io', 'own'],
    ['Teagram\'s server is saved, and it names a host', 'web.teagram.io', chatLink('web.teagram.io'), 'web.teagram.io', 'own']
  ] as const)('leaves the address, is told, and startup goes on when %s', async(_name, choice, hash, host, card) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    if(choice) localStorage.setItem(SERVER_CHOICE_KEY, choice);
    open(hash);

    await start();

    expect(document.body.textContent).not.toContain('Could not start');
    expect(location.hash).toBe('');
    expect(JSON.parse(sessionStorage.getItem(REFUSED))).toEqual({key: 'Teagram.Server.LinkUnopened', host});
    expect(mocks[card]).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalled();
  }, 60_000);
});

describe('a start right after the server card reloaded the page', () => {
  const stored = (host: string) => ({
    host,
    id: 'custom-' + 'a'.repeat(64),
    target: {mode: 'private', endpoint: `wss://${host}/apiws`},
    pin: {host, endpoint: `wss://${host}/apiws`, dc_id: 2, key_fingerprint: 'a'.repeat(64)},
    spkiFingerprint: 'a'.repeat(64),
    guestSignUpEnabled: false
  });

  function reloadedFor(host: string) {
    localStorage.setItem(SERVER_CHOICE_KEY, host);
    sessionStorage.setItem(SERVER_READY_KEY, host);
    mocks.getSavedServerTarget.mockReturnValue(stored(host));
  }

  afterEach(() => {
    mocks.own.mockClear();
    delete (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__;
    mocks.getSavedServerTarget.mockReset();
    localStorage.clear();
    sessionStorage.clear();
  });

  it.each(['web.teagram.io', 'server.teagram.io'])('asks %s for its key instead of starting from what is stored', async(host) => {
    reloadedFor(host);

    await start();

    // set only as the app is started
    expect((window as any).__TEAGRAM_ACTIVE_SERVER_HOST__).toBeUndefined();
    expect(mocks.own).toHaveBeenCalledWith(host, expect.objectContaining({resume: true}));
    expect(sessionStorage.getItem(SERVER_READY_KEY)).toBeNull();
  }, 60_000);

  it('starts another server from what is stored', async() => {
    reloadedFor('other.example');

    await start();

    expect((window as any).__TEAGRAM_ACTIVE_SERVER_HOST__).toBe('other.example');
    expect(mocks.own).not.toHaveBeenCalled();
  }, 60_000);
});
