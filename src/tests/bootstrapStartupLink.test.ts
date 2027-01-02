import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {ACTIVE_SERVER_ID_KEY, SERVER_CHANGE_KEY, SERVER_CHOICE_KEY, SERVER_LOGIN_USERNAME_KEY, SERVER_READY_KEY, SERVER_REGISTER_AFTER_SELECTION_KEY, SERVER_USERNAME_DRAFT_KEY} from '@config/serverSelection';
import {PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_KEY} from '@config/serverHost';
import {storeUsernameToSubmit, takeUsernameDraft, takeUsernameToSubmit} from '@helpers/serverUsername';
import {chatLink, encodeFragmentLink, inviteLink} from './helpers/fragmentLink';

const mocks = vi.hoisted(() => ({
  // run once, as the startup link is validated or decoded
  duringValidation: undefined as () => void,
  duringDecode: undefined as () => void,
  route: vi.fn(async() => {}),
  // asked for by the server card, once startup is over
  routeAgain: vi.fn(async(_fragment: string) => true),
  saved: vi.fn(async() => {}),
  resolveServerProfile: vi.fn(),
  // set for the real server card: run while its chunk loads, when nothing listens for links yet
  whileCardLoads: undefined as (dependencies: object) => void,
  change: vi.fn(async() => {}),
  own: vi.fn(async() => {}),
  getSavedServerTarget: vi.fn(),
  writeServerPin: vi.fn(),
  blocked: vi.fn(async(_host: string, _key: string, _retry: () => void) => {}),
  release: vi.fn(),
  // a site locked to one server, and what runs while its configuration is fetched
  config: undefined as {server: string, autoGuest: boolean},
  whileConfigLoads: undefined as () => void,
  linksRead: vi.fn(async() => {}),
  cardDependencies: undefined as any,
  routerLinksRead: undefined as () => Promise<unknown>
}));

vi.mock('@config/deploymentConfig', () => ({
  fetchTeagramDeploymentConfig: async() => {
    mocks.whileConfigLoads?.();
    return mocks.config;
  }
}));
vi.mock('@config/serverSelection', async(importOriginal) => ({
  ...await importOriginal<typeof import('@config/serverSelection')>(),
  // the dev page stands in for web.teagram.io
  isServerSelectionOrigin: (host: string) => host === location.hostname || host === 'web.teagram.io',
  getSavedServerTarget: mocks.getSavedServerTarget,
  resolveServerProfile: mocks.resolveServerProfile,
  writeServerPin: mocks.writeServerPin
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
vi.mock('@lib/crossServerFragmentBoot', () => ({
  routeHostedStartupFragment: mocks.route,
  createBootCrossServerRouter: (_host: string, _ui: unknown, linksRead: () => Promise<unknown>) => {
    mocks.routerLinksRead = linksRead;
    return {route: mocks.routeAgain, handedOver: async() => true};
  }
}));
vi.mock('../bootstrapServerCard', () => ({
  createServerCard: (dependencies: any) => {
    mocks.cardDependencies = dependencies;
    const loading = mocks.whileCardLoads;
    if(!loading) return {
      saved: mocks.saved, change: mocks.change, own: mocks.own, blocked: mocks.blocked, release: mocks.release,
      linksRead: mocks.linksRead
    };
    loading(dependencies);
    return vi.importActual<typeof import('../bootstrapServerCard')>('../bootstrapServerCard')
    .then(({createServerCard}) => createServerCard(dependencies));
  }
}));

// a card made by an earlier test still listens on this window, and would take the next one's links
const hashListeners: EventListener[] = [];
const addEventListener = window.addEventListener.bind(window);
beforeEach(() => {
  vi.spyOn(window, 'addEventListener').mockImplementation((type: string, listener: any, options?: any) => {
    if(type === 'hashchange') hashListeners.push(listener);
    addEventListener(type, listener, options);
  });
});
afterEach(() => {
  hashListeners.splice(0).forEach((listener) => window.removeEventListener('hashchange', listener));
  vi.mocked(window.addEventListener).mockRestore?.();
});

const OLDER = chatLink();
const THIRD = chatLink('third.example');
const INVITE = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
const REFUSED = 'teagram.server-link-refused.v1';

const open = (hash: string) => history.replaceState(null, '', `/${hash}`);
// a started app leaves its server on the window, which the next test's modules would read
const forgetActiveServer = () => Object.keys(window).filter((key) => key.startsWith('__TEAGRAM_ACTIVE_'))
.forEach((key) => delete (window as any)[key]);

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

  it('has the router wait for the card to read a link before it answers', async() => {
    await start();
    await (window as any).__TEAGRAM_ROUTE_CROSS_SERVER_FRAGMENT__(THIRD);

    await mocks.routerLinksRead();

    expect(mocks.linksRead).toHaveBeenCalledOnce();
  }, 60_000);

  it('keeps the name "Next" sent for the card when storage takes no draft as startup takes it back', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sessionStorage.setItem(SERVER_LOGIN_USERNAME_KEY, JSON.stringify({host: 'chat.example', username: 'Alice_123'}));
    const setItem = Storage.prototype.setItem;
    const refusing = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function(this: Storage, key: string, value: string) {
      if(key === SERVER_USERNAME_DRAFT_KEY) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });
    let shown: string;
    mocks.saved.mockImplementation(async() => {
      shown = (await import('@helpers/serverUsername')).takeUsernameDraft('chat.example');
    });
    open(OLDER);

    await start();
    refusing.mockRestore();

    expect(shown).toBe('Alice_123');
  }, 60_000);

  it.each([
    ['no account, the count stored as "0"', {number_of_accounts: '0'}, false],
    ['a counted account', {number_of_accounts: '1'}, true],
    ['an account on a slot though the count says none', {number_of_accounts: '0', account2: '{"userId":1}'}, true]
  ])('takes a saved server with %s for signed in or not', async(_name, stored: Record<string, string>, signedIn) => {
    localStorage.setItem(SERVER_CHOICE_KEY, 'web.teagram.io');
    Object.entries(stored).forEach(([key, value]) => localStorage.setItem(key, value));
    mocks.own.mockReset();

    await start();

    expect(mocks.own).toHaveBeenCalledWith('web.teagram.io', expect.objectContaining({signedIn, delay: signedIn ? 1000 : 0}));
  }, 60_000);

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

  it('drops a link whose check fails before the server is contacted', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    open(OLDER);
    mocks.duringDecode = () => { throw new TypeError('Failed to fetch dynamically imported module'); };

    await start();

    expect(atCard).toBe('');
    expect(JSON.parse(sessionStorage.getItem(REFUSED))).toEqual({key: 'Teagram.Server.LinkUnopened', host: 'chat.example'});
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
    mocks.whileCardLoads = mocks.whileConfigLoads = undefined;
    mocks.resolveServerProfile.mockReset();
    document.body.replaceChildren();
    localStorage.clear();
    sessionStorage.clear();
    open('');
  });

  const REFUSED_LINE = ['Teagram.Server.LinkRefused', 'This link is for Teagram\'s server'] as const;
  const UNOPENED_LINE = ['Teagram.Server.LinkUnopened', 'This link couldn\'t be opened in this browser.'] as const;

  it.each([
    ['a chat link', 'chat.example', OLDER, REFUSED_LINE],
    ['a chat link that names web.teagram.io', 'server.teagram.io', chatLink('web.teagram.io'), UNOPENED_LINE],
    ['an invite', 'chat.example', INVITE, REFUSED_LINE],
    ['a code that cannot be read', 'server.teagram.io', '#~RQ', UNOPENED_LINE],
    ['an invite that names web.teagram.io', 'chat.example', inviteLink('web.teagram.io'), REFUSED_LINE],
    ['an invite that names web.teagram.io', 'server.teagram.io', inviteLink('web.teagram.io'), UNOPENED_LINE]
  ])('drops %s and says so before %s is contacted', async(_name, host, link, [key, line]) => {
    localStorage.setItem(SERVER_CHOICE_KEY, host);
    let capture: typeof import('@helpers/capturePrivateUsernameInvite');
    mocks.whileCardLoads = () => {
      // an invite is taken out of the address as it is captured
      if(!capture.capturePrivateUsernameInviteFragment(link)) open(link);
    };
    let atDiscovery: string[];
    mocks.resolveServerProfile.mockImplementation(() => {
      atDiscovery = [location.hash, capture.getCapturedPrivateUsernameInvite()];
      return new Promise(() => {});
    });

    void start((_capture) => capture = _capture);

    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled(), {timeout: 30_000});
    expect(atDiscovery).toEqual(['', undefined]);
    expect(JSON.parse(sessionStorage.getItem(REFUSED))).toEqual({key, host});
    // the card shows after a moment
    await vi.waitFor(() => expect(document.body.textContent).toContain(line), {timeout: 5_000});
  }, 60_000);

  it.each([
    ['a chat link', OLDER],
    ['an invite', INVITE]
  ])('keeps %s without a host for server.teagram.io, saved', async(_name, link) => {
    localStorage.setItem(SERVER_CHOICE_KEY, 'server.teagram.io');
    let capture: typeof import('@helpers/capturePrivateUsernameInvite');
    mocks.whileCardLoads = () => {
      if(!capture.capturePrivateUsernameInviteFragment(link)) open(link);
    };
    let atDiscovery: string[];
    mocks.resolveServerProfile.mockImplementation(() => {
      atDiscovery = [location.hash, capture.getCapturedPrivateUsernameInvite()];
      return new Promise(() => {});
    });

    void start((_capture) => capture = _capture);

    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled(), {timeout: 30_000});
    expect(atDiscovery).toEqual(link === INVITE ? ['', INVITE] : [link, undefined]);
    expect(sessionStorage.getItem(REFUSED)).toBeNull();
  }, 60_000);

  const MESSAGE = encodeFragmentLink({type: 2, username: 'alice', messageId: BigInt(2)});
  it.each([
    ['a message link', 'the sign-in card', MESSAGE],
    ['an invite', 'the sign-in card', inviteLink()],
    ['a message link', 'the server field', MESSAGE],
    ['an invite', 'the server field', inviteLink()]
  ])('takes the line about a refused link away for %s without a host opened while %s loads', async(_name, card, link) => {
    localStorage.setItem(SERVER_CHOICE_KEY, 'server.teagram.io');
    if(card === 'the server field') sessionStorage.setItem(SERVER_CHANGE_KEY, 'server.teagram.io');
    let capture: typeof import('@helpers/capturePrivateUsernameInvite');
    let refusedAtStartup: string;
    mocks.whileCardLoads = () => {
      refusedAtStartup = sessionStorage.getItem(REFUSED);
      if(capture.capturePrivateUsernameInviteFragment(link)) return;
      open(link);
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    };
    mocks.resolveServerProfile.mockReturnValue(new Promise(() => {}));
    open(chatLink('web.teagram.io'));

    void start((_capture) => capture = _capture);

    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled(), {timeout: 30_000});
    expect(JSON.parse(refusedAtStartup)).toEqual({key: 'Teagram.Server.LinkUnopened', host: 'server.teagram.io'});
    // the card shows after a moment
    await vi.waitFor(() => expect(document.querySelector('[data-hand-over="next"]')).not.toBeNull(), {timeout: 5_000});
    await vi.waitFor(() => expect(document.body.textContent).not.toContain(UNOPENED_LINE[1]), {timeout: 5_000});
    expect(sessionStorage.getItem(REFUSED)).toBeNull();
    expect(link === MESSAGE ? location.hash : capture.getCapturedPrivateUsernameInvite()).toBe(link);
  }, 60_000);

  it.each([
    ['an invite', 'the card', INVITE],
    ['a chat link', 'the card', OLDER],
    ['an invite', 'the deployment configuration', INVITE],
    ['a chat link', 'the deployment configuration', OLDER]
  ])('goes on to Teagram\'s server for %s opened while %s of "Use another server" loads', async(_name, loading, link) => {
    localStorage.setItem(SERVER_CHOICE_KEY, 'web.teagram.io');
    sessionStorage.setItem(SERVER_CHANGE_KEY, 'web.teagram.io');
    let capture: typeof import('@helpers/capturePrivateUsernameInvite');
    const arrive = () => {
      if(capture.capturePrivateUsernameInviteFragment(link)) return;
      open(link);
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    };
    // the real card is asked for either way
    mocks.whileCardLoads = loading === 'the card' ? arrive : () => {};
    if(loading !== 'the card') mocks.whileConfigLoads = arrive;
    mocks.resolveServerProfile.mockReturnValue(new Promise(() => {}));

    void start((_capture) => capture = _capture);

    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalledWith('web.teagram.io', expect.anything(), expect.anything(), expect.anything()), {timeout: 30_000});
    expect(capture.getCapturedPrivateUsernameInvite()).toBe(link === INVITE ? INVITE : undefined);
    expect(location.hash).toBe(link === INVITE ? '' : link);
  }, 60_000);

  it('asks once, and contacts nothing, about an invite for a third server opened while the card loads on a first visit', async() => {
    const invite = inviteLink('third.example');
    let capture: typeof import('@helpers/capturePrivateUsernameInvite');
    mocks.whileCardLoads = () => { capture.capturePrivateUsernameInviteFragment(invite); };
    mocks.routeAgain.mockClear();
    mocks.routeAgain.mockReturnValueOnce(new Promise(() => {}));

    void start((_capture) => capture = _capture);

    await vi.waitFor(() => expect(mocks.routeAgain).toHaveBeenCalledOnce(), {timeout: 30_000});
    // no second question: what the first sets off has run when this does
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.routeAgain).toHaveBeenCalledOnce();
    expect(mocks.resolveServerProfile).not.toHaveBeenCalled();
  }, 60_000);

  // one for a third server stays held until it is handed over, so what startup saw is not asked twice
  it.each([
    ['startup has already asked about', true, 0],
    ['was opened while the card loaded', false, 1]
  ])('asks once, on the server field, about an invite for a third server that %s', async(_name, atStartup, asks) => {
    localStorage.setItem(SERVER_CHOICE_KEY, 'chat.example');
    sessionStorage.setItem(SERVER_CHANGE_KEY, 'chat.example');
    const invite = inviteLink('third.example');
    let capture: typeof import('@helpers/capturePrivateUsernameInvite');
    let given: unknown[];
    mocks.whileCardLoads = (dependencies) => {
      given = Object.values(dependencies);
      if(!atStartup) capture.capturePrivateUsernameInviteFragment(invite);
    };
    mocks.route.mockClear();
    mocks.routeAgain.mockClear();

    void start((_capture) => {
      capture = _capture;
      if(atStartup) capture.capturePrivateUsernameInviteFragment(invite);
    });

    await vi.waitFor(() => expect(document.querySelector('input[aria-label="Server address"]')).not.toBeNull(), {timeout: 30_000});
    await vi.waitFor(() => expect(mocks.routeAgain).toHaveBeenCalledTimes(asks), {timeout: 30_000});
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.route).toHaveBeenCalledTimes(atStartup ? 1 : 0);
    expect(mocks.routeAgain).toHaveBeenCalledTimes(asks);
    expect(capture.getCapturedPrivateUsernameInvite()).toBe(invite);
    // the card is given no copy of the code
    expect(given).not.toContain(invite);
  }, 60_000);
});

describe('a startup link of each type, by the saved server', () => {
  beforeEach(() => {
    mocks.whileCardLoads = mocks.whileConfigLoads = mocks.duringValidation = mocks.duringDecode = undefined;
    mocks.saved.mockReset();
    mocks.own.mockReset();
  });

  afterEach(() => {
    forgetActiveServer();
    localStorage.clear();
    sessionStorage.clear();
    open('');
  });

  const links = (host?: string): [number, string][] => [
    [1, encodeFragmentLink({type: 1, host, username: 'alice'})],
    [2, encodeFragmentLink({type: 2, host, username: 'qa_link_check_1222', messageId: BigInt(2)})],
    [3, encodeFragmentLink({type: 3, host, channelId: BigInt(5), messageId: BigInt(2)})],
    [4, chatLink(host)],
    [5, inviteLink(host)],
    [6, encodeFragmentLink({type: 6, host, shortName: 'stickers'})],
    [7, encodeFragmentLink({type: 7, host, shortName: 'emoji'})]
  ];

  // what the server's card finds of the link: it is the first thing to contact the server
  async function startWith(saved: string, type: number, link: string) {
    localStorage.setItem(SERVER_CHOICE_KEY, saved);
    let capture: typeof import('@helpers/capturePrivateUsernameInvite');
    let found: [string, string];
    const card = async() => { found = [location.hash, capture.getCapturedPrivateUsernameInvite()]; };
    mocks.saved.mockImplementation(card);
    mocks.own.mockImplementation(card);
    if(type !== 5) open(link);

    await start((_capture) => {
      capture = _capture;
      if(type === 5) capture.capturePrivateUsernameInviteFragment(link);
    });

    const [address, invite] = found;
    return type === 5 ? invite : address;
  }

  it.each(['web.teagram.io', 'server.teagram.io'].flatMap((saved) => links().map(([type, link]) => [saved, type, link] as const)))(
    'keeps one without a host for %s, type %s', async(saved, type, link) => {
      expect(await startWith(saved, type, link)).toBe(link);

      expect(sessionStorage.getItem(REFUSED)).toBeNull();
    }, 60_000);

  const others = ['server.teagram.io:443', 'server.teagram.io.example.org', 'notserver.teagram.io', 'chat.example'];
  it.each(others.flatMap((saved) => links().map(([type, link]) => [saved, type, link] as const)))(
    'drops one before %s is contacted, type %s', async(saved, type, link) => {
      expect(await startWith(saved, type, link) || '').toBe('');

      expect(JSON.parse(sessionStorage.getItem(REFUSED))).toEqual({key: 'Teagram.Server.LinkRefused', host: saved});
    }, 60_000);

  it.each(links('web.teagram.io'))('refuses one of type %s that names web.teagram.io with server.teagram.io saved', async(type, link) => {
    expect(await startWith('server.teagram.io', type, link) || '').toBe('');

    expect(JSON.parse(sessionStorage.getItem(REFUSED))).toEqual({key: 'Teagram.Server.LinkUnopened', host: 'server.teagram.io'});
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

  // * the app says so itself, once it is there, and the link can be tried again
  const post = encodeFragmentLink({type: 3, channelId: BigInt(42), messageId: BigInt(2)});

  it.each(['', 'web.teagram.io'])('keeps a private post of Teagram\'s server for another try, with "%s" saved', async(choice) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    if(choice) localStorage.setItem(SERVER_CHOICE_KEY, choice);
    open(post);

    await start();

    expect(location.hash).toBe(post);
    expect(sessionStorage.getItem(REFUSED)).toBeNull();
    expect(mocks.own).toHaveBeenCalledOnce();
    delete (globalThis as any).__TEAGRAM_LINK_ASKED_AT__;
  }, 60_000);

  it('drops a private post of Teagram\'s server with another server saved', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem(SERVER_CHOICE_KEY, 'chat.example');
    open(post);

    await start();

    expect(location.hash).toBe('');
    expect(JSON.parse(sessionStorage.getItem(REFUSED))).toEqual({key: 'Teagram.Server.LinkUnopened', host: 'chat.example'});
    delete (globalThis as any).__TEAGRAM_LINK_ASKED_AT__;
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
    forgetActiveServer();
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

describe('a link newer than the "Next" or "Create account" carried across a reload', () => {
  const HOST = 'chat.example';
  const stored = {
    host: HOST,
    id: 'custom-' + 'a'.repeat(64),
    target: {mode: 'private', endpoint: `wss://${HOST}/apiws`},
    pin: {host: HOST, endpoint: `wss://${HOST}/apiws`, dc_id: 2, key_fingerprint: 'a'.repeat(64)},
    spkiFingerprint: 'a'.repeat(64),
    guestSignUpEnabled: false
  };

  beforeEach(() => {
    localStorage.setItem(SERVER_CHOICE_KEY, HOST);
    sessionStorage.setItem(SERVER_READY_KEY, HOST);
    sessionStorage.setItem(SERVER_REGISTER_AFTER_SELECTION_KEY, '1');
    storeUsernameToSubmit(HOST, 'Alice_123');
    mocks.getSavedServerTarget.mockReturnValue(stored);
  });

  afterEach(() => {
    mocks.whileConfigLoads = undefined;
    mocks.getSavedServerTarget.mockReset();
    forgetActiveServer();
    localStorage.clear();
    sessionStorage.clear();
    open('');
  });

  it.each([
    ['an invite', INVITE, true],
    ['a chat link', OLDER, true],
    ['a link for a third server', THIRD, false]
  ])('takes both back for %s, and keeps the name as a draft', async(_name, link, refused) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let capture: typeof import('@helpers/capturePrivateUsernameInvite');
    mocks.whileConfigLoads = () => {
      if(!capture.capturePrivateUsernameInviteFragment(link)) open(link);
    };

    await start((_capture) => capture = _capture);

    expect(takeUsernameToSubmit(HOST)).toBe('');
    expect(takeUsernameDraft(HOST)).toBe('Alice_123');
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBeNull();
    expect(JSON.parse(sessionStorage.getItem(REFUSED))).toEqual(refused ? {key: 'Teagram.Server.LinkRefused', host: HOST} : null);
  }, 60_000);

  it('keeps both without a link', async() => {
    await start();

    expect(takeUsernameToSubmit(HOST)).toBe('Alice_123');
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBe('1');
  }, 60_000);
});

describe('"Try again" on a site locked to one server', () => {
  const HOST = 'chat.example';
  const ID = 'custom-' + 'a'.repeat(64);
  const discovered = {
    host: HOST,
    id: ID,
    target: {mode: 'private', endpoint: `wss://${HOST}/apiws`},
    pin: {host: HOST, endpoint: `wss://${HOST}/apiws`, dc_id: 2, key_fingerprint: 'a'.repeat(64)},
    spkiFingerprint: 'a'.repeat(64),
    guestSignUpEnabled: false
  };

  afterEach(() => {
    mocks.config = undefined;
    mocks.resolveServerProfile.mockReset();
    mocks.writeServerPin.mockReset();
    mocks.blocked.mockClear();
    forgetActiveServer();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('blames the build, not the server, when it lists no key', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.config = {server: HOST, autoGuest: false};
    mocks.resolveServerProfile.mockImplementation(async() => {
      const {OwnServerKeyListError} = await import('@config/serverSelection');
      throw new OwnServerKeyListError();
    });

    await start();

    expect(mocks.blocked).toHaveBeenLastCalledWith(HOST, 'Teagram.Server.LoadFailed', expect.any(Function), undefined);
  }, 60_000);

  it.each([
    ['the request did not get through', 'Teagram.Server.LockedUnreachable', async() => {
      const {ServerUnreachableError} = await import('@config/serverSelection');
      return new ServerUnreachableError('offline');
    }],
    ['discovery failed on the server', 'Teagram.Server.LockedUnreachable', async() => new Error('Server discovery failed (503)')],
    ['the server is no Teagram server', 'Teagram.Server.Unsupported', async() => new Error('Server discovery failed (404)')],
    ['the configured name is no address', 'Teagram.Server.LoadFailed', async() => new Error('Enter a valid server host')]
  ])('says what failed when %s', async(_name, key, failure) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.config = {server: HOST, autoGuest: false};
    mocks.resolveServerProfile.mockImplementation(async() => { throw await failure(); });

    await start();

    expect(mocks.blocked).toHaveBeenLastCalledWith(HOST, key, expect.any(Function), undefined);
  }, 60_000);

  it('says that it could not connect when the socket does not open', async() => {
    vi.stubGlobal('WebSocket', class {
      constructor() {
        throw new DOMException('blocked', 'SecurityError');
      }
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.config = {server: HOST, autoGuest: false};
    mocks.resolveServerProfile.mockResolvedValue({id: ID, server: discovered, pin: discovered.pin, pinState: 'match'});

    await start();

    expect(mocks.blocked).toHaveBeenLastCalledWith(HOST, 'Teagram.Server.LockedUnreachable', expect.any(Function), undefined);
    expect(logged).toHaveBeenCalledWith('Could not open the WebSocket', expect.any(DOMException));
  }, 60_000);

  it('says that the pin could not be stored, and connects once it can', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('WebSocket', class {
      static CLOSING = 2;
      public readyState = 1;
      public close() {}
      public removeEventListener() {}
      public addEventListener(type: string, listener: () => void) {
        if(type === 'open') queueMicrotask(listener);
      }
    });
    localStorage.setItem(ACTIVE_SERVER_ID_KEY, ID);
    mocks.config = {server: HOST, autoGuest: false};
    mocks.resolveServerProfile.mockImplementationOnce(async() => {
      // the module registry is reset by now, so this is the class startup sees
      const {ServerUnreachableError} = await import('@config/serverSelection');
      throw new ServerUnreachableError('offline');
    })
    .mockResolvedValue({id: ID, server: discovered, pin: discovered.pin, pinState: 'first-use'});
    mocks.writeServerPin.mockRejectedValueOnce(new DOMException('full', 'QuotaExceededError')).mockResolvedValue(undefined);
    await start();
    expect(mocks.blocked).toHaveBeenLastCalledWith(HOST, 'Teagram.Server.LockedUnreachable', expect.any(Function), undefined);

    mocks.blocked.mock.lastCall[2]();

    await vi.waitFor(() => expect(mocks.blocked).toHaveBeenLastCalledWith(HOST, 'Teagram.Server.SaveFailed', expect.any(Function), undefined));
    expect((window as any).__TEAGRAM_ACTIVE_SERVER_HOST__).toBeUndefined();

    mocks.blocked.mock.lastCall[2]();

    await vi.waitFor(() => expect((window as any).__TEAGRAM_ACTIVE_SERVER_HOST__).toBe(HOST));
  }, 60_000);

  it.each([
    ['a locked site', () => { mocks.config = {server: HOST, autoGuest: false}; }],
    ['a reserved account tab', () => {
      const transferId = '12345678-1234-1234-1234-123456789abc';
      window.name = `teagram-v1-invite:${transferId}`;
      open('?account=2');
      sessionStorage.setItem(PRIVATE_USERNAME_INVITE_ACCOUNT_PROFILE_KEY, JSON.stringify({transferId, host: HOST, id: ID, pin: discovered.pin}));
    }]
  ])('says on %s that the app did not load, and reloads into it', async(_name, arrange) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('WebSocket', class {
      static CLOSING = 2;
      public readyState = 1;
      public close() {}
      public removeEventListener() {}
      public addEventListener(type: string, listener: () => void) {
        if(type === 'open') queueMicrotask(listener);
      }
    });
    // the app's files are gone, as after a release
    vi.doMock('../index', () => { throw new TypeError('chunk'); });
    vi.doMock('@helpers/privateUsernameInviteHandoff', () => ({
      capturePrivateUsernameInviteAccountHandoff: async() => true,
      rejectPrivateUsernameInviteAccountHandoff: () => true,
      isPrivateUsernameInviteAccountHandoffPending: () => false,
      preparePrivateUsernameInviteAccountHandoff: () => {}
    }));
    document.body.classList.add('has-auth-pages');
    // a site that already served this profile, so it connects without a reload of its own
    localStorage.setItem(ACTIVE_SERVER_ID_KEY, ID);
    // the real card
    mocks.whileCardLoads = () => {};
    arrange();
    mocks.resolveServerProfile.mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValue({id: ID, server: discovered, pin: discovered.pin, pinState: 'match'});
    const card = () => document.querySelector<HTMLElement>('#auth-pages');
    const button = (label: string) => [...card().querySelectorAll('button')]
    .find((element) => element.textContent === label && !element.closest('[hidden]') && !element.hidden);

    try {
      await start();
      await vi.waitFor(() => expect(button('Try again')).toBeDefined(), {timeout: 20_000});
      button('Try again').click();

      await vi.waitFor(() => expect(card().textContent).toContain('Teagram couldn\'t load.'), {timeout: 20_000});
      expect(button('Use another server')).toBeUndefined();
      const reload = vi.fn();
      vi.stubGlobal('location', {reload, hash: '', origin: 'http://localhost', pathname: '/', search: ''});
      button('Try again').click();
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      mocks.whileCardLoads = undefined;
      vi.doMock('../index', () => ({}));
      vi.doUnmock('@helpers/privateUsernameInviteHandoff');
      document.body.replaceChildren();
      document.body.classList.remove('has-auth-pages');
      window.name = '';
      // the address is read again from the real location
      vi.unstubAllGlobals();
      open('');
    }
  }, 60_000);
});

describe('the socket check handed to the card', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('answers no, and says why, when the browser refuses to open the socket', async() => {
    vi.stubGlobal('WebSocket', class {
      constructor() {
        throw new DOMException('blocked by connect-src', 'SecurityError');
      }
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await start();

    await expect(mocks.cardDependencies.probeWebSocket('wss://chat.example/apiws')).resolves.toBe(false);

    expect(logged).toHaveBeenCalledWith('Could not open the WebSocket', expect.any(DOMException));
  }, 60_000);
});

describe('a start that cannot read what is stored', () => {
  afterEach(() => {
    mocks.own.mockClear();
    mocks.saved.mockClear();
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('refuses a link, and says so once, when storage does not answer which server is saved', async() => {
    mocks.own.mockClear();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const getItem = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function(this: Storage, key: string) {
      if(key === SERVER_CHOICE_KEY) throw new DOMException('denied', 'SecurityError');
      return getItem.call(this, key);
    });

    const capture = await start((capture) => { capture.capturePrivateUsernameInviteFragment(INVITE); });

    expect(logged).toHaveBeenCalledExactlyOnceWith('Could not read the saved server', expect.any(DOMException));
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(JSON.parse(sessionStorage.getItem(REFUSED))).toEqual({key: 'Teagram.Server.LinkUnopened', host: 'web.teagram.io'});
    expect(mocks.own).toHaveBeenCalledOnce();
  }, 60_000);

  it('says that what was kept for the reload could not be read', async() => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const getItem = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function(this: Storage, key: string) {
      if(key === SERVER_READY_KEY) throw new DOMException('denied', 'SecurityError');
      return getItem.call(this, key);
    });

    await start();

    expect(logged).toHaveBeenCalledWith('Could not read what was kept for the reload', expect.any(DOMException));
  }, 60_000);

  it('says so when the saved server is no address', async() => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem(SERVER_CHOICE_KEY, 'not a server');

    await start();

    expect(logged).toHaveBeenCalledWith('Could not read the saved server address', expect.any(Error));
    expect(mocks.saved).toHaveBeenCalledOnce();
  }, 60_000);

  it('says so for an account record it cannot parse, without quoting it', async() => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem(SERVER_CHOICE_KEY, 'web.teagram.io');
    localStorage.setItem('account1', '{"dc2_auth_key": stored-key');

    await start();

    expect(logged).toHaveBeenCalledWith('Could not look for a signed-in account', 'SyntaxError');
    expect(logged.mock.calls.flat().join(' ')).not.toContain('stored-key');
    expect(mocks.own).toHaveBeenCalledWith('web.teagram.io', expect.objectContaining({delay: 0}));
  }, 60_000);
});

describe('a chat link that arrives while a reload carrying "Next" to Teagram\'s server starts', () => {
  const HOST = 'web.teagram.io';
  // as a browser does for a link opened in a page that is there
  const arrive = () => {
    open(OLDER);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  };

  beforeEach(() => {
    localStorage.setItem(SERVER_CHOICE_KEY, HOST);
    sessionStorage.setItem(SERVER_READY_KEY, HOST);
    sessionStorage.setItem(SERVER_REGISTER_AFTER_SELECTION_KEY, '1');
    storeUsernameToSubmit(HOST, 'Alice_123');
  });

  afterEach(() => {
    mocks.whileConfigLoads = undefined;
    mocks.own.mockReset();
    localStorage.clear();
    sessionStorage.clear();
    open('');
  });

  it.each([
    ['the configuration is fetched', () => { mocks.whileConfigLoads = arrive; }],
    ['the card loads', () => { mocks.own.mockImplementationOnce(async() => arrive()); }]
  ])('takes the press back while %s, and keeps the name as a draft', async(_name, during) => {
    during();

    await start();

    expect(takeUsernameToSubmit(HOST)).toBe('');
    expect(takeUsernameDraft(HOST)).toBe('Alice_123');
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBeNull();
  }, 60_000);

  it('keeps the press for a link that was in the address as the page loaded', async() => {
    open(OLDER);

    await start();

    expect(takeUsernameToSubmit(HOST)).toBe('Alice_123');
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBe('1');
  }, 60_000);
});

describe('a reload after a server switch', () => {
  const ID = (letter: string) => 'custom-' + letter.repeat(64);
  const discovered = (host: string, id: string) => ({
    host,
    id,
    target: {mode: 'private', endpoint: `wss://${host}/apiws`},
    pin: {host, endpoint: `wss://${host}/apiws`, dc_id: 2, key_fingerprint: 'a'.repeat(64)},
    spkiFingerprint: 'a'.repeat(64),
    guestSignUpEnabled: false
  });
  const TARGET = 'teagram.server-target.v1';

  beforeEach(() => {
    // the choice is only saved under a lock, which jsdom does not have
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {request: async(_name: string, run: () => unknown) => run()}
    });
    localStorage.setItem(SERVER_CHOICE_KEY, 'chat.example');
    localStorage.setItem(ACTIVE_SERVER_ID_KEY, ID('a'));
    vi.stubGlobal('WebSocket', class extends EventTarget {
      static CLOSING = 2;
      readyState = 1;
      constructor() {
        super();
        queueMicrotask(() => this.dispatchEvent(new Event('open')));
      }
      close() {}
    });
  });

  afterEach(() => {
    mocks.whileCardLoads = undefined;
    mocks.getSavedServerTarget.mockReset();
    mocks.resolveServerProfile.mockReset();
    mocks.saved.mockReset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Reflect.deleteProperty(navigator, 'locks');
    document.body.replaceChildren();
    forgetActiveServer();
    localStorage.clear();
    sessionStorage.clear();
  });

  it.each([
    ['the checked target', TARGET],
    ['the choice', SERVER_CHOICE_KEY],
    ['the profile ID', ACTIVE_SERVER_ID_KEY]
  ])('opens the previous server when the browser rejected %s', async(_name, refused) => {
    const server = discovered('new.example', ID('b'));
    mocks.resolveServerProfile.mockResolvedValue({id: server.id, server, pin: server.pin, pinState: 'match'});
    localStorage.setItem(TARGET, 'previous');
    sessionStorage.setItem(SERVER_CHANGE_KEY, 'chat.example');
    mocks.whileCardLoads = () => {};
    await start();
    const setItem = Storage.prototype.setItem;
    let rejected = false;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const refusing = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function(this: Storage, key: string, value: string) {
      if(key === refused && !rejected) {
        rejected = true;
        throw new DOMException('full', 'QuotaExceededError');
      }
      setItem.call(this, key, value);
    });
    const field = document.querySelector<HTMLInputElement>('#server-address');
    field.value = 'new.example';
    field.dispatchEvent(new Event('input', {bubbles: true}));
    document.querySelector<HTMLButtonElement>('[data-hand-over="next"]').click();
    await vi.waitFor(() => expect(logged).toHaveBeenCalledWith('Could not save server choice', expect.any(DOMException)));
    refusing.mockRestore();
    document.body.replaceChildren();

    mocks.whileCardLoads = undefined;
    await start();

    expect(mocks.saved).toHaveBeenCalledWith('chat.example', 1000, 'chat.example');
    expect(localStorage.getItem(ACTIVE_SERVER_ID_KEY)).toBe(ID('a'));
    expect(localStorage.getItem(TARGET)).toBe('previous');
    expect(sessionStorage.getItem(SERVER_READY_KEY)).toBeNull();
  }, 60_000);

  // another tab saved its server while this one reloaded to send the name
  it('forgets what "Next" carried for a server another tab replaced, also on the way back to it', async() => {
    const server = discovered('chat.example', ID('a'));
    localStorage.setItem(SERVER_CHOICE_KEY, 'new.example');
    sessionStorage.setItem(SERVER_READY_KEY, 'chat.example');
    sessionStorage.setItem(SERVER_REGISTER_AFTER_SELECTION_KEY, 'chat.example');
    storeUsernameToSubmit('chat.example', 'Alice_123');
    mocks.resolveServerProfile.mockImplementation(async(host: string) => {
      if(host !== 'chat.example') throw new Error('unreachable');
      return {id: server.id, server, pin: server.pin, pinState: 'match'};
    });
    mocks.whileCardLoads = () => {};
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await start();
    const field = await vi.waitFor(() => {
      const next = document.querySelector<HTMLButtonElement>('[data-hand-over="next"]');
      expect(next.disabled).toBe(false);
      return document.querySelector<HTMLInputElement>('#server-address');
    });
    field.value = 'chat.example';
    field.dispatchEvent(new Event('input', {bubbles: true}));
    document.querySelector<HTMLButtonElement>('[data-hand-over="next"]').click();

    await vi.waitFor(() => expect(sessionStorage.getItem(SERVER_READY_KEY)).toBe('chat.example'));
    expect(takeUsernameToSubmit('chat.example')).toBe('');
    expect(takeUsernameDraft('chat.example')).toBe('');
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBeNull();
  }, 60_000);

  it('takes the profile from the checked target, not from a stored ID of another one', async() => {
    mocks.getSavedServerTarget.mockReturnValue(discovered('chat.example', ID('b')));
    sessionStorage.setItem(SERVER_READY_KEY, 'chat.example');

    await start();

    expect((window as any).__TEAGRAM_ACTIVE_SERVER_ID__).toBe(ID('b'));
  }, 60_000);
});
