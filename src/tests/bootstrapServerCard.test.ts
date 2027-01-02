import {generateKeyPairSync, webcrypto} from 'node:crypto';
import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {OwnServerKeyError, OwnServerKeyListError, ServerUnreachableError, SERVER_CHOICE_KEY, ACTIVE_SERVER_ID_KEY, SERVER_REGISTER_AFTER_SELECTION_KEY, SERVER_LOGIN_USERNAME_KEY, SERVER_READY_KEY, SERVER_PINS_KEY, SERVER_USERNAME_DRAFT_KEY} from '@config/serverSelection';
import {CROSS_SERVER_PROFILE_CONTEXT_KEY} from '@config/serverHost';
import {storeUsernameDraft, storeUsernameToSubmit, takeUsernameDraft, takeUsernameToSubmit} from '@helpers/serverUsername';
import {chatLink, encodeFragmentLink, inviteLink} from './helpers/fragmentLink';

const mocks = vi.hoisted(() => ({
  resolveServerProfile: vi.fn(),
  forgetServer: vi.fn(),
  writeServerPin: vi.fn(),
  storeSavedServerTarget: vi.fn(),
  // the card's strings are not there until it settles
  strings: undefined as Promise<void>,
  showBootDialog: vi.fn()
}));

// the module the card is given, whose error classes it tells apart
const selection = vi.hoisted(() => ({actual: undefined as typeof import('@config/serverSelection')}));

vi.mock('@config/serverSelection', async(importOriginal) => ({
  ...(selection.actual = await importOriginal<typeof import('@config/serverSelection')>()),
  resolveServerProfile: mocks.resolveServerProfile,
  forgetServer: mocks.forgetServer,
  writeServerPin: mocks.writeServerPin,
  storeSavedServerTarget: mocks.storeSavedServerTarget
}));
vi.mock('@/pages/bootDialog', () => ({showBootDialog: mocks.showBootDialog}));
vi.mock('@/pages/bootSignInCard', async(importOriginal) => {
  const actual = await importOriginal<typeof import('@/pages/bootSignInCard')>();
  return {...actual, loadBootText: async() => (await mocks.strings, actual.loadBootText())};
});
vi.mock('@helpers/themeController', () => ({default: {setThemeListener: vi.fn()}}));
vi.mock('@components/putPreloader', () => ({putPreloader: (element: Element) => element.append(document.createElement('svg'))}));
vi.mock('@environment/touchSupport', () => ({default: true}));

const OTHER = 'chat.example';
const OWN = 'web.teagram.io';
const ID = 'custom-' + 'a'.repeat(64);
const INVITE = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';


function openInAddressBar(hash: string) {
  (location as any).hash = hash;
  window.dispatchEvent(new Event('hashchange'));
}

function profile(host: string, pinState: 'match' | 'mismatch' | 'first-use' = 'match') {
  const pin = {host, endpoint: `wss://${host}/apiws`, dc_id: 2, key_fingerprint: 'a'.repeat(64)};
  const server = {
    host,
    id: ID,
    target: {mode: 'private', endpoint: pin.endpoint},
    pin,
    spkiFingerprint: 'a'.repeat(64),
    guestSignUpEnabled: false
  };
  return {id: host === OWN ? 'default' : ID, server, pin, pinState};
}

const later = <T>() => {
  let resolve: (value: T) => void;
  let reject: (error: Error) => void;
  const promise = new Promise<T>((_resolve, _reject) => {
    resolve = _resolve;
    reject = _reject;
  });
  return {promise, resolve, reject};
};

let reload: ReturnType<typeof vi.fn>;

// the first import of the card's modules takes longer on a busy machine than a test may
beforeAll(async() => {
  await import('../bootstrapServerCard');
  await import('@/lang');
  await import('@lib/fragmentLink');
  await import('@helpers/validateFragmentLink');
}, 120_000);

// `atStartup` is what startup captured and read before the card was made
async function setup(atStartup?: (capture: typeof import('@helpers/capturePrivateUsernameInvite')) => void) {
  // the capture module keeps its listeners for as long as the document
  vi.resetModules();
  const {createServerCard} = await import('../bootstrapServerCard');
  const capture = await import('@helpers/capturePrivateUsernameInvite');
  atStartup?.(capture);
  const dependencies = {
    startupCaptures: atStartup ? capture.getPrivateUsernameInviteCaptureCount() : undefined as number,
    setServerSelectionPolicy: vi.fn(),
    probeWebSocket: vi.fn(async() => true),
    unregisterServiceWorkers: vi.fn(async() => {}),
    dropWaitingLink: vi.fn(async() => { capture.getCapturedPrivateUsernameInvite(true); }),
    addingAccount: vi.fn(() => false),
    routeLink: vi.fn(async(_fragment: string) => true),
    inviteHandedOver: vi.fn(async() => true),
    startApp: vi.fn(async(): Promise<void> => {})
  };
  return {card: createServerCard(dependencies), dependencies, capture};
}

const root = () => document.querySelector<HTMLElement>('#auth-pages');
const input = (label: string) => root().querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
const username = () => input('Username');
const hostField = () => input('Server address');
const button = (label: string) => [...root().querySelectorAll('button')]
.find((element) => element.textContent === label && !element.closest('[hidden]') && !element.hidden);

function type(element: HTMLInputElement, value: string) {
  element.value = value;
  element.dispatchEvent(new Event('input', {bubbles: true}));
}

function press(label: string) {
  const element = button(label);
  expect(element, label).toBeDefined();
  element.click();
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.body.classList.add('has-auth-pages');
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {request: vi.fn(async(_name: string, run: () => unknown) => run())}
  });
  reload = vi.fn();
  vi.stubGlobal('location', {reload, hash: '', origin: 'https://web.teagram.io', pathname: '/', search: ''});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.showBootDialog.mockResolvedValue(true);
  mocks.writeServerPin.mockResolvedValue(undefined);
});

const linkListeners: [string, EventListener][] = [];
const addEventListener = window.addEventListener.bind(window);
beforeEach(() => {
  vi.spyOn(window, 'addEventListener').mockImplementation((type: string, listener: any, options?: any) => {
    if(type === 'hashchange' || type === 'popstate') linkListeners.push([type, listener]);
    addEventListener(type, listener, options);
  });
});

afterEach(() => {
  linkListeners.splice(0).forEach(([type, listener]) => window.removeEventListener(type, listener));
  delete (navigator as any).serviceWorker;
  document.body.replaceChildren();
  document.body.classList.remove('has-auth-pages');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.values(mocks).forEach((mock) => (mock as ReturnType<typeof vi.fn>)?.mockReset?.());
  mocks.strings = undefined;
});

function saveOther() {
  localStorage.setItem(SERVER_CHOICE_KEY, OTHER);
  localStorage.setItem(ACTIVE_SERVER_ID_KEY, ID);
}

// the real router, on a panel that only records what it asks
async function withRouter(dependencies: Awaited<ReturnType<typeof setup>>['dependencies']) {
  const {createBootCrossServerRouter} = await import('@lib/crossServerFragmentBoot');
  const showPanel = vi.fn((_title: string) => ({shell: document.createElement('div'), card: document.createElement('div')}));
  let router: ReturnType<typeof createBootCrossServerRouter>;
  // made for the first link, as at startup: from then on it listens for links itself
  dependencies.routeLink.mockImplementation((fragment) => {
    router ||= createBootCrossServerRouter(OWN, {
      showPanel,
      createButton: () => document.createElement('button'),
      addError: () => {}
    });
    return router.route(fragment, true);
  });
  return showPanel;
}

describe('a saved server whose key does not match', () => {
  it('asks the server again on "Next" after "Cancel", and connects when its pinned key is back', async() => {
    saveOther();
    mocks.resolveServerProfile.mockResolvedValueOnce(profile(OTHER, 'mismatch')).mockResolvedValue(profile(OTHER));
    mocks.showBootDialog.mockResolvedValue(false);
    const {card, dependencies} = await setup();
    await card.saved(OTHER, 0);

    press('Next');

    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());
    expect(mocks.resolveServerProfile).toHaveBeenCalledTimes(2);
    expect(mocks.showBootDialog).toHaveBeenCalledOnce();
    expect(mocks.forgetServer).not.toHaveBeenCalled();
  });
});

describe('a choice another tab saves while the card loads', () => {
  it('is followed and not overwritten', async() => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const {card, dependencies} = await setup();
    // saved after startup read the choice, before the card was there
    localStorage.setItem(SERVER_CHOICE_KEY, OTHER);

    await card.own(OWN, {baseline: ''});

    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(OTHER);
    expect(dependencies.dropWaitingLink).toHaveBeenCalledWith(OTHER);
    expect(dependencies.startApp).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('is written under the same lock by a save of another server', async() => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OTHER));
    const {card} = await setup();
    await card.change();
    const request = vi.mocked(navigator.locks.request);
    type(hostField(), OTHER);

    press('Next');

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(request).toHaveBeenCalledWith('teagram.server-choice.v1', expect.any(Function));
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(OTHER);
  });
});

describe('a switch whose checked server cannot be remembered', () => {
  it.each([
    ['the checked server', SERVER_READY_KEY, 'Next'],
    ['the pressed "Create account"', SERVER_REGISTER_AFTER_SELECTION_KEY, 'Create account']
  ])('keeps the saved choice when storage refuses %s', async(_name, refused, label) => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OTHER));
    const {card} = await setup();
    await card.change();
    type(hostField(), OTHER);
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function(this: Storage, key: string, value: string) {
      if(key === refused) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });

    press(label);

    await vi.waitFor(() => expect(root().textContent).toContain('Could not save this server'));
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBeNull();
    expect(localStorage.getItem(ACTIVE_SERVER_ID_KEY)).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });
});

// with no lock, a write could overwrite the choice another tab has just saved
describe('a browser without Web Locks, with a matching pin', () => {
  it.each<[string, string, (card: Awaited<ReturnType<typeof setup>>['card']) => Promise<void>]>([
    ['Teagram\'s server', OWN, (card) => card.own(OWN)],
    ['another server', OTHER, async(card) => {
      await card.change();
      type(hostField(), OTHER);
      press('Next');
    }]
  ])('does not save %s, and says so', async(_name, host, connect) => {
    mocks.resolveServerProfile.mockResolvedValue(profile(host));
    delete (navigator as any).locks;
    const {card, dependencies} = await setup();

    await connect(card);

    await vi.waitFor(() => expect(root().textContent).toContain('Could not save this server'));
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBeNull();
    expect(localStorage.getItem(ACTIVE_SERVER_ID_KEY)).toBeNull();
    expect(mocks.storeSavedServerTarget).not.toHaveBeenCalled();
    expect(dependencies.startApp).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('a tab opened for a linked server', () => {
  it('selects the host it was opened for, also when that server is already the active one', async() => {
    saveOther();
    mocks.resolveServerProfile.mockResolvedValue(profile(OTHER));
    const onSelected = vi.fn(async() => {});
    const {card, dependencies} = await setup();

    await (await card.linked(OTHER, onSelected))();

    expect(onSelected).toHaveBeenCalledWith(OTHER);
    expect(dependencies.startApp).not.toHaveBeenCalled();
  });

  it('keeps a name as a draft when "Try again" follows the check the tab started', async() => {
    mocks.resolveServerProfile.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(profile(OTHER));
    const onSelected = vi.fn(async() => {});
    const {card} = await setup();
    await (await card.linked(OTHER, onSelected))();
    type(username(), 'Alice_123');

    press('Try again');

    await vi.waitFor(() => expect(onSelected).toHaveBeenCalledOnce());
    expect(takeUsernameToSubmit(OTHER)).toBe('');

    // the reload: the tab restores its server, and the app's card starts with the draft
    document.body.replaceChildren();
    const sent = vi.fn();
    const field = document.createElement('input');
    const mountApp = vi.fn(async() => {
      const app = document.createElement('main');
      app.id = 'auth-pages';
      field.setAttribute('aria-label', 'Username');
      field.value = takeUsernameDraft(OTHER);
      field.addEventListener('keydown', (event) => event.key === 'Enter' && sent(field.value));
      app.append(field);
      document.body.append(app);
    });
    await restoreTab(await setup(), OTHER, mountApp);
    await vi.waitFor(() => expect(field.value).toBe('Alice_123'));

    expect(mountApp).toHaveBeenCalledOnce();
    expect(document.querySelectorAll('#auth-pages')).toHaveLength(1);
    expect(field.value).toBe('Alice_123');
    expect(sent).not.toHaveBeenCalled();
  });

  // never either name of Teagram's server, in a field or in a line
  function expectNoOwnName() {
    expect(hostField().closest('[hidden]')).not.toBeNull();
    expect(root().textContent).not.toContain('teagram.io');
  }

  it.each([
    ['cannot be reached', new ServerUnreachableError('offline')],
    ['is not understood', new Error('not a Teagram server: missing mtproto')]
  ])('says so on the card when Teagram\'s server %s', async(_name, failure) => {
    mocks.resolveServerProfile.mockRejectedValue(failure);
    const {card} = await setup();

    await (await card.linked('server.teagram.io', vi.fn(async() => {})))();

    expectNoOwnName();
    expect(root().textContent).toContain('Could not connect to Teagram\'s server');
    expect(button('Try again').disabled).toBe(false);
  });

  it.each<[string, (probe: Awaited<ReturnType<typeof setup>>['dependencies']['probeWebSocket']) => void]>([
    ['discovery', () => mocks.resolveServerProfile.mockRejectedValue(new TypeError('x is undefined'))],
    ['the socket check', (probe) => probe.mockRejectedValue(new TypeError('x is undefined'))]
  ])('names no network when %s fails with a fault of the page', async(_name, breaks) => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const {card, dependencies} = await setup();
    breaks(dependencies.probeWebSocket);

    await card.own(OWN);

    expect(root().textContent).toContain('Teagram couldn\'t load. Try again.');
    expect(root().textContent).not.toContain('Could not connect');
    expect(button('Try again').disabled).toBe(false);
    expect(dependencies.startApp).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith('Could not connect to Teagram\'s server', expect.any(TypeError));
  });

  it('says that Teagram\'s server cannot be reached when its socket does not open', async() => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const {card, dependencies} = await setup();
    dependencies.probeWebSocket.mockResolvedValue(false);

    await card.own(OWN);

    expect(root().textContent).toContain('Could not connect to Teagram\'s server');
  });

  it('says that the browser cannot pin Teagram\'s server, not that it is unreachable', async() => {
    const {card, dependencies} = await setup();
    const {updateServerPins} = await import('@config/serverSelection');
    delete (navigator as any).locks;
    // what discovery of Teagram's own server throws there, as it writes the pin itself
    mocks.resolveServerProfile.mockImplementation(() => updateServerPins(() => {}));

    await (await card.linked('server.teagram.io', vi.fn(async() => {})))();

    expectNoOwnName();
    expect(root().textContent).toContain('This browser can\'t pin the server fingerprint safely.');
    expect(root().textContent).not.toContain('Could not connect to Teagram\'s server');
    expect(dependencies.probeWebSocket).not.toHaveBeenCalled();
  });

  it('offers "Try again" for an unexpected key of Teagram\'s server, with no name typed', async() => {
    const host = 'server.teagram.io';
    mocks.resolveServerProfile.mockRejectedValueOnce(new OwnServerKeyError('b'.repeat(64))).mockResolvedValue(profile(host));
    const onSelected = vi.fn(async() => { expectNoOwnName(); });
    const {card, dependencies} = await setup();
    await (await card.linked(host, onSelected))();

    expect(root().textContent).toContain('doesn\'t match the one this page expects');
    expectNoOwnName();
    expect(dependencies.probeWebSocket).not.toHaveBeenCalled();
    expect(button('Try again').disabled).toBe(false);

    press('Try again');
    await vi.waitFor(() => expect(onSelected).toHaveBeenCalledWith(host));
  });

  it('says that the browser could not save Teagram\'s server, before any WebSocket', async() => {
    const {card, dependencies} = await setup();
    const {updateServerPins} = await import('@config/serverSelection');
    // the pin write that discovery of Teagram's own server makes itself
    mocks.resolveServerProfile.mockImplementation(() => updateServerPins(() => {}));
    const check = await card.linked('server.teagram.io', vi.fn(async() => {}));
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });

    await check();

    expectNoOwnName();
    expect(root().textContent).toContain('Could not save this server in this browser.');
    expect(root().textContent).not.toContain('Could not connect to Teagram\'s server');
    expect(dependencies.probeWebSocket).not.toHaveBeenCalled();
    expect(button('Try again').disabled).toBe(false);
  });

  // a server that answers with something else than a discovery document gets the same line as one that
  // does not answer: Teagram's server has no line of its own for it
  describe.each([
    ['a 404', 404, 'Not found'],
    ['a 200 that is no discovery document', 200, '<!doctype html>']
  ])('when Teagram\'s server answers discovery with %s', (_name, status, body) => {
    async function answer() {
      const actual = await vi.importActual<typeof import('@config/serverSelection')>('@config/serverSelection');
      mocks.resolveServerProfile.mockImplementation(actual.resolveServerProfile);
      vi.stubGlobal('fetch', vi.fn(async() => new Response(body, {status})));
    }

    it.each<[string, (card: Awaited<ReturnType<typeof setup>>['card']) => Promise<unknown>]>([
      ['at startup', (card) => card.own(OWN)],
      ['in a linked tab', async(card) => (await card.linked('server.teagram.io', vi.fn(async() => {})))()]
    ])('says %s that it cannot be reached, and offers "Try again"', async(_where, connect) => {
      const {card, dependencies} = await setup();
      await answer();

      await connect(card);

      expect(root().textContent).toContain('Could not connect to Teagram\'s server');
      expect(root().textContent).not.toContain('Check the address');
      expect(button('Try again').disabled).toBe(false);
      expect(dependencies.probeWebSocket).not.toHaveBeenCalled();
    });
  });

  // only the pin write of Teagram's own server says that the browser could not save it
  it.each([
    ['cannot be reached', new ServerUnreachableError('offline'), 'Could not connect to this server.'],
    ['fails with a fault of the page', new TypeError('x is undefined'), 'Teagram couldn\'t load. Try again.']
  ])('offers "Try again" on the server field when a typed server %s', async(_name, failure, line) => {
    mocks.resolveServerProfile.mockRejectedValue(failure);
    const {card} = await setup();
    await card.change();
    type(hostField(), OTHER);

    press('Next');

    await vi.waitFor(() => expect(button('Try again')?.disabled).toBe(false));
    expect(root().textContent).toContain(line);
  });

  it('does not say that the browser could not save another server when its discovery throws what storage would', async() => {
    mocks.resolveServerProfile.mockRejectedValue(new DOMException('refused', 'SecurityError'));
    const {card, dependencies} = await setup();

    await (await card.linked(OTHER, vi.fn(async() => {})))();

    expect(root().textContent).toContain('Teagram couldn\'t load. Try again.');
    expect(root().textContent).not.toContain('Could not save this server');
    expect(dependencies.probeWebSocket).not.toHaveBeenCalled();
  });

  // a tab that selected its server and reloaded for it, or with `ready` false, one just opened for it
  async function restoreTab(
    {card, dependencies, capture}: Awaited<ReturnType<typeof setup>>,
    host: string,
    importApp = vi.fn(async(): Promise<void> => {}),
    {ready = true, startPrivateUsernameInviteHandoff = async(): Promise<void> => {}} = {}
  ) {
    sessionStorage.setItem(CROSS_SERVER_PROFILE_CONTEXT_KEY, JSON.stringify({host, ready}));
    const {bootCrossServerProfileContext} = await import('../bootstrapCrossServerProfile');
    const showPanel = vi.fn(() => {
      const shell = document.createElement('main');
      document.body.append(shell);
      return {shell, card: shell};
    });
    await bootCrossServerProfileContext({
      showPanel,
      createButton: (label: string, onClick: () => void) => {
        const element = document.createElement('button');
        element.textContent = label;
        element.addEventListener('click', onClick);
        return element;
      },
      addError: (card: HTMLElement, message: string) => card.append(message),
      setServerSelectionPolicy: () => {},
      resolveServerProfile: mocks.resolveServerProfile,
      probeWebSocket: dependencies.probeWebSocket,
      setActiveContext: () => {},
      setConnectPolicy: () => {},
      setServerSelectionAction: () => {},
      createAppAction: () => undefined,
      startPrivateUsernameInviteHandoff,
      rejectPendingPrivateUsernameInviteHandoff: async() => {},
      importApp,
      startLinkedSelection: card.linked,
      standBy: card.standBy,
      openedLinkSinceStartup: () => false
    });
    return {importApp, showPanel, capture};
  }

  // the tab the sender of an invite opened, which waits for the invite until it has its server. After
  // `setup`: at this address the modules would take the invite as they load
  function awaitingInvite() {
    const opener = {postMessage: vi.fn()};
    window.name = 'teagram-v1-invite:00000000-0000-4000-8000-000000000000';
    Object.defineProperty(window, 'opener', {configurable: true, writable: true, value: opener});
    return opener;
  }

  // every promise callback queued runs before a timer does, however busy the machine. For what must
  // not happen; what must is waited for
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  afterEach(() => {
    window.name = '';
    delete (window as any).opener;
    window.opener = null;
  });

  // an account tab opened with an invite, blocked by an unlisted key. Its sender answers when asked
  async function blockedAccountTab(
    {card}: Awaited<ReturnType<typeof setup>>,
    importApp: () => Promise<unknown>,
    answering = () => {}
  ) {
    const opener = awaitingInvite();
    opener.postMessage.mockImplementation((message: {type: string, transferId: string}) => {
      if(message.type !== 'invite-secret-ready') return;
      answering();
      const event = new Event('message');
      Object.defineProperties(event, {
        origin: {value: window.location.origin},
        source: {value: opener},
        data: {value: {type: 'invite-secret', transferId: message.transferId, fragment: INVITE}}
      });
      window.dispatchEvent(event);
    });
    mocks.resolveServerProfile.mockRejectedValueOnce(new OwnServerKeyError('b'.repeat(64))).mockResolvedValue(profile(OWN));
    const {bootReservedInviteAccountProfile} = await import('../bootstrapPrivateUsernameInviteAccount');
    const handoff = await import('@helpers/privateUsernameInviteAccountHandoff');
    // loaded now: the handoff would otherwise load it inside a test's wait
    await import('@helpers/privateUsernameInviteHandoff');
    await bootReservedInviteAccountProfile({host: OWN, id: 'default', pin: profile(OWN).pin}, false, {
      pageHost: OWN,
      pinMatches: () => true,
      resolveServerProfile: mocks.resolveServerProfile,
      setServerSelectionPolicy: () => {},
      setActiveContext: () => {},
      setConnectPolicy: () => {},
      setServerSelectionAction: () => {},
      createAppAction: () => undefined,
      probeWebSocket: async() => true,
      showPanel: vi.fn(),
      addError: vi.fn(),
      showBlocked: card.blocked,
      releaseBlocked: card.standBy,
      startPrivateUsernameInviteHandoff: handoff.startPrivateUsernameInviteHandoff,
      rejectPendingPrivateUsernameInviteHandoff: handoff.rejectPendingPrivateUsernameInviteHandoff,
      importApp
    });
    expect(button('Try again')).toBeDefined();
    return opener;
  }

  it.each([
    ['while the tab is blocked', false],
    ['while the sender answers', true]
  ])('registers only the invite opened %s, not the one its sender still holds', async(_name, late) => {
    const newer = encodeFragmentLink({type: 5, secret: new Uint8Array(32).fill(0xcc)});
    const tab = await setup();
    let registered: string;
    const importApp = vi.fn(async() => {
      const invite = await import('@/pages/privateUsernameInvite');
      registered = invite.takePrivateUsernameV1InviteFragment();
    });
    const open = () => { tab.capture.capturePrivateUsernameInviteFragment(newer); };
    const opener = await blockedAccountTab(tab, importApp, late ? open : undefined);
    if(!late) open();

    press('Try again');

    await vi.waitFor(() => expect(importApp).toHaveBeenCalledOnce());
    // the app's modules load cold, which takes a busy machine longer than any fixed wait
    await importApp.mock.results[0].value;
    await vi.waitFor(() => expect(opener.postMessage).toHaveBeenCalledTimes(2));
    await flush();
    expect(registered).toBe(newer);
    expect(tab.capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    // a rejected invite has its sender close this tab
    expect(opener.postMessage.mock.calls.map(([message]) => message.type))
    .toEqual(['invite-secret-ready', 'invite-secret-received']);
    expect(window.name).toBe('');
  });

  it('says that the invite is to be opened again when the app\'s card fails after a passcode unlock', async() => {
    const tab = await setup();
    // the app is in and opens on its lock: no card of its own yet
    const importApp = vi.fn(async() => {
      const lock = document.createElement('div');
      lock.classList.add('passcode-lock-screen');
      document.body.append(lock);
    });
    const opener = await blockedAccountTab(tab, importApp);

    press('Try again');

    await vi.waitFor(() => expect(opener.postMessage.mock.lastCall[0].type).toBe('invite-secret-received'));
    await flush();
    // no field under the lock takes what is typed
    expect(root()).toBeNull();
    document.querySelector('.passcode-lock-screen').remove();

    // claimed once the card has seen the lock go
    await vi.waitFor(() => expect(window.dispatchEvent(new Event('teagram-auth-card-failed', {cancelable: true}))).toBe(false));

    expect(root().textContent).toContain('Teagram couldn\'t load. Try again, then open your invite link again.');
  });

  it('leaves the invite with its sender while "Try again" is offered for an unexpected key', async() => {
    const host = 'server.teagram.io';
    mocks.resolveServerProfile
    .mockRejectedValueOnce(new OwnServerKeyError('b'.repeat(64)))
    .mockRejectedValueOnce(new OwnServerKeyError('b'.repeat(64)))
    .mockResolvedValue(profile(host));
    const tab = await setup();
    const opener = awaitingInvite();

    await restoreTab(tab, host, undefined, {ready: false});
    await vi.waitFor(() => expect(root().textContent).toContain('doesn\'t match the one this page expects'));
    await flush();

    // told nothing, the sender neither closes this tab nor gives up on the invite
    expect(opener.postMessage).not.toHaveBeenCalled();
    expect(window.name).toContain('teagram-v1-invite:');

    press('Try again');
    // refused a second time, and offered again
    await vi.waitFor(() => expect(button('Try again')?.disabled).toBe(false));
    await flush();

    expect(mocks.resolveServerProfile).toHaveBeenCalledTimes(2);
    expect(opener.postMessage).not.toHaveBeenCalled();
    expect(tab.dependencies.probeWebSocket).not.toHaveBeenCalled();

    press('Try again');
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    await flush();

    expect(tab.dependencies.probeWebSocket).toHaveBeenCalledOnce();
    // the reloaded page asks for it
    expect(opener.postMessage).not.toHaveBeenCalled();
    expect(window.name).toContain('teagram-v1-invite:');
  });

  it('tells the sender once a retried check ends with nothing to retry', async() => {
    mocks.resolveServerProfile.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(profile(OTHER, 'first-use'));
    mocks.showBootDialog.mockResolvedValue(false);
    const tab = await setup();
    const opener = awaitingInvite();

    await restoreTab(tab, OTHER, undefined, {ready: false});
    await vi.waitFor(() => expect(button('Try again')).toBeDefined());
    await flush();
    expect(opener.postMessage).not.toHaveBeenCalled();

    press('Try again');

    await vi.waitFor(() => expect(opener.postMessage).toHaveBeenCalledOnce());
    expect(opener.postMessage.mock.calls[0][0].type).toBe('invite-secret-rejected');
    expect(button('Try again')).toBeUndefined();
  });

  it('blocks a restored tab on the first unexpected key of Teagram\'s server, until "Try again"', async() => {
    const host = 'server.teagram.io';
    mocks.resolveServerProfile.mockRejectedValueOnce(new OwnServerKeyError('b'.repeat(64))).mockResolvedValue(profile(host));
    const tab = await setup();

    const {importApp} = await restoreTab(tab, host);

    await vi.waitFor(() => expect(root().textContent).toContain('doesn\'t match the one this page expects'));
    await flush();
    expectNoOwnName();
    expect(mocks.resolveServerProfile).toHaveBeenCalledOnce();
    expect(tab.dependencies.probeWebSocket).not.toHaveBeenCalled();
    expect(importApp).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();

    press('Try again');

    // the listed key: the tab records its server and reloads into it
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(mocks.resolveServerProfile).toHaveBeenCalledTimes(2);
    expect(tab.dependencies.probeWebSocket).toHaveBeenCalledOnce();
  });

  it.each([
    ['with the invite it was handed', true, 'Teagram couldn\'t load. Try again, then open your invite link again.'],
    ['with no invite', false, 'Teagram couldn\'t load. Try again.']
  ])('says so on the card, and reloads only on request, when a restored tab\'s app does not load %s', async(_name, invited, line) => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OTHER));
    const tab = await setup();

    // as the bootstrap reports an app that did not load
    const failApp = vi.fn(async(): Promise<void> => { window.dispatchEvent(new Event('teagram-auth-card-failed')); });
    const {showPanel} = await restoreTab(tab, OTHER, failApp, {
      startPrivateUsernameInviteHandoff: async() => {
        if(invited) tab.capture.capturePrivateUsernameInviteFragment(INVITE);
      }
    });
    await vi.waitFor(() => expect(root().textContent).toContain(line));
    await flush();

    expect(showPanel).not.toHaveBeenCalled();
    expect(root().textContent).toContain(line);
    expect(root().textContent).toContain('Server: ' + OTHER);
    expect(reload).not.toHaveBeenCalled();
    expect(mocks.resolveServerProfile).toHaveBeenCalledOnce();
    expect(tab.dependencies.probeWebSocket).toHaveBeenCalledOnce();

    press('Try again');

    expect(reload).toHaveBeenCalledOnce();
  });
});

describe('the foot link while a saved server is being checked', () => {
  it('unlocks the address on the first press, and leads to Teagram\'s server only on the second', async() => {
    saveOther();
    let signal: AbortSignal;
    mocks.resolveServerProfile.mockImplementation((_host: string, _fetch: typeof fetch, _signal: AbortSignal) => {
      signal ||= _signal;
      return new Promise(() => {});
    });
    const {card} = await setup();
    void card.saved(OTHER, 0, OTHER);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalledOnce());
    expect(hostField().readOnly).toBe(true);
    expect(button('Use Teagram\'s server')).toBeUndefined();

    press('Use another server');

    expect(signal.aborted).toBe(true);
    expect(hostField().readOnly).toBe(false);
    expect(document.activeElement).toBe(hostField());
    expect([hostField().selectionStart, hostField().selectionEnd]).toEqual([0, OTHER.length]);
    expect(button('Checking…')).toBeUndefined();
    await card.linksRead();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.resolveServerProfile).toHaveBeenCalledOnce();

    press('Use Teagram\'s server');

    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalledTimes(2));
    expect(mocks.resolveServerProfile.mock.calls[1][0]).toBe(OWN);
  });
});

// the app's card, which records the name it starts with and what is sent from it
function appCard(dependencies: Awaited<ReturnType<typeof setup>>['dependencies']) {
  const sent = vi.fn();
  const field = document.createElement('input');
  dependencies.startApp.mockImplementation(async() => {
    const app = document.createElement('main');
    app.id = 'auth-pages';
    field.setAttribute('aria-label', 'Username');
    field.addEventListener('keydown', (event) => event.key === 'Enter' && sent(field.value));
    app.append(field);
    document.body.append(app);
  });
  return {sent, field};
}

describe('a name edited before "Try again"', () => {
  it('stays a draft on the server field', async() => {
    mocks.resolveServerProfile.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(profile(OTHER));
    const {card} = await setup();
    await card.change();
    type(hostField(), OTHER);
    type(username(), 'Alice_123');
    press('Next');
    await vi.waitFor(() => expect(button('Try again')).toBeDefined());
    type(username(), 'Bobby_123');

    press('Try again');

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(takeUsernameToSubmit(OTHER)).toBe('');
    expect(takeUsernameDraft(OTHER)).toBe('Bobby_123');
  });

  it.each([
    ['stays a draft', 'Bobby_123', 0],
    ['is sent once when it was not edited', 'Alice_123', 1]
  ])('%s on the card of Teagram\'s server', async(_name, name, sends) => {
    let fail: () => void;
    mocks.resolveServerProfile.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      fail = () => reject(new Error('offline'));
    })).mockResolvedValue(profile(OWN));
    const {card, dependencies} = await setup();
    const {sent, field} = appCard(dependencies);
    void card.own(OWN);
    await vi.waitFor(() => expect(fail).toBeDefined());
    type(username(), 'Alice_123');
    press('Next');
    fail();
    await vi.waitFor(() => expect(button('Try again')).toBeDefined());
    type(username(), name);

    press('Try again');

    await vi.waitFor(() => expect(field.value).toBe(name));
    expect(sent).toHaveBeenCalledTimes(sends);
  });

  it('stays a draft after the app failed to load', async() => {
    let answer: () => void;
    mocks.resolveServerProfile.mockImplementation(() => new Promise((resolve) => answer = () => resolve(profile(OWN))));
    const {card, dependencies} = await setup();
    dependencies.startApp.mockRejectedValue(new TypeError('chunk'));
    const connecting = card.own(OWN);
    await vi.waitFor(() => expect(answer).toBeDefined());
    type(username(), 'Alice_123');
    press('Next');
    answer();
    await connecting;
    type(username(), 'Bobby_123');

    press('Try again');

    expect(reload).toHaveBeenCalledOnce();
    expect(takeUsernameToSubmit(OWN)).toBe('');
    expect(takeUsernameDraft(OWN)).toBe('Bobby_123');
  });
});

describe('the username on the server field', () => {
  it('is not sent when "Next" was pressed with an empty field', async() => {
    const discovery = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValue(discovery.promise);
    const {card} = await setup();
    await card.change();
    type(hostField(), OTHER);
    press('Next');
    expect(username().readOnly).toBe(false);
    type(username(), 'Alice_123');

    discovery.resolve(profile(OTHER));

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(takeUsernameToSubmit(OTHER)).toBe('');
    expect(takeUsernameDraft(OTHER)).toBe('Alice_123');
  });

  it('is the one "Next" sent, and stays read-only while the server is checked', async() => {
    const discovery = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValue(discovery.promise);
    const {card} = await setup();
    await card.change();
    type(hostField(), OTHER);
    type(username(), 'Alice_123');

    press('Next');
    expect(username().readOnly).toBe(true);
    discovery.resolve(profile(OTHER));

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(takeUsernameToSubmit(OTHER)).toBe('Alice_123');
  });
});

describe('a saved server that did not answer at first', () => {
  async function failedSaved() {
    saveOther();
    mocks.resolveServerProfile.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(profile(OTHER));
    const context = await setup();
    await context.card.saved(OTHER, 0);
    type(username(), 'Alice_123');
    return context;
  }

  it('keeps the name as a draft until "Next" after "Try again"', async() => {
    const {dependencies} = await failedSaved();
    const {sent, field} = appCard(dependencies);

    press('Try again');

    await vi.waitFor(() => expect(field.value).toBe('Alice_123'));
    expect(sent).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBeNull();
  });

  it('sends once the name "Next" was pressed with, after "Try again"', async() => {
    mocks.resolveServerProfile.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(profile(OTHER));
    const {card} = await setup();
    await card.change();
    type(hostField(), OTHER);
    type(username(), 'Alice_123');
    press('Next');
    await vi.waitFor(() => expect(button('Try again')).toBeDefined());

    press('Try again');

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(takeUsernameToSubmit(OTHER)).toBe('Alice_123');
    expect(takeUsernameToSubmit(OTHER)).toBe('');
  });

  it('keeps "Create account"', async() => {
    const {dependencies} = await failedSaved();

    press('Create account');

    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBe(OTHER);
  });

  it('says so and can be retried when the server cannot be stored', async() => {
    const {dependencies} = await failedSaved();
    mocks.storeSavedServerTarget.mockImplementationOnce(() => { throw new DOMException('full', 'QuotaExceededError'); });

    press('Try again');

    await vi.waitFor(() => expect(root().textContent).toContain('Could not save this server'));
    expect(dependencies.startApp).not.toHaveBeenCalled();
    press('Try again');
    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());
  });
});

describe('a link without a host opened before the app is there', () => {
  it('drops a check of another server and connects to Teagram\'s with the link kept', async() => {
    const other = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockImplementation((host: string) => host === OWN ? Promise.resolve(profile(OWN)) : other.promise);
    const {card, dependencies, capture} = await setup();
    await card.change();
    type(hostField(), OTHER);
    type(username(), 'Alice_123');
    press('Next');

    capture.capturePrivateUsernameInviteFragment(INVITE);
    other.resolve(profile(OTHER, 'first-use'));

    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());
    expect(dependencies.startApp).toHaveBeenCalledWith(OWN, 'default', expect.anything());
    expect(mocks.showBootDialog).not.toHaveBeenCalled();
    expect(username().value).toBe('');
    expect(dependencies.dropWaitingLink).toHaveBeenCalledTimes(1);
    expect(capture.getCapturedPrivateUsernameInvite()).toBe(INVITE);
  });

  it('takes back a "Next" that waits for Teagram\'s server', async() => {
    const own = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValue(own.promise);
    const {card, capture} = await setup();
    const connecting = card.own(OWN);
    await vi.waitFor(() => expect(root()).not.toBeNull());
    type(username(), 'Alice_123');
    press('Next');

    capture.capturePrivateUsernameInviteFragment(INVITE);

    expect(username().value).toBe('');
    expect(username().readOnly).toBe(false);
    own.resolve(profile(OWN));
    await connecting;
  });

  it('is refused on the card while another server is saved', async() => {
    saveOther();
    mocks.resolveServerProfile.mockRejectedValue(new Error('offline'));
    const {card, dependencies, capture} = await setup();
    dependencies.dropWaitingLink.mockImplementation(async() => {
      capture.getCapturedPrivateUsernameInvite(true);
      sessionStorage.setItem('teagram.server-link-refused.v1', JSON.stringify({key: 'Teagram.Server.LinkRefused', host: OTHER}));
    });
    await card.saved(OTHER, 0);

    capture.capturePrivateUsernameInviteFragment(INVITE);

    await vi.waitFor(() => expect(root().textContent).toContain('This link is for Teagram\'s server'));
    expect(dependencies.dropWaitingLink).toHaveBeenCalledWith(OTHER, false);
    expect(hostField().value).toBe(OTHER);
  });
});

describe('a link that names web.teagram.io, opened while another server is checked', () => {
  const NAMED = chatLink(OWN);

  async function switching() {
    const other = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockImplementation((host: string) => host === OWN ? Promise.resolve(profile(OWN)) : other.promise);
    const context = await setup();
    await context.card.change();
    type(hostField(), OTHER);
    press('Next');
    return {...context, other};
  }

  async function expectOwn(dependencies: Awaited<ReturnType<typeof setup>>['dependencies']) {
    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledWith(OWN, 'default', expect.anything()));
    expect(dependencies.startApp).toHaveBeenCalledOnce();
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(OWN);
    expect(reload).not.toHaveBeenCalled();
  }

  it('cancels the switch', async() => {
    const {dependencies, other} = await switching();

    openInAddressBar(NAMED);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalledWith(OWN, expect.anything(), expect.anything(), expect.anything()));
    other.resolve(profile(OTHER));

    await expectOwn(dependencies);
  });

  it('cancels the switch when the other server answers before the link is read', async() => {
    const {dependencies, other} = await switching();

    openInAddressBar(NAMED);
    other.resolve(profile(OTHER));

    await expectOwn(dependencies);
  });
});

describe('a link for a third server, opened while another server is being selected', () => {
  const THIRD = chatLink('third.example');

  async function switching(pinState: 'match' | 'first-use' = 'first-use') {
    const other = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValue(other.promise);
    const context = await setup();
    await context.card.change();
    type(hostField(), OTHER);
    type(username(), 'Alice_123');
    press('Next');
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    return {...context, answer: () => other.resolve(profile(OTHER, pinState))};
  }

  function expectSelectionOver(dependencies: Awaited<ReturnType<typeof setup>>['dependencies']) {
    expect(mocks.writeServerPin).not.toHaveBeenCalled();
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBeNull();
    expect(dependencies.startApp).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(username().value).toBe('Alice_123');
    expect(username().readOnly).toBe(false);
    expect(hostField().value).toBe(OTHER);
    expect(button('Next').disabled).toBe(false);
  }

  it('ends the selection and routes the link', async() => {
    const {dependencies, answer} = await switching();

    openInAddressBar(THIRD);
    answer();

    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledWith(THIRD));
    expect(mocks.showBootDialog).not.toHaveBeenCalled();
    expect(dependencies.probeWebSocket).not.toHaveBeenCalled();
    expectSelectionOver(dependencies);
  });

  it('does the same for an invite', async() => {
    const {dependencies, capture, answer} = await switching();
    const invite = inviteLink('third.example');

    expect(capture.capturePrivateUsernameInviteFragment(invite)).toBe(true);
    answer();

    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledWith(invite));
    expectSelectionOver(dependencies);
    expect(capture.getCapturedPrivateUsernameInvite()).toBe(invite);
  });

  it('writes nothing when it arrives as the choice is about to be saved', async() => {
    queueLocks();
    const holder = later<void>();
    void navigator.locks.request('teagram.server-choice.v1', () => holder.promise);
    const {dependencies, answer} = await switching('match');
    answer();
    await vi.waitFor(() => expect(navigator.locks.request).toHaveBeenCalledTimes(2));

    openInAddressBar(THIRD);
    holder.resolve();

    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledWith(THIRD));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expectSelectionOver(dependencies);
  });

  it.each([
    ['for a third server, and the address is cleared', THIRD, ''],
    ['for a third server, and a chat is opened', THIRD, '#@someone'],
    ['for Teagram\'s server, and the address is cleared', chatLink(OWN), '']
  ])('goes on when a link %s before the link is read', async(_name, opened, then) => {
    const {dependencies, answer} = await switching('match');

    openInAddressBar(opened);
    openInAddressBar(then);
    answer();

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(OTHER);
    expect(dependencies.routeLink).not.toHaveBeenCalled();
    expect(dependencies.startApp).not.toHaveBeenCalled();
  });

  it('leaves the selection of the server the link names', async() => {
    const {dependencies, answer} = await switching('match');

    openInAddressBar(chatLink(OTHER));
    answer();

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(dependencies.routeLink).not.toHaveBeenCalled();
  });

  it('asks about an invite for the server it names before a reload would lose it', async() => {
    const {dependencies, capture, answer} = await switching('match');
    const invite = inviteLink(OTHER);

    capture.capturePrivateUsernameInviteFragment(invite);
    answer();

    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledWith(invite));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expectSelectionOver(dependencies);
    expect(capture.getCapturedPrivateUsernameInvite()).toBe(invite);
  });

  it.each([
    ['an invite', (capture: typeof import('@helpers/capturePrivateUsernameInvite')) => { capture.capturePrivateUsernameInviteFragment(inviteLink('third.example')); }],
    ['a chat link', () => openInAddressBar(THIRD)]
  ])('stops the check of the saved server for %s, asks once, and checks again when answered', async(_name, open) => {
    saveOther();
    const first = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValueOnce(first.promise).mockRejectedValue(new Error('offline'));
    const {card, dependencies, capture} = await setup();
    const question = later<boolean>();
    dependencies.routeLink.mockReturnValue(question.promise);
    const checking = card.saved(OTHER, 0, OTHER);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());

    open(capture);

    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledOnce());
    first.reject(new Error('offline'));
    await checking;
    (location as any).hash = '';
    question.resolve(false);

    // the server is still offline, and the card says so
    await vi.waitFor(() => expect(button('Try again')).toBeDefined());
    expect(mocks.resolveServerProfile).toHaveBeenCalledTimes(2);
    expect(dependencies.routeLink).toHaveBeenCalledOnce();
    expect(dependencies.startApp).not.toHaveBeenCalled();
  });
});

describe('a link for a third server, opened while the saved server\'s app loads', () => {
  it.each([
    ['an invite', (capture: typeof import('@helpers/capturePrivateUsernameInvite')) => { capture.capturePrivateUsernameInviteFragment(inviteLink('third.example')); }],
    ['a chat link', () => openInAddressBar(chatLink('third.example'))]
  ])('asks once about %s, loads the app once and does not send the name', async(_name, open) => {
    saveOther();
    mocks.resolveServerProfile.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(profile(OTHER));
    const {card, dependencies, capture} = await setup();
    dependencies.routeLink.mockReturnValue(new Promise(() => {}));
    const field = document.createElement('input');
    field.setAttribute('aria-label', 'Username');
    const sent = vi.fn();
    field.addEventListener('keydown', sent);
    const load = later<void>();
    dependencies.startApp.mockImplementation(async() => {
      await load.promise;
      const app = document.createElement('div');
      app.id = 'auth-pages';
      app.append(field);
      document.body.append(app);
    });
    await card.saved(OTHER, 0, OTHER);
    // an edit of the server brings "Next" back in place of "Try again"
    type(hostField(), OTHER);
    type(username(), 'Alice_123');
    press('Next');
    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());

    open(capture);
    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledOnce());
    load.resolve();

    await vi.waitFor(() => expect(field.value).toBe('Alice_123'));
    expect(sent).not.toHaveBeenCalled();
    expect(dependencies.startApp).toHaveBeenCalledOnce();
    expect(dependencies.routeLink).toHaveBeenCalledOnce();
  });
});

describe('a third server\'s link dismissed while a server of Teagram\'s is being connected', () => {
  it.each([
    [OWN, 'server.teagram.io'],
    ['server.teagram.io', OWN],
    [OTHER, OWN]
  ])('goes back to %s without the name typed for %s', async(saved, typed) => {
    localStorage.setItem(SERVER_CHOICE_KEY, saved);
    mocks.resolveServerProfile.mockReturnValueOnce(new Promise(() => {}))
    .mockImplementation(async(host: string) => profile(host));
    const {card, dependencies} = await setup();
    const question = later<boolean>();
    dependencies.routeLink.mockReturnValue(question.promise);
    await card.change(saved);
    type(hostField(), typed);
    type(username(), 'Alice_123');
    press('Next');
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalledOnce());

    openInAddressBar(chatLink('third.example'));
    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalled());
    expect(username().value).toBe('');
    (location as any).hash = '';
    question.resolve(false);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(username().value).toBe('');
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(saved);
  });
});

describe('a link newer than an invite, opened after the app loaded and before its card', () => {
  async function loading(atStartup: (capture: typeof import('@helpers/capturePrivateUsernameInvite')) => void) {
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const context = await setup(atStartup);
    let invites: typeof import('@/pages/privateUsernameInvite');
    context.dependencies.startApp.mockImplementation(async() => {
      invites = await import('@/pages/privateUsernameInvite');
    });
    await context.card.own(OWN);
    expect(context.dependencies.startApp).toHaveBeenCalledOnce();
    return {...context, invites};
  }

  it.each([
    ['a chat link', chatLink()],
    ['a chat link that names web.teagram.io', chatLink(OWN)]
  ])('leaves the app no invite after %s', async(_name, link) => {
    const {capture, invites} = await loading((capture) => capture.capturePrivateUsernameInviteFragment(INVITE));

    openInAddressBar(link);

    await vi.waitFor(() => expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined());
    expect(invites.takePrivateUsernameV1InviteFragment()).toBeUndefined();
  });

  it('leaves the app no invite after a chat link the app intercepts, which fires `popstate` alone', async() => {
    const {capture, invites} = await loading((capture) => capture.capturePrivateUsernameInviteFragment(INVITE));

    (location as any).hash = chatLink();
    window.dispatchEvent(new PopStateEvent('popstate'));

    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(invites.takePrivateUsernameV1InviteFragment()).toBeUndefined();
  });

  it('leaves the app no first invite once one for another server replaced it and was dismissed', async() => {
    const {capture, invites, dependencies} = await loading((capture) => capture.capturePrivateUsernameInviteFragment(INVITE));
    const other = inviteLink('third.example');

    capture.capturePrivateUsernameInviteFragment(other);
    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledWith(other));
    // "Cancel" on the prompt drops that invite
    (window as any).__TEAGRAM_CLEAR_CAPTURED_PRIVATE_USERNAME_INVITE__(other);
    (window as any).__TEAGRAM_CLEAR_PRIVATE_USERNAME_INVITE__(other);

    expect(invites.takePrivateUsernameV1InviteFragment()).toBeUndefined();
  });

  it('keeps a newer invite held when the app takes the one it had put back', async() => {
    const {capture, invites} = await loading(() => {});
    const other = inviteLink('third.example');
    capture.capturePrivateUsernameInviteFragment(other);
    invites.restorePrivateUsernameV1InviteFragment(INVITE);

    expect(invites.takePrivateUsernameV1InviteFragment()).toBe(INVITE);
    expect(capture.getCapturedPrivateUsernameInvite()).toBe(other);
  });

  it('leaves the app no invite of the older form either', async() => {
    const secret = 'ab'.repeat(32);
    Object.assign(location, {hash: '#' + secret, href: 'https://web.teagram.io/#' + secret});
    const replaced = vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    const {invites} = await loading(() => {
      (location as any).hash = '';
      replaced.mockRestore();
    });

    openInAddressBar(chatLink());

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(invites.takePrivateUsernameInviteSecretFromFragment()).toBeUndefined();
  });
});

describe('a first connect to Teagram\'s server that fails for a reason of the browser or the build', () => {
  const broken = () => { throw new Error('broken'); };

  it.each([
    ['the workers can\'t be reset', (dependencies: any) => {
      // a profile of another server was active, so its worker is dropped first
      localStorage.setItem(ACTIVE_SERVER_ID_KEY, ID);
      dependencies.unregisterServiceWorkers.mockImplementation(async() => broken());
    }],
    ['the choice can\'t be written', () => { mocks.storeSavedServerTarget.mockImplementation(broken); }]
  ])('says that nothing could be saved when %s', async(_name, breaks) => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const {card, dependencies} = await setup();
    breaks(dependencies);

    await card.own(OWN);

    expect(root().textContent).toContain('Could not save this server in this browser.');
    expect(root().textContent).not.toContain('Could not connect to Teagram');
    expect(button('Try again')).toBeDefined();
    expect(dependencies.startApp).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith('Could not save server choice', expect.any(Error));
  });

  it('says that Teagram could not load when the build lists no key', async() => {
    mocks.resolveServerProfile.mockRejectedValue(new OwnServerKeyListError());
    const {card} = await setup();

    await card.own(OWN);

    expect(root().textContent).toContain('Teagram couldn\'t load. Try again.');
    expect(root().textContent).not.toContain('identity of Teagram');
  });
});

describe('a server another tab saves during the first connection', () => {
  it.each([
    ['an invite', (capture: typeof import('@helpers/capturePrivateUsernameInvite')) => { capture.capturePrivateUsernameInviteFragment(INVITE); }],
    ['a chat link', () => openInAddressBar(chatLink())]
  ])('is followed for %s without a host, with its worker left alone', async(_name, open) => {
    mocks.resolveServerProfile.mockReturnValue(new Promise(() => {}));
    const {card, dependencies, capture} = await setup();
    const {dropWaitingLink} = await import('@helpers/refusedServerLink');
    dependencies.dropWaitingLink.mockImplementation(dropWaitingLink as () => Promise<void>);
    // the stubbed location has no address to rewrite
    vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    void card.own(OWN);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    saveOther();

    open(capture);

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(OTHER);
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(JSON.parse(sessionStorage.getItem('teagram.server-link-refused.v1'))).toEqual({key: 'Teagram.Server.LinkRefused', host: OTHER});
    expect(dependencies.unregisterServiceWorkers).not.toHaveBeenCalled();
    expect(mocks.resolveServerProfile).toHaveBeenCalledOnce();
    expect(hostField().closest('[hidden]')).not.toBeNull();
  });
});

describe('a server another tab saves during a first connection that then fails', () => {
  it.each([
    ['discovery', () => mocks.resolveServerProfile.mockImplementation(async() => {
      saveOther();
      throw new Error('offline');
    })],
    ['the socket probe', (dependencies: Awaited<ReturnType<typeof setup>>['dependencies']) => {
      mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
      dependencies.probeWebSocket.mockImplementation(async() => {
        saveOther();
        return false;
      });
    }]
  ])('is followed without the waiting invite when %s fails', async(_name, fail) => {
    const {card, dependencies, capture} = await setup((capture) => { capture.capturePrivateUsernameInviteFragment(INVITE); });
    fail(dependencies);

    await card.own(OWN, {baseline: ''});

    expect(dependencies.dropWaitingLink).toHaveBeenCalledWith(OTHER);
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(reload).toHaveBeenCalledOnce();
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(OTHER);
    expect(button('Try again')).toBeUndefined();
  });
});

describe('a link for a third server, after another tab saved a server during the first connection', () => {
  const third = inviteLink('third.example');
  const links = [
    ['a chat link', () => openInAddressBar(chatLink('third.example'))],
    ['an invite', (capture: typeof import('@helpers/capturePrivateUsernameInvite')) => { capture.capturePrivateUsernameInviteFragment(third); }]
  ] as const;

  async function connecting(route?: (dependencies: Awaited<ReturnType<typeof setup>>['dependencies']) => void, elsewhere = saveOther) {
    // the first connection is still being made when the link arrives
    mocks.resolveServerProfile.mockReturnValueOnce(new Promise(() => {})).mockImplementation(async(host: string) => profile(host));
    const context = await setup();
    route?.(context.dependencies);
    void context.card.own(OWN);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    elsewhere();
    return context;
  }

  async function expectSavedConnected({dependencies, capture}: Awaited<ReturnType<typeof setup>>) {
    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledExactlyOnceWith(OTHER, ID, expect.anything()));
    // in this document, which an invite's handoff needs
    expect(reload).not.toHaveBeenCalled();
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(OTHER);
    expect(dependencies.unregisterServiceWorkers).not.toHaveBeenCalled();
    // the saved server's app gets nothing of a link that was for another
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
  }

  it.each(links)('connects the saved server once the prompt for %s is dismissed, not before', async(_name, open) => {
    const question = later<boolean>();
    const context = await connecting((dependencies) => dependencies.routeLink.mockReturnValue(question.promise));
    open(context.capture);
    await vi.waitFor(() => expect(context.dependencies.routeLink).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(context.dependencies.startApp).not.toHaveBeenCalled();

    // as the router does it: the link leaves the address and memory
    (location as any).hash = '';
    context.capture.clearCapturedPrivateUsernameInvite(third);
    question.resolve(false);

    await expectSavedConnected(context);
  });

  it.each(links)('connects the saved server when the router drops %s it cannot open', async(_name, open) => {
    const context = await connecting((dependencies) => dependencies.routeLink.mockRejectedValue(new Error('chunk')));
    // dropping it takes it out of the address too
    const {dropWaitingLink} = context.dependencies;
    const drop = dropWaitingLink.getMockImplementation();
    dropWaitingLink.mockImplementation(async() => {
      (location as any).hash = '';
      await drop();
    });

    open(context.capture);

    await expectSavedConnected(context);
  });

  // the real router on a panel whose "Confirm and open" the test presses
  async function realRouter(linksRead?: () => Promise<unknown>) {
    const transfer = later<boolean>();
    const transferTo = vi.fn(() => transfer.promise);
    vi.doMock('@helpers/privateUsernameInviteHandoff', async(importOriginal) => ({
      ...await importOriginal<typeof import('@helpers/privateUsernameInviteHandoff')>(),
      preparePrivateUsernameInviteAccountHandoff: () => ({transferTo, cancel: () => {}})
    }));
    const target = {sessionStorage, location: {replace: vi.fn()}, close: vi.fn(), opener: {}};
    vi.spyOn(window, 'open').mockReturnValue(target as any);
    // the router clears a copy of this tab's storage in the new one
    vi.spyOn(sessionStorage, 'clear').mockImplementation(() => {});
    // the stubbed location does not follow the address
    vi.spyOn(history, 'replaceState').mockImplementation(() => { (location as any).hash = ''; });
    (location as any).href = 'https://web.teagram.io/';
    const press: Record<string, () => void> = {};
    const {createBootCrossServerRouter} = await import('@lib/crossServerFragmentBoot');
    const showPanel = vi.fn(() => ({shell: document.createElement('div'), card: document.createElement('div')}));
    const router = createBootCrossServerRouter(OWN, {
      showPanel,
      createButton: (label, onClick) => {
        press[label] = onClick;
        return document.createElement('button');
      },
      addError: () => {}
    }, linksRead);
    vi.doUnmock('@helpers/privateUsernameInviteHandoff');
    return {router, press, showPanel, target, transfer, transferTo};
  }

  async function confirming(
    open: (capture: typeof import('@helpers/capturePrivateUsernameInvite')) => void,
    elsewhere?: () => void,
    start = () => connecting(undefined, elsewhere)
  ) {
    const context = await start();
    const routed = await realRouter(() => context.card.linksRead());
    context.dependencies.routeLink.mockImplementation((fragment) => routed.router.route(fragment, true));
    context.dependencies.inviteHandedOver.mockImplementation(() => routed.router.handedOver());
    open(context.capture);
    // the router hears an address change by itself: its prompt can be up before the card has read the link
    await vi.waitFor(() => expect(routed.press['Confirm and open']).toBeDefined());
    routed.press['Confirm and open']();
    return {...context, ...routed};
  }

  // the runtime id the app's invite reader takes a `#~Z` invite for
  function onCustomServer() {
    (globalThis as any).__TEAGRAM_ACTIVE_SERVER_ID__ = ID;
    return () => { delete (globalThis as any).__TEAGRAM_ACTIVE_SERVER_ID__; };
  }

  // what the saved server's app reads of an invite as it loads, once `load` lets it
  function reading(dependencies: Awaited<ReturnType<typeof setup>>['dependencies'], load = Promise.resolve()) {
    const read = later<string>();
    dependencies.startApp.mockImplementation(async() => {
      await load;
      const invites = await import('@/pages/privateUsernameInvite');
      read.resolve(invites.takePrivateUsernameV1InviteFragment());
    });
    return read.promise;
  }

  it('keeps an invite asked about while the saved server\'s app loads from that app', async() => {
    const leave = onCustomServer();
    saveOther();
    mocks.resolveServerProfile.mockImplementation(async(host: string) => profile(host));
    const {card, dependencies, capture} = await setup();
    const load = later<void>();
    const read = reading(dependencies, load.promise);
    dependencies.routeLink.mockReturnValue(new Promise(() => {}));
    void card.saved(OTHER, 0, OTHER);
    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());

    capture.capturePrivateUsernameInviteFragment(third);
    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledWith(third));
    load.resolve();

    await expect(read).resolves.toBeUndefined();
    // still held for the server it is on its way to
    expect(capture.getCapturedPrivateUsernameInvite()).toBe(third);
    leave();
  });

  // the sign-in card as it takes an invite: at mount, and from then on as one is announced.
  // `listen` is when the app's modules are there, `mount` when its card replaces the one on screen
  function signingIn(dependencies: Awaited<ReturnType<typeof setup>>['dependencies']) {
    const taken: string[] = [];
    const listen = later<void>();
    const mount = later<void>();
    const mounted = later<void>();
    dependencies.startApp.mockImplementation(async() => {
      await listen.promise;
      const invites = await import('@/pages/privateUsernameInvite');
      invites.subscribeToPrivateUsernameV1InviteFragment((fragment) => {
        taken.push(invites.takePrivateUsernameV1InviteFragment() || fragment);
      });
      await mount.promise;
      const invite = invites.takePrivateUsernameV1InviteFragment();
      if(invite) taken.push(invite);
      const app = document.createElement('main');
      app.id = 'auth-pages';
      app.innerHTML = '<input aria-label="Username">';
      document.body.append(app);
      mounted.resolve();
    });
    return {taken, listen: () => listen.resolve(), mount: () => mount.resolve(), mounted: mounted.promise};
  }

  async function loadingApp(saved: string) {
    if(saved === OTHER) saveOther();
    mocks.resolveServerProfile.mockImplementation(async(host: string) => profile(host));
    // the decoder does not say which server an invite names until `decode`, and no other link's at all
    const decoder = later<void>();
    vi.doMock('@helpers/refusedServerLink', async(importOriginal) => {
      const actual = await importOriginal<typeof import('@helpers/refusedServerLink')>();
      const {V1_INVITE_PREFIX} = await import('@helpers/capturePrivateUsernameInvite');
      const held = (fragment: string) => V1_INVITE_PREFIX.test(fragment) ? decoder.promise : new Promise<void>(() => {});
      return {...actual, readLinkHost: (fragment: string) => held(fragment).then(() => actual.readLinkHost(fragment))};
    });
    const context = await setup();
    vi.doUnmock('@helpers/refusedServerLink');
    const app = signingIn(context.dependencies);
    context.dependencies.routeLink.mockReturnValue(new Promise(() => {}));
    void (saved === OTHER ? context.card.saved(OTHER, 0, OTHER) : context.card.own(OWN));
    await vi.waitFor(() => expect(context.dependencies.startApp).toHaveBeenCalledOnce());
    return {...context, app, decode: () => decoder.resolve()};
  }

  it.each([
    ['the saved server\'s app, loaded after it arrived', OTHER, false],
    ['the saved server\'s app, already listening', OTHER, true],
    ['the app on Teagram\'s server, loaded after it arrived', OWN, false]
  ])('keeps an invite whose server is still being read from %s', async(_name, saved, listening) => {
    const leave = saved === OTHER ? onCustomServer() : () => {};
    const {app, capture, dependencies, decode} = await loadingApp(saved);
    if(listening) {
      app.listen();
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    capture.capturePrivateUsernameInviteFragment(third);
    app.listen();
    app.mount();
    await app.mounted;

    expect(app.taken).toEqual([]);
    expect(capture.getCapturedPrivateUsernameInvite()).toBe(third);

    decode();

    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledWith(third));
    expect(app.taken).toEqual([]);
    expect(capture.getCapturedPrivateUsernameInvite()).toBe(third);
    leave();
  });

  it.each([
    ['a chat link naming a server, with the app on screen', chatLink('fourth.example'), true],
    ['a chat link naming a server, with the app still loading', chatLink('fourth.example'), false],
    ['a chat link without a host, with the app on screen', chatLink(), true]
  ])('gives no app an invite replaced while it was read by %s', async(_name, newer, mounted) => {
    const leave = onCustomServer();
    const {app, capture, dependencies, decode} = await loadingApp(OTHER);
    const invite = inviteLink(OTHER);
    capture.capturePrivateUsernameInviteFragment(invite);
    app.listen();
    if(mounted) {
      app.mount();
      await app.mounted;
    } else {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    openInAddressBar(newer);
    decode();
    await new Promise((resolve) => setTimeout(resolve, 20));
    app.mount();
    await app.mounted;

    // the read loads its decoder, which on a busy machine ends after the app is in
    await vi.waitFor(() => expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined());
    expect(app.taken).toEqual([]);
    expect(dependencies.routeLink).not.toHaveBeenCalledWith(invite);
    leave();
  });

  it.each([
    ['Teagram\'s server', OWN, INVITE, false],
    ['the saved server', OTHER, inviteLink(OTHER), false],
    ['the saved server, after a navigation the app intercepts', OTHER, inviteLink(OTHER), true]
  ])('gives the form of %s no older invite while a newer link naming web.teagram.io is read', async(_name, saved, invite, intercepted) => {
    const leave = saved === OTHER ? onCustomServer() : () => {};
    const {app, capture, card, decode} = await loadingApp(saved);
    capture.capturePrivateUsernameInviteFragment(invite);
    decode();
    await card.linksRead();
    expect(capture.getCapturedPrivateUsernameInvite()).toBe(invite);

    // its server is never read here
    if(intercepted) {
      (location as any).hash = chatLink(OWN);
      window.dispatchEvent(new PopStateEvent('popstate'));
    } else {
      openInAddressBar(chatLink(OWN));
    }
    app.listen();
    app.mount();
    await app.mounted;

    expect(app.taken).toEqual([]);
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    leave();
  });

  it('hands the saved server\'s app its own invite once the server it names is read', async() => {
    const leave = onCustomServer();
    const {app, capture, dependencies, decode} = await loadingApp(OTHER);
    const invite = inviteLink(OTHER);

    capture.capturePrivateUsernameInviteFragment(invite);
    app.listen();
    app.mount();
    await app.mounted;
    expect(app.taken).toEqual([]);
    decode();

    await vi.waitFor(() => expect(app.taken).toEqual([invite]));
    expect(dependencies.routeLink).not.toHaveBeenCalled();
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    leave();
  });

  it.each([
    ['before the app listens', false],
    ['with the app listening', true]
  ])('refuses on the saved server an invite naming Teagram\'s that arrived %s and was read once it was on screen', async(_name, listening) => {
    const leave = onCustomServer();
    const {app, capture, dependencies, decode} = await loadingApp(OTHER);
    await withRealDrop(dependencies);
    const {getRefusedServerLink} = await import('@helpers/refusedServerLink');
    const invite = inviteLink(OWN);
    if(listening) {
      app.listen();
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    capture.capturePrivateUsernameInviteFragment(invite);
    app.listen();
    app.mount();
    await app.mounted;
    decode();

    await vi.waitFor(() => expect(getRefusedServerLink(OTHER)).toBe('Teagram.Server.LinkRefused'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(app.taken).toEqual([]);
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    const invites = await import('@/pages/privateUsernameInvite');
    expect(invites.takePrivateUsernameV1InviteFragment()).toBeUndefined();
    leave();
  });

  it('drops and tells an invite the router fails on after the app has taken over', async() => {
    const leave = onCustomServer();
    const {app, capture, dependencies, decode} = await loadingApp(OTHER);
    dependencies.routeLink.mockRejectedValue(new TypeError('chunk'));

    capture.capturePrivateUsernameInviteFragment(third);
    app.listen();
    app.mount();
    await app.mounted;
    decode();

    await vi.waitFor(() => expect(dependencies.dropWaitingLink).toHaveBeenCalledWith(OTHER, true, third));
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(app.taken).toEqual([]);
    leave();
  });

  it('keeps an invite confirmed before the card was made from the app that card loads', async() => {
    const leave = onCustomServer();
    saveOther();
    mocks.resolveServerProfile.mockImplementation(async(host: string) => profile(host));
    const {card, dependencies, capture} = await setup((capture) => capture.capturePrivateUsernameInviteFragment(third));
    const read = reading(dependencies);
    const {router, press, transferTo} = await realRouter();
    void router.route(third, true);
    await vi.waitFor(() => expect(press['Confirm and open']).toBeDefined());
    press['Confirm and open']();
    await vi.waitFor(() => expect(transferTo).toHaveBeenCalledOnce());

    await card.saved(OTHER, 0, OTHER);

    await expect(read).resolves.toBeUndefined();
    expect(capture.getCapturedPrivateUsernameInvite()).toBe(third);
    leave();
  });

  // the card's read of a link, held until the test lets it go
  function slowRead() {
    const read = later<void>();
    vi.doMock('@helpers/refusedServerLink', async(importOriginal) => {
      const actual = await importOriginal<typeof import('@helpers/refusedServerLink')>();
      return {...actual, readLinkHost: async(fragment: string) => {
        await read.promise;
        return actual.readLinkHost(fragment);
      }};
    });
    return () => read.resolve();
  }

  it('connects the saved server once a chat link is opened in its own tab', async() => {
    const context = await confirming(links[0][1]);

    await expectSavedConnected(context);
    expect(context.target.location.replace).toHaveBeenCalledOnce();
  });

  it.each([
    ['Confirm and open', 1],
    ['Cancel', 0]
  ])('connects the saved server when "%s" is pressed before the card has read the link', async(answer, tabs) => {
    const read = slowRead();
    const context = await connecting();
    vi.doUnmock('@helpers/refusedServerLink');
    const routed = await realRouter(() => context.card.linksRead());
    context.dependencies.routeLink.mockImplementation((fragment) => routed.router.route(fragment, true));
    openInAddressBar(chatLink('third.example'));
    await vi.waitFor(() => expect(routed.press[answer]).toBeDefined());

    routed.press[answer]();
    await new Promise((resolve) => setTimeout(resolve, 20));
    // the answer waits for the card: the link is still there to be read
    expect((location as any).hash).not.toBe('');
    expect(routed.target.location.replace).not.toHaveBeenCalled();
    read();

    await expectSavedConnected(context);
    expect(routed.target.location.replace).toHaveBeenCalledTimes(tabs);
    expect(routed.showPanel).toHaveBeenCalledOnce();
  });

  it.each([
    ['is still pending', undefined],
    ['has completed', true]
  ])('connects the saved server in place while an invite\'s transfer %s', async(_name, transferred) => {
    const context = await confirming(links[1][1]);
    if(transferred) context.transfer.resolve(transferred);

    await expectSavedConnected(context);
    expect(context.transferTo).toHaveBeenCalledOnce();

    context.transfer.resolve(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reload).not.toHaveBeenCalled();
    expect(context.dependencies.startApp).toHaveBeenCalledOnce();
  });

  it('keeps the invite from the saved server\'s app when it was asked about as that server reconnected', async() => {
    const context = await confirming(links[1][1], undefined, async() => {
      saveOther();
      mocks.resolveServerProfile.mockReturnValueOnce(new Promise(() => {})).mockImplementation(async(host: string) => profile(host));
      const context = await setup();
      void context.card.saved(OTHER, 0);
      await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
      return context;
    });
    let held: string;
    context.dependencies.startApp.mockImplementation(async() => {
      held = context.capture.getCapturedPrivateUsernameInvite();
    });

    await vi.waitFor(() => expect(context.dependencies.startApp).toHaveBeenCalledOnce());

    expect(held).toBeUndefined();
    expect(context.transferTo).toHaveBeenCalledOnce();
  });

  it('reloads for a server switched to once the retry of a failed invite is cancelled', async() => {
    const context = await confirming(links[1][1]);
    await expectSavedConnected(context);
    context.transfer.resolve(false);
    await vi.waitFor(() => expect(context.press['Try again']).toBeDefined());
    delete context.press.Cancel;
    // the retry keeps the link, which is not in the address
    context.press['Try again']();
    await vi.waitFor(() => expect(context.press.Cancel).toBeDefined());
    context.press.Cancel();

    await context.card.change(OTHER);
    type(hostField(), 'other.example');
    press('Next');

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe('other.example');
  });

  // only a reload ends the hold of a worker left from a server used before
  describe.each([
    ['a server saved in another tab', saveOther],
    ['Teagram\'s own server', () => {}]
  ])('connecting %s under the worker of an earlier one', (_name, elsewhere) => {
    async function held() {
      Object.defineProperty(navigator, 'serviceWorker', {configurable: true, value: {controller: {}}});
      const context = await confirming(links[1][1], elsewhere);
      await vi.waitFor(() => expect(context.dependencies.inviteHandedOver).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(reload).not.toHaveBeenCalled();
      return context;
    }

    it('reloads only once the invite has arrived in its tab', async() => {
      const {transfer} = await held();

      transfer.resolve(true);

      await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    });

    it('leaves the reload to "Try again" when the invite did not arrive', async() => {
      const {transfer} = await held();

      transfer.resolve(false);
      await vi.waitFor(() => expect(button('Try again')).toBeDefined());
      expect(reload).not.toHaveBeenCalled();
      press('Try again');

      await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    });

    it('waits for the invite tried again when "Try again" is pressed on the card', async() => {
      const context = await held();
      context.transfer.resolve(false);
      await vi.waitFor(() => expect(button('Try again')).toBeDefined());
      const second = later<boolean>();
      context.transferTo.mockReturnValueOnce(second.promise);
      delete context.press['Confirm and open'];
      context.press['Try again']();
      await vi.waitFor(() => expect(context.press['Confirm and open']).toBeDefined());
      context.press['Confirm and open']();
      await vi.waitFor(() => expect(context.transferTo).toHaveBeenCalledTimes(2));

      press('Try again');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(reload).not.toHaveBeenCalled();
      second.resolve(true);

      await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    });
  });

  it('follows a save found by the connection only once an invite has arrived', async() => {
    mocks.resolveServerProfile.mockImplementation(async(host: string) => profile(host));
    const {card, dependencies} = await setup();
    const transfer = later<boolean>();
    dependencies.inviteHandedOver.mockReturnValue(transfer.promise);
    dependencies.probeWebSocket.mockImplementationOnce(async() => {
      saveOther();
      return true;
    });

    const connecting = card.own(OWN);
    await vi.waitFor(() => expect(dependencies.inviteHandedOver).toHaveBeenCalled());
    expect(reload).not.toHaveBeenCalled();
    transfer.resolve(true);
    await connecting;

    expect(reload).toHaveBeenCalledOnce();
  });
});

describe('a switch to a typed server that waits for an invite', () => {
  async function switching(options: {press?: string} = {}) {
    saveOther();
    mocks.resolveServerProfile.mockImplementation(async(host: string) => profile(host));
    const {card, dependencies} = await setup();
    const transfer = later<boolean>();
    dependencies.inviteHandedOver.mockReturnValueOnce(transfer.promise);
    await card.change(OTHER);
    type(hostField(), 'other.example');
    type(username(), 'Alice_123');
    press(options.press || 'Next');
    return {dependencies, transfer};
  }

  function expectNothingSaved() {
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(OTHER);
    expect(localStorage.getItem(ACTIVE_SERVER_ID_KEY)).toBe(ID);
    expect(takeUsernameToSubmit('other.example')).toBe('');
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBeNull();
  }

  it('saves nothing before the page can reload, so "Cancel" goes back', async() => {
    const {dependencies, transfer} = await switching();
    await vi.waitFor(() => expect(dependencies.inviteHandedOver).toHaveBeenCalled());
    expectNothingSaved();
    transfer.resolve(false);
    await vi.waitFor(() => expect(button('Try again')).toBeDefined());

    press('Cancel');

    expectNothingSaved();
    expect(sessionStorage.getItem(SERVER_READY_KEY)).toBe(OTHER);
  });

  it.each(['Next', 'Create account'])('changes nothing when the new server cannot be stored after "%s"', async(label) => {
    mocks.storeSavedServerTarget.mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    const {transfer} = await switching({press: label});

    transfer.resolve(true);

    await vi.waitFor(() => expect(root().textContent).toContain('Could not save this server'));
    expectNothingSaved();
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('a saved server another tab replaces while it reconnects', () => {
  const failures = [
    ['discovery fails', (save: () => void) => {
      mocks.resolveServerProfile.mockImplementationOnce(async() => {
        save();
        throw new Error('offline');
      });
    }],
    ['the socket probe fails', (save: () => void, dependencies: Awaited<ReturnType<typeof setup>>['dependencies']) => {
      dependencies.probeWebSocket.mockImplementationOnce(async() => {
        save();
        return false;
      });
    }]
  ] as const;

  const saveThird = () => localStorage.setItem(SERVER_CHOICE_KEY, 'other.example');

  async function reconnecting(fail: (typeof failures)[number][1], save: () => void) {
    saveOther();
    const context = await setup();
    fail(save, context.dependencies);
    mocks.resolveServerProfile.mockImplementation(async(host: string) => profile(host));
    await context.card.saved(OTHER, 0, OTHER);
    return context;
  }

  function expectFollowed(dependencies: Awaited<ReturnType<typeof setup>>['dependencies']) {
    expect(dependencies.dropWaitingLink).toHaveBeenCalledWith('other.example');
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe('other.example');
    expect(dependencies.startApp).not.toHaveBeenCalled();
  }

  it.each(failures)('follows it when %s, before any "Try again"', async(_name, fail) => {
    const {dependencies} = await reconnecting(fail, saveThird);

    expectFollowed(dependencies);
    expect(reload).toHaveBeenCalledOnce();
    expect(button('Try again')).toBeUndefined();
  });

  it.each(failures)('follows one saved after %s, on "Try again"', async(_name, fail) => {
    const {dependencies} = await reconnecting(fail, () => {});
    await vi.waitFor(() => expect(button('Try again')).toBeDefined());
    saveThird();

    press('Try again');

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expectFollowed(dependencies);
  });
});

describe('a name on a card whose reload waits for an invite', () => {
  // the two reloads that carry a name: a server typed in the field, and a connection under an earlier worker
  const flows = [
    ['a typed server', OTHER, async(card: Awaited<ReturnType<typeof setup>>['card']) => {
      await card.change();
      type(hostField(), OTHER);
      type(username(), 'Alice_123');
      press('Next');
    }],
    ['Teagram\'s own server', OWN, async(card: Awaited<ReturnType<typeof setup>>['card']) => {
      Object.defineProperty(navigator, 'serviceWorker', {configurable: true, value: {controller: {}}});
      void card.own(OWN);
      await vi.waitFor(() => expect(username()).toBeTruthy());
      type(username(), 'Alice_123');
      press('Next');
    }]
  ] as const;

  async function waiting(start: (typeof flows)[number][2]) {
    mocks.resolveServerProfile.mockImplementation(async(host: string) => profile(host));
    const {card, dependencies} = await setup();
    const transfer = later<boolean>();
    // once: "Try again" asks anew, and by then nothing is left on its way
    dependencies.inviteHandedOver.mockReturnValueOnce(transfer.promise);
    await start(card);
    await vi.waitFor(() => expect(dependencies.inviteHandedOver).toHaveBeenCalled());
    return transfer;
  }

  const carried = (host: string) => ({sent: takeUsernameToSubmit(host), draft: takeUsernameDraft(host)});

  // nothing more can be written for this tab until `free` is called
  function fillStorage() {
    let full = true;
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function(this: Storage, item: string, value: string) {
      if(full && this === sessionStorage) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, item, value);
    });
    return () => { full = false; };
  }

  it.each(flows)('keeps the card open when the name for %s cannot be stored after the wait', async(_name, host, start) => {
    const transfer = await waiting(start);
    const free = fillStorage();

    transfer.resolve(true);

    await vi.waitFor(() => expect(root().textContent).toContain('Could not save this server'));
    expect(reload).not.toHaveBeenCalled();
    expect(username().value).toBe('Alice_123');
    free();
    press('Try again');

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(carried(host)).toEqual({sent: 'Alice_123', draft: ''});
  });

  it.each([
    ['its name could not be stored', true],
    ['its invite did not arrive', false]
  ])('checks the server typed after a switch stayed because %s', async(_name, arrived) => {
    const transfer = await waiting(flows[0][2]);
    const free = arrived ? fillStorage() : undefined;
    transfer.resolve(arrived);
    await vi.waitFor(() => expect(button('Try again')).toBeDefined());
    free?.();

    type(hostField(), 'other.example');

    // nothing is left for the first server to be sent
    expect(sessionStorage.getItem(SERVER_LOGIN_USERNAME_KEY)).toBeNull();
    expect(button('Try again')).toBeUndefined();
    mocks.resolveServerProfile.mockReturnValue(new Promise(() => {}));
    press('Next');

    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenLastCalledWith('other.example', expect.anything(), expect.anything(), expect.anything()));
    expect(reload).not.toHaveBeenCalled();
  });

  it.each(flows)('carries the name for %s across "Try again" after the invite did not arrive', async(_name, host, start) => {
    const transfer = await waiting(start);
    transfer.resolve(false);
    await vi.waitFor(() => expect(button('Try again')).toBeDefined());

    press('Try again');

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(carried(host)).toEqual({sent: 'Alice_123', draft: ''});
  });

  it.each(flows)('still holds a name for %s as edited after storing it failed once', async(_name, host, start) => {
    const transfer = await waiting(start);
    transfer.resolve(false);
    await vi.waitFor(() => expect(button('Try again')).toBeDefined());
    type(username(), 'Bobby_123');
    const free = fillStorage();
    press('Try again');
    await vi.waitFor(() => expect(root().textContent).toContain('Could not save this server'));
    expect(reload).not.toHaveBeenCalled();

    free();
    press('Try again');

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(carried(host)).toEqual({sent: '', draft: 'Bobby_123'});
  });

  it.each(flows)('does not send a name for %s that was edited after the invite did not arrive', async(_name, host, start) => {
    const transfer = await waiting(start);
    transfer.resolve(false);
    await vi.waitFor(() => expect(button('Try again')).toBeDefined());
    type(username(), 'Bobby_123');

    press('Try again');

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(carried(host)).toEqual({sent: '', draft: 'Bobby_123'});
  });
});

describe('"Try again" on the blocked card', () => {
  it('starts one check however often it is pressed, until that one has failed', async() => {
    mocks.resolveServerProfile.mockReturnValue(new Promise(() => {}));
    const {card} = await setup();
    const retry = vi.fn(() => { void mocks.resolveServerProfile(OTHER); });
    await card.blocked(OTHER, 'Teagram.Server.LockedUnreachable', retry);
    const again = button('Try again');

    again.click();
    again.click();
    username().dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}));

    expect(mocks.resolveServerProfile).toHaveBeenCalledOnce();
    expect(again.getAttribute('aria-disabled')).toBe('true');

    await card.blocked(OTHER, 'Teagram.Server.LockedUnreachable', retry);
    press('Try again');
    expect(mocks.resolveServerProfile).toHaveBeenCalledTimes(2);
  });
});

// * the app counts the link's 15 seconds from this time
describe('a private post link waiting for a start that failed', () => {
  const clock = globalThis as {__TEAGRAM_LINK_ASKED_AT__?: number};

  afterEach(() => delete clock.__TEAGRAM_LINK_ASKED_AT__);

  async function fail(kind: 'own' | 'locked') {
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const {card, dependencies} = await setup();
    const retry = vi.fn();
    dependencies.probeWebSocket.mockResolvedValueOnce(false);
    if(kind === 'own') await card.own(OWN);
    else await card.blocked(OTHER, 'Teagram.Server.LockedUnreachable', retry);
    return {dependencies, retry};
  }

  it.each(['own', 'locked'] as const)('is timed anew from "Try again" on the card of the %s server', async(kind) => {
    await fail(kind);
    clock.__TEAGRAM_LINK_ASKED_AT__ = 1;
    vi.spyOn(Date, 'now').mockReturnValue(50_000);

    press('Try again');

    expect(clock.__TEAGRAM_LINK_ASKED_AT__).toBe(50_000);
  });

  it.each(['own', 'locked'] as const)('is given no time by "Try again" once the app has taken it, %s server', async(kind) => {
    await fail(kind);

    press('Try again');

    expect(clock.__TEAGRAM_LINK_ASKED_AT__).toBeUndefined();
  });
});

describe('a blocked card for a server whose key is not the pinned one', () => {
  const changed = (host: string) => {
    const {server, pin} = profile(host, 'mismatch');
    return {server: server as never, pin};
  };

  it('never shows the keys of Teagram\'s own server', async() => {
    const {card} = await setup();

    await card.blocked(OWN, 'Teagram.Server.KeyMismatch', () => {}, changed(OWN));

    expect(mocks.showBootDialog).not.toHaveBeenCalled();
  });

  it('closes the dialog of one check when the next one starts', async() => {
    mocks.showBootDialog.mockReturnValue(new Promise(() => {}));
    const {card} = await setup();

    await card.blocked(OTHER, 'Teagram.Server.KeyMismatch', () => {}, changed(OTHER));
    const [{signal}] = mocks.showBootDialog.mock.lastCall;
    expect(signal.aborted).toBe(false);
    await card.blocked(OTHER, 'Teagram.Server.LockedUnreachable', () => {});

    expect(signal.aborted).toBe(true);
    expect(mocks.showBootDialog).toHaveBeenCalledOnce();
  });
});

describe('a link opened while the server field is idle', () => {
  it.each([
    ['a chat link', chatLink('third.example'), (_capture: unknown, link: string) => openInAddressBar(link)],
    ['an invite', inviteLink('third.example'), (capture: typeof import('@helpers/capturePrivateUsernameInvite'), link: string) => {
      capture.capturePrivateUsernameInviteFragment(link);
    }]
  ])('asks about %s for another server before anything is sent there', async(_name, link, open) => {
    const {card, dependencies, capture} = await setup();
    const showPanel = await withRouter(dependencies);
    await card.change();

    open(capture, link);

    await vi.waitFor(() => expect(showPanel).toHaveBeenCalledWith('Open link on another server', expect.any(String)));
    expect(mocks.resolveServerProfile).not.toHaveBeenCalled();
    expect(dependencies.probeWebSocket).not.toHaveBeenCalled();
  });

  it('connects once for a navigation, which fires both `popstate` and `hashchange`', async() => {
    mocks.resolveServerProfile.mockRejectedValue(new Error('offline'));
    const {card} = await setup();
    await card.own(OWN);
    const attempted = async(times: number) => {
      await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalledTimes(times));
      await vi.waitFor(() => expect(button('Try again')?.disabled).toBe(false));
    };
    await attempted(1);
    (location as any).hash = chatLink();

    window.dispatchEvent(new PopStateEvent('popstate'));
    // `hashchange` comes a task later, by when the attempt may have failed already
    await attempted(2);
    window.dispatchEvent(new Event('hashchange'));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(mocks.resolveServerProfile).toHaveBeenCalledTimes(2);
  });

  it('routes a link after the saved server did not answer, but not one for that server', async() => {
    saveOther();
    mocks.resolveServerProfile.mockRejectedValue(new Error('offline'));
    const {card, dependencies} = await setup();
    await card.saved(OTHER, 0);

    openInAddressBar(chatLink(OTHER));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(dependencies.routeLink).not.toHaveBeenCalled();
    openInAddressBar(chatLink('third.example'));

    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledWith(chatLink('third.example')));
    // the card keeps saying why the saved server is not there
    expect(button('Try again')).toBeDefined();
  });
});

describe('a link opened while the strings of "Use another server" load', () => {
  // the server field as the first card of the page, with a link opened before it is there
  async function opening(saved: string, open: (capture: typeof import('@helpers/capturePrivateUsernameInvite')) => void) {
    if(saved) localStorage.setItem(SERVER_CHOICE_KEY, saved);
    const strings = later<void>();
    mocks.strings = strings.promise;
    mocks.resolveServerProfile.mockReturnValue(new Promise(() => {}));
    const context = await setup();
    const changing = context.card.change(saved || undefined);
    open(context.capture);
    // the link is read before the card is there
    await new Promise((resolve) => setTimeout(resolve, 20));
    strings.resolve();
    await changing;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return context;
  }

  it.each(['', OWN, OTHER])('asks once about an invite for a third server, with "%s" saved', async(saved) => {
    const invite = inviteLink('third.example');
    const {dependencies} = await opening(saved, (capture) => capture.capturePrivateUsernameInviteFragment(invite));

    expect(dependencies.routeLink).toHaveBeenCalledOnce();
    expect(dependencies.routeLink).toHaveBeenCalledWith(invite);
    expect(mocks.resolveServerProfile).not.toHaveBeenCalled();
  });

  it.each(['', OWN, OTHER])('asks once about a chat link for a third server, with "%s" saved', async(saved) => {
    const {dependencies} = await opening(saved, () => openInAddressBar(chatLink('third.example')));

    expect(dependencies.routeLink).toHaveBeenCalledOnce();
    expect(mocks.resolveServerProfile).not.toHaveBeenCalled();
  });

  it('takes a newer link for Teagram\'s server there, also with web.teagram.io saved', async() => {
    await opening(OWN, () => openInAddressBar(chatLink()));

    expect(mocks.resolveServerProfile).toHaveBeenCalledWith(OWN, expect.anything(), expect.anything(), expect.anything());
  });

  it('leaves the link that the page started with to its app, with web.teagram.io saved', async() => {
    (location as any).hash = chatLink();

    await opening(OWN, () => {});

    expect(location.hash).toBe(chatLink());
    expect(mocks.resolveServerProfile).not.toHaveBeenCalled();
    expect(hostField()).not.toBeNull();
  });
});

describe('a link with server.teagram.io saved', () => {
  const HOST = 'server.teagram.io';

  async function saved() {
    localStorage.setItem(SERVER_CHOICE_KEY, HOST);
    localStorage.setItem(ACTIVE_SERVER_ID_KEY, ID);
    const discovery = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValue(discovery.promise);
    const context = await setup();
    await withRealDrop(context.dependencies);
    return {...context, discovery};
  }

  async function connect(context: Awaited<ReturnType<typeof saved>>) {
    const connecting = context.card.own(HOST);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    return connecting;
  }

  async function expectKept(context: Awaited<ReturnType<typeof saved>>, connecting: Promise<void>) {
    await context.card.linksRead();
    context.discovery.resolve(profile(HOST));
    await connecting;
    await vi.waitFor(() => expect(context.dependencies.startApp).toHaveBeenCalledOnce());
    expect(root().textContent).not.toContain('This link couldn\'t be opened in this browser.');
    expect(mocks.resolveServerProfile.mock.calls.every(([host]) => host === HOST)).toBe(true);
  }

  async function expectRefused(context: Awaited<ReturnType<typeof saved>>, connecting: Promise<void>) {
    await vi.waitFor(() => expect(root().textContent).toContain('This link couldn\'t be opened in this browser.'));
    expect(context.capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(context.dependencies.startApp).not.toHaveBeenCalled();
    context.discovery.resolve(profile(HOST));
    await connecting;
    expect(context.dependencies.startApp).toHaveBeenCalledOnce();
  }

  it('keeps an invite without a host that arrives while the server is contacted', async() => {
    const context = await saved();
    const connecting = context.card.own(HOST);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());

    context.capture.capturePrivateUsernameInviteFragment(INVITE);

    await expectKept(context, connecting);
    expect(context.capture.getCapturedPrivateUsernameInvite()).toBe(INVITE);
  });

  it('keeps an invite without a host that arrived while the card loaded', async() => {
    const context = await saved();
    const connecting = context.card.own(HOST);
    context.capture.capturePrivateUsernameInviteFragment(INVITE);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());

    await expectKept(context, connecting);
    expect(context.capture.getCapturedPrivateUsernameInvite()).toBe(INVITE);
  });

  it('leaves a chat link without a host in the address', async() => {
    const context = await saved();
    const replaced = vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    const connecting = context.card.own(HOST);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());

    openInAddressBar(chatLink());

    await expectKept(context, connecting);
    expect(location.hash).toBe(chatLink());
    expect(replaced).not.toHaveBeenCalled();
  });

  it.each([
    ['an invite', (context: Awaited<ReturnType<typeof saved>>) => context.capture.capturePrivateUsernameInviteFragment(inviteLink(OWN))],
    ['a chat link', () => {
      vi.spyOn(history, 'replaceState').mockImplementation(() => {});
      openInAddressBar(chatLink(OWN));
    }]
  ])('refuses %s that names web.teagram.io', async(_name, open) => {
    const context = await saved();
    const connecting = context.card.own(HOST);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());

    open(context);

    await expectRefused(context, connecting);
  });

  it.each([
    ['a chat link', () => openInAddressBar(chatLink())],
    ['an invite', (context: Awaited<ReturnType<typeof saved>>) => context.capture.capturePrivateUsernameInviteFragment(INVITE)]
  ])('takes the line about a refused link away for %s without a host opened next', async(_name, open) => {
    const context = await saved();
    vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    const connecting = context.card.own(HOST);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    openInAddressBar(chatLink(OWN));
    await vi.waitFor(() => expect(root().textContent).toContain('This link couldn\'t be opened in this browser.'));
    // as the drop leaves it: the stubbed address does not follow `history`
    (location as any).hash = '';

    open(context);

    await expectKept(context, connecting);
    expect(sessionStorage.getItem('teagram.server-link-refused.v1')).toBeNull();
  });

  it('takes that line away from the server field too', async() => {
    const context = await saved();
    vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    await context.card.change(HOST);
    openInAddressBar(chatLink(OWN));
    await vi.waitFor(() => expect(root().textContent).toContain('This link couldn\'t be opened in this browser.'));

    openInAddressBar(chatLink());

    await expectKept(context, Promise.resolve());
    expect(sessionStorage.getItem('teagram.server-link-refused.v1')).toBeNull();
  });

  it.each([
    ['a chat link', chatLink(), false],
    ['an invite', INVITE, true]
  ])('drops %s without a host when another tab saves another server before the connection', async(_name, link, invite) => {
    const context = await saved();
    if(invite) context.capture.capturePrivateUsernameInviteFragment(link);
    else (location as any).hash = link;
    const replaced = vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    const connecting = context.card.own(HOST);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());

    saveOther();
    context.discovery.resolve(profile(HOST));
    await connecting;

    expect(context.dependencies.startApp).not.toHaveBeenCalled();
    expect(context.capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    if(!invite) expect(replaced).toHaveBeenCalledWith(history.state, '', '/');
    expect(JSON.parse(sessionStorage.getItem('teagram.server-link-refused.v1')).host).toBe(OTHER);
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(OTHER);
  });

  // the tab connects to one name of Teagram's server while another tab saves the other one
  describe.each([
    {from: OWN, to: HOST, toId: ID, workerId: 'default'},
    {from: HOST, to: OWN, toId: 'default', workerId: ID}
  ])('from $from, with $to saved meanwhile', ({from, to, toId, workerId}) => {
    // saved, with the previous server's worker in control of the page if asked for
    function choose(host: string) {
      localStorage.setItem(SERVER_CHOICE_KEY, host);
      localStorage.setItem(ACTIVE_SERVER_ID_KEY, host === OWN ? 'default' : ID);
    }

    function keepWorker() {
      const controller = {scriptURL: `https://web.teagram.io/sw.js?__tg_server=${workerId}`};
      Object.defineProperty(navigator, 'serviceWorker', {configurable: true, value: {controller}});
    }

    async function connecting(atStartup?: Parameters<typeof setup>[0]) {
      choose(from);
      const first = later<ReturnType<typeof profile>>();
      mocks.resolveServerProfile.mockReturnValueOnce(first.promise).mockImplementation(async(host: string) => profile(host));
      const context = await setup(atStartup);
      await withRealDrop(context.dependencies);
      const attempt = context.card.own(from);
      await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
      return {...context, first, attempt};
    }

    it.each([
      ['its first connection succeeds', INVITE],
      ['its first connection fails', INVITE],
      ['the invite arrives after the save', INVITE],
      ['the previous server\'s worker controls the page', INVITE]
    ])('takes an invite without a host there in this document when %s', async(when, invite) => {
      if(when === 'the previous server\'s worker controls the page') keepWorker();
      const late = when === 'the invite arrives after the save';
      const context = await connecting(late ? undefined : (capture) => { capture.capturePrivateUsernameInviteFragment(invite); });

      choose(to);
      if(late) context.capture.capturePrivateUsernameInviteFragment(invite);
      else if(when === 'its first connection fails') context.first.reject(new Error('offline'));
      else context.first.resolve(profile(from));
      if(!late) await context.attempt;

      await vi.waitFor(() => expect(context.dependencies.startApp).toHaveBeenCalledExactlyOnceWith(to, toId, expect.anything()));
      expect(reload).not.toHaveBeenCalled();
      expect(context.capture.getCapturedPrivateUsernameInvite()).toBe(invite);
      expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(to);
      expect(sessionStorage.getItem('teagram.server-link-refused.v1')).toBeNull();
    });

    it('keeps a chat link without a host in the address across the reload', async() => {
      const replaced = vi.spyOn(history, 'replaceState').mockImplementation(() => {});
      (location as any).hash = chatLink();
      const context = await connecting();

      choose(to);
      context.first.resolve(profile(from));
      await context.attempt;

      expect(reload).toHaveBeenCalledOnce();
      expect(location.hash).toBe(chatLink());
      expect(replaced).not.toHaveBeenCalled();
      expect(sessionStorage.getItem('teagram.server-link-refused.v1')).toBeNull();
    });
  });

  it('takes an invite naming web.teagram.io that arrives once web.teagram.io is saved', async() => {
    const context = await saved();
    const first = context.card.own(HOST);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    mocks.resolveServerProfile.mockImplementation(async(host: string) => profile(host));
    localStorage.setItem(SERVER_CHOICE_KEY, OWN);
    localStorage.setItem(ACTIVE_SERVER_ID_KEY, 'default');

    context.capture.capturePrivateUsernameInviteFragment(inviteLink(OWN));

    await vi.waitFor(() => expect(context.dependencies.startApp).toHaveBeenCalledExactlyOnceWith(OWN, 'default', expect.anything()));
    expect(reload).not.toHaveBeenCalled();
    expect(context.capture.getCapturedPrivateUsernameInvite()).toBe(inviteLink(OWN));
    context.discovery.resolve(profile(HOST));
    await first;
  });

  it.each([
    'chat.example',
    'server.teagram.io:443',
    'server.teagram.io.example.org',
    'notserver.teagram.io'
  ])('drops a waiting chat link before %s, picked instead, is contacted', async(picked) => {
    const context = await saved();
    vi.spyOn(history, 'replaceState').mockImplementation(() => { (location as any).hash = ''; });
    (location as any).hash = chatLink();
    let addressAtDiscovery: string = 'not contacted';
    let addressAtReload: string = 'not reloaded';
    mocks.resolveServerProfile.mockImplementation(async(host: string) => {
      if(host === HOST) return context.discovery.promise;
      addressAtDiscovery = location.hash;
      return profile(host);
    });
    // the app checks an invite to a chat only from the code it finds in the address, and that server's
    // app loads on the reload
    reload.mockImplementation(() => { addressAtReload = location.hash; });
    void context.card.own(HOST);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    await context.card.linksRead();
    expect(location.hash).toBe(chatLink());
    press('Use another server');
    await vi.waitFor(() => expect(hostField()?.closest('[hidden]')).toBeNull());

    type(hostField(), picked);
    press('Next');

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(picked);
    expect(addressAtDiscovery).toBe('');
    expect(addressAtReload).toBe('');
    expect(context.dependencies.startApp).not.toHaveBeenCalled();
    expect(context.capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
  });

  it.each([
    'chat.example',
    'server.teagram.io:443',
    'server.teagram.io.example.org',
    'notserver.teagram.io'
  ])('drops a waiting invite before %s, picked instead, is contacted', async(picked) => {
    const context = await saved();
    context.capture.capturePrivateUsernameInviteFragment(INVITE);
    let heldAtContact: string = 'not contacted';
    mocks.resolveServerProfile.mockImplementation((host: string) => {
      if(host === HOST) return context.discovery.promise;
      heldAtContact = context.capture.getCapturedPrivateUsernameInvite();
      return new Promise(() => {});
    });
    await context.card.change(HOST);

    type(hostField(), picked);
    press('Next');

    await vi.waitFor(() => expect(heldAtContact).toBeUndefined());
  });
});

describe('a link naming web.teagram.io that is still being read', () => {
  const NAMED = chatLink(OWN);
  const OTHER_ENDPOINT = `wss://${OTHER}/apiws`;

  async function switching(pinState: 'match' | 'first-use') {
    const other = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockImplementation((host: string) => host === OWN ? Promise.resolve(profile(OWN)) : other.promise);
    const context = await setup();
    await context.card.change();
    type(hostField(), OTHER);
    press('Next');
    return {...context, answer: () => other.resolve(profile(OTHER, pinState))};
  }

  async function expectOtherLeftAlone(dependencies: Awaited<ReturnType<typeof setup>>['dependencies']) {
    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());
    expect(dependencies.probeWebSocket).not.toHaveBeenCalledWith(OTHER_ENDPOINT, expect.anything());
    expect(mocks.writeServerPin).not.toHaveBeenCalledWith(expect.objectContaining({host: OTHER}), expect.anything());
  }

  it('keeps the other server from being asked about or probed', async() => {
    const {dependencies, answer} = await switching('first-use');

    openInAddressBar(NAMED);
    answer();

    await expectOtherLeftAlone(dependencies);
    expect(mocks.showBootDialog).not.toHaveBeenCalled();
  });

  it('keeps the other server from being pinned when it arrives as the key is confirmed', async() => {
    const {dependencies, answer} = await switching('first-use');
    mocks.showBootDialog.mockImplementation(async() => {
      openInAddressBar(NAMED);
      return true;
    });

    answer();

    await expectOtherLeftAlone(dependencies);
  });

  it('is dropped before the saved server is probed', async() => {
    saveOther();
    const saved = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValue(saved.promise);
    const {card, dependencies} = await setup();
    const {dropWaitingLink} = await import('@helpers/refusedServerLink');
    let dropped = false;
    dependencies.dropWaitingLink.mockImplementation((async(...args: Parameters<typeof dropWaitingLink>) => {
      await dropWaitingLink(...args);
      dropped = true;
    }) as () => Promise<void>);
    let droppedAtProbe: boolean;
    dependencies.probeWebSocket.mockImplementation(async() => {
      droppedAtProbe = dropped;
      return true;
    });
    vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    const checking = card.saved(OTHER, 0, OTHER);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());

    openInAddressBar(NAMED);
    saved.resolve(profile(OTHER));
    await checking;

    expect(droppedAtProbe).toBe(true);
  });
});

describe('a link that names a host and cannot be read', () => {
  it.each([
    ['another server\'s', OTHER, '#~YA__'],
    ['another server\'s', OTHER, '#~ZA__'],
    ['Teagram\'s', OWN, '#~ZA__']
  ])('is refused on %s card, and logged: %s %s', async(_name, host, hash) => {
    if(host === OTHER) saveOther();
    mocks.resolveServerProfile.mockReturnValue(new Promise(() => {}));
    const {card, dependencies} = await setup();
    const {dropWaitingLink} = await import('@helpers/refusedServerLink');
    dependencies.dropWaitingLink.mockImplementation(dropWaitingLink as () => Promise<void>);
    const replaced = vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    void (host === OTHER ? card.saved(OTHER, 0, OTHER) : card.own(OWN));
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());

    openInAddressBar(hash);

    await vi.waitFor(() => expect(root().textContent).toContain('This link couldn\'t be opened in this browser.'));
    expect(console.error).toHaveBeenCalledWith('Could not read the link', expect.any(Error));
    expect(dependencies.dropWaitingLink).toHaveBeenCalledWith(host, true, hash);
    expect(replaced).toHaveBeenCalledWith(history.state, '', '/');
  });
});

describe('a saved server that cannot be read', () => {
  // answers until `free` is called
  function refuseRead() {
    let refused = true;
    const getItem = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function(this: Storage, key: string) {
      if(refused && key === SERVER_CHOICE_KEY) throw new DOMException('denied', 'SecurityError');
      return getItem.call(this, key);
    });
    return () => { refused = false; };
  }

  async function refusing() {
    const context = await setup();
    const {dropWaitingLink} = await import('@helpers/refusedServerLink');
    context.dependencies.dropWaitingLink.mockImplementation(dropWaitingLink as () => Promise<void>);
    // the stubbed location does not follow the address
    vi.spyOn(history, 'replaceState').mockImplementation(() => { (location as any).hash = ''; });
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    return context;
  }

  function expectNothingSent(dependencies: Awaited<ReturnType<typeof setup>>['dependencies']) {
    expect(mocks.resolveServerProfile).not.toHaveBeenCalled();
    expect(dependencies.probeWebSocket).not.toHaveBeenCalled();
    expect(dependencies.startApp).not.toHaveBeenCalled();
  }

  it.each([
    ['a chat link', () => { (location as any).hash = chatLink(); }],
    ['an invite', (capture: typeof import('@helpers/capturePrivateUsernameInvite')) => { capture.capturePrivateUsernameInviteFragment(INVITE); }]
  ])('refuses %s and sends Teagram\'s server nothing', async(_name, open) => {
    refuseRead();
    const {card, dependencies, capture} = await refusing();
    open(capture);

    await card.own(OWN);

    await vi.waitFor(() => expect(root().textContent).toContain('This link couldn\'t be opened in this browser.'));
    expect(location.hash).toBe('');
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expectNothingSent(dependencies);
    expect(console.error).toHaveBeenCalledWith('Could not read the saved server', expect.any(DOMException));
  });

  it('refuses a link opened later, and connects on "Try again" once it can be read', async() => {
    const free = refuseRead();
    const {card, dependencies} = await refusing();
    await card.own(OWN);
    expect(root().textContent).toContain('Could not save this server');

    openInAddressBar(chatLink());
    await vi.waitFor(() => expect(root().textContent).toContain('This link couldn\'t be opened in this browser.'));
    expectNothingSent(dependencies);
    free();
    press('Try again');

    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());
    expect(location.hash).toBe('');
  });

  it('goes to another server that was saved after all, by a new start', async() => {
    saveOther();
    const free = refuseRead();
    const {card, dependencies} = await refusing();
    await card.own(OWN);
    free();

    press('Try again');

    expect(reload).toHaveBeenCalledOnce();
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(OTHER);
    expectNothingSent(dependencies);
  });

  it('refuses a link on the server field too', async() => {
    refuseRead();
    const {card, dependencies} = await refusing();
    await card.change();

    openInAddressBar(chatLink());

    await vi.waitFor(() => expect(root().textContent).toContain('This link couldn\'t be opened in this browser.'));
    expect(location.hash).toBe('');
    expectNothingSent(dependencies);
  });

  it('is logged when it is not an address and is compared with the one connected', async() => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const {card} = await setup();
    localStorage.setItem(SERVER_CHOICE_KEY, 'not a host');

    await card.own(OWN, {baseline: ''});

    expect(console.error).toHaveBeenCalledWith('Could not compare the saved server', expect.any(Error));
  });

  it.each([
    ['is logged when it is not an address', 'not a host', 1],
    ['is not looked for when none is saved', '', 0]
  ])('%s and a link is waiting', async(_name, choice, logged) => {
    if(choice) localStorage.setItem(SERVER_CHOICE_KEY, choice);
    const {card, capture} = await setup();
    capture.capturePrivateUsernameInviteFragment(INVITE);

    await card.change();

    const calls = vi.mocked(console.error).mock.calls.filter(([message]) => message === 'Could not read the saved server address');
    expect(calls).toHaveLength(logged);
  });
});

describe('what the card cannot read', () => {
  it('says why a saved value names no server', async() => {
    localStorage.setItem(SERVER_CHOICE_KEY, 'not a server');
    const {card} = await setup();

    await card.change();

    expect(console.error).toHaveBeenCalledWith('Could not parse the saved server address', 'Error');
  });

  it.each([
    ['the server field', 'change'],
    ['the card that connects after a reload', 'own']
  ])('says on %s that a kept username could not be read', async(_name, open) => {
    mocks.resolveServerProfile.mockReturnValue(later<ReturnType<typeof profile>>().promise);
    const {card} = await setup();
    const {isUsernameUnread} = await import('@helpers/serverUsername');
    isUsernameUnread(true);
    sessionStorage.setItem(SERVER_USERNAME_DRAFT_KEY, '{');

    if(open === 'change') await card.change(OTHER);
    else void card.own(OWN, {resume: true});

    await vi.waitFor(() => expect(root().textContent).toContain('Could not save this server'));
    isUsernameUnread(true);
  });
});

describe('a link for a third server, opened on the way back to Teagram\'s', () => {
  async function leaving(saved = OTHER) {
    if(saved) saveOther();
    const own = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValue(own.promise);
    const context = await setup();
    if(saved) {
      await context.card.change(saved);
      press('Use Teagram\'s server');
    } else {
      void context.card.own(OWN);
    }
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    return {...context, answer: () => own.resolve(profile(OWN))};
  }

  async function expectStillOnOther(dependencies: Awaited<ReturnType<typeof setup>>['dependencies'], fragment: string) {
    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledWith(fragment));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(OTHER);
    expect(dependencies.startApp).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(hostField().value).toBe(OTHER);
    expect(button('Cancel')).toBeDefined();
  }

  it('keeps the saved server and routes an invite, which stays held', async() => {
    const {dependencies, capture, answer} = await leaving();
    const invite = inviteLink('third.example');

    capture.capturePrivateUsernameInviteFragment(invite);
    answer();

    await expectStillOnOther(dependencies, invite);
    expect(capture.getCapturedPrivateUsernameInvite()).toBe(invite);
  });

  it('does the same for a chat link', async() => {
    const {dependencies, answer} = await leaving();

    openInAddressBar(chatLink('third.example'));
    answer();

    await expectStillOnOther(dependencies, chatLink('third.example'));
  });

  it('writes nothing when it arrives as the choice is about to be saved', async() => {
    queueLocks();
    const holder = later<void>();
    void navigator.locks.request('teagram.server-choice.v1', () => holder.promise);
    const {dependencies, answer} = await leaving();
    answer();
    await vi.waitFor(() => expect(navigator.locks.request).toHaveBeenCalledTimes(2));

    openInAddressBar(chatLink('third.example'));
    holder.resolve();

    await expectStillOnOther(dependencies, chatLink('third.example'));
  });
});

describe('a press whose switch could not be stored', () => {
  function refuseOnce(key: string) {
    const setItem = Storage.prototype.setItem;
    let refused = false;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function(this: Storage, item: string, value: string) {
      if(item === key && !refused) {
        refused = true;
        throw new DOMException('full', 'QuotaExceededError');
      }
      setItem.call(this, item, value);
    });
  }

  it.each(['Next', 'Create account'])('is not carried out by "Cancel" after "%s" failed', async(label) => {
    saveOther();
    const {card} = await setup();
    await card.change(OTHER);
    type(username(), 'Alice_123');
    refuseOnce('teagram.server-ready.v1');
    press(label);
    expect(root().textContent).toContain('Could not save this server');

    press('Cancel');

    expect(reload).toHaveBeenCalledOnce();
    expect(takeUsernameToSubmit(OTHER)).toBe('');
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBeNull();
    expect(takeUsernameDraft(OTHER)).toBe('Alice_123');
  });

  it('is not carried out later when the reload to Teagram\'s server could not be prepared', async() => {
    localStorage.setItem(ACTIVE_SERVER_ID_KEY, ID);
    Object.defineProperty(navigator, 'serviceWorker', {configurable: true, value: {controller: {}}});
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const {card} = await setup();
    refuseOnce('teagram.server-ready.v1');
    const connecting = card.own(OWN, {register: true, submit: false});

    await connecting;

    expect(reload).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBeNull();
    expect(takeUsernameToSubmit(OWN)).toBe('');
  });

  const quotaError = () => new DOMException('full', 'QuotaExceededError');

  it.each([
    ['the server to connect to', () => mocks.storeSavedServerTarget.mockImplementationOnce(() => { throw quotaError(); })],
    ['the username draft', () => refuseOnce('teagram.server-username-draft.v1')],
    ['the checked server', () => refuseOnce('teagram.server-ready.v1')]
  ])('still reloads away from the previous worker on "Try again", after storing %s failed', async(_name, refuse) => {
    localStorage.setItem(ACTIVE_SERVER_ID_KEY, ID);
    Object.defineProperty(navigator, 'serviceWorker', {configurable: true, value: {controller: {}}});
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const {card, dependencies} = await setup();
    // typed while the page connects, so there is a name to keep for the reload
    dependencies.probeWebSocket.mockImplementationOnce(async() => {
      type(username(), 'Alice_123');
      return true;
    });
    refuse();
    await card.own(OWN);
    expect(reload).not.toHaveBeenCalled();

    press('Try again');

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(dependencies.startApp).not.toHaveBeenCalled();
  });
});

describe('a chat link replaced on the card while it is being read', () => {
  it.each([
    ['without a host', chatLink()],
    ['that names web.teagram.io', chatLink(OWN)]
  ])('leaves the newer link alone, when the older one is %s', async(_name, older) => {
    saveOther();
    mocks.resolveServerProfile.mockReturnValue(new Promise(() => {}));
    const {card, dependencies} = await setup();
    const {dropWaitingLink} = await import('@helpers/refusedServerLink');
    dependencies.dropWaitingLink.mockImplementation(dropWaitingLink as () => Promise<void>);
    const replaced = vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    void card.saved(OTHER, 0, OTHER);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());

    openInAddressBar(older);
    openInAddressBar(chatLink('third.example'));
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(replaced).not.toHaveBeenCalled();
    expect(dependencies.dropWaitingLink).not.toHaveBeenCalled();
    expect(root().textContent).not.toContain('This link');
  });
});

describe('a slow return visit to another server', () => {
  it('keeps the saved address locked until the check fails', async() => {
    saveOther();
    let fail: (error: Error) => void;
    mocks.resolveServerProfile.mockReturnValue(new Promise((_resolve, reject) => fail = reject));
    const {card} = await setup();

    const checking = card.saved(OTHER, 1000, OTHER);
    await vi.waitFor(() => expect(root()).not.toBeNull(), {timeout: 3000});

    expect(root().textContent).toContain('Checking');
    expect(hostField().value).toBe(OTHER);
    expect(hostField().readOnly).toBe(true);

    fail(new Error('offline'));
    await checking;

    expect(hostField().readOnly).toBe(false);
    expect(button('Try again')).toBeDefined();
  });
});

describe('a start of Teagram\'s server after a reload', () => {
  // the app's card, which records what is sent from it
  function appCard(sent: (name: string) => void) {
    const app = document.createElement('main');
    app.id = 'auth-pages';
    const field = document.createElement('input');
    field.setAttribute('aria-label', 'Username');
    field.addEventListener('keydown', (event) => event.key === 'Enter' && sent(field.value));
    app.append(field);
    document.body.append(app);
    return field;
  }

  it('stops at a key that is not listed, before any socket, and keeps the name', async() => {
    storeUsernameToSubmit(OWN, 'Alice_123');
    mocks.resolveServerProfile.mockRejectedValue(new OwnServerKeyError('b'.repeat(64)));
    const {card, dependencies} = await setup();

    await card.own(OWN, {resume: true});

    expect(dependencies.probeWebSocket).not.toHaveBeenCalled();
    expect(dependencies.startApp).not.toHaveBeenCalled();
    expect(root().textContent).toContain('doesn\'t match the one this page expects');
    expect(username().value).toBe('Alice_123');
  });

  it.each([
    ['sends the name "Next" carried', storeUsernameToSubmit, 1],
    ['fills in a draft without sending it', storeUsernameDraft, 0]
  ])('%s', async(_name, store, sends) => {
    store(OWN, 'Alice_123');
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const {card, dependencies} = await setup();
    const sent = vi.fn();
    let field: HTMLInputElement;
    dependencies.startApp.mockImplementation(async() => { field = appCard(sent); });

    await card.own(OWN, {resume: true});

    await vi.waitFor(() => expect(field.value).toBe('Alice_123'));
    expect(sent).toHaveBeenCalledTimes(sends);
  });
});

describe('an app that fails to load', () => {
  async function failedLoad() {
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const context = await setup();
    context.dependencies.startApp.mockRejectedValue(new TypeError('chunk'));
    await context.card.own(OWN);
    return context;
  }

  // a browser that refuses every write
  const refuseWrites = () => vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('denied', 'QuotaExceededError');
  });

  it('is named as such, not as a connection problem', async() => {
    await failedLoad();

    expect(root().textContent).toContain('Teagram couldn\'t load. Try again.');
    expect(root().textContent).not.toContain('Could not connect');
  });

  it('says so when "Use another server" cannot be remembered', async() => {
    await failedLoad();
    refuseWrites();

    press('Use another server');

    expect(root().textContent).toContain('Could not save this server');
    expect(reload).not.toHaveBeenCalled();
  });

  it('still reloads on "Try again" when nothing can be remembered and nothing is typed', async() => {
    await failedLoad();
    refuseWrites();

    press('Try again');

    expect(reload).toHaveBeenCalledOnce();
  });
});

// the small markers are accepted, the record that holds the name is not
describe('a username the browser refuses to keep', () => {
  const NAME = 'Alice_123';

  function refuseNames() {
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function(this: Storage, key: string, value: string) {
      if(key.includes('username')) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });
  }

  async function expectCardKept() {
    await vi.waitFor(() => expect(root().textContent).toContain('Could not save this server'));
    expect(username().value).toBe(NAME);
    expect(reload).not.toHaveBeenCalled();
  }

  async function failedLoad() {
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const context = await setup();
    context.dependencies.startApp.mockRejectedValue(new TypeError('chunk'));
    await context.card.own(OWN);
    type(username(), NAME);
    refuseNames();
    return context;
  }

  it.each(['Use another server', 'Try again'])('stays on the card when "%s" follows a failed app load', async(label) => {
    await failedLoad();

    press(label);

    await expectCardKept();
    expect(sessionStorage.getItem('teagram.server-change.v1')).toBeNull();
    expect(sessionStorage.getItem('teagram.server-ready.v1')).toBeNull();
  });

  it('stays on the card when "Next" would save another server', async() => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OTHER));
    const {card} = await setup();
    await card.change();
    type(hostField(), OTHER);
    type(username(), NAME);
    refuseNames();

    press('Next');

    await expectCardKept();
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBeNull();
    expect(username().readOnly).toBe(false);
  });

  it('stays on the card when "Cancel" would go back to the saved server', async() => {
    saveOther();
    const {card} = await setup();
    await card.change(OTHER);
    type(username(), NAME);
    refuseNames();

    press('Cancel');

    await expectCardKept();
    expect(sessionStorage.getItem('teagram.server-ready.v1')).toBeNull();
  });

  it('does not select the linked server', async() => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OTHER));
    const onSelected = vi.fn(async() => {});
    const {card} = await setup();
    const check = await card.linked(OTHER, onSelected);
    type(username(), NAME);
    refuseNames();

    press('Next');

    await expectCardKept();
    expect(onSelected).not.toHaveBeenCalled();
    expect(check).toBeDefined();
  });

  it('does not reload to drop another server\'s worker', async() => {
    localStorage.setItem(ACTIVE_SERVER_ID_KEY, ID);
    Object.defineProperty(navigator, 'serviceWorker', {configurable: true, value: {controller: {}}});
    const discovery = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValue(discovery.promise);
    const {card, dependencies} = await setup();
    const connecting = card.own(OWN);
    await vi.waitFor(() => expect(root()).not.toBeNull());
    type(username(), NAME);
    refuseNames();
    press('Next');

    discovery.resolve(profile(OWN));
    await connecting;

    await expectCardKept();
    expect(username().readOnly).toBe(false);
    expect(dependencies.startApp).not.toHaveBeenCalled();
    delete (navigator as any).serviceWorker;
  });
});

const SECOND = 'second.example';
const CHAT = '#~RM3Nzc3Nzc3Nzc3Nzc3Nzc0';

describe('a server another tab saves while the saved one reconnects', () => {
  it('is followed: nothing is written and no worker is dropped', async() => {
    saveOther();
    const discovery = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValue(discovery.promise);
    const {card, dependencies} = await setup();
    const connecting = card.saved(OTHER, 0, OTHER);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());

    const theirs = 'custom-' + 'b'.repeat(64);
    localStorage.setItem(SERVER_CHOICE_KEY, SECOND);
    localStorage.setItem(ACTIVE_SERVER_ID_KEY, theirs);
    discovery.resolve(profile(OTHER));
    await connecting;

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(SECOND);
    expect(localStorage.getItem(ACTIVE_SERVER_ID_KEY)).toBe(theirs);
    expect(mocks.storeSavedServerTarget).not.toHaveBeenCalled();
    expect(dependencies.unregisterServiceWorkers).not.toHaveBeenCalled();
    expect(dependencies.dropWaitingLink).toHaveBeenCalledWith(SECOND);
    expect(dependencies.startApp).not.toHaveBeenCalled();
  });
});

describe('a link opened while the saved server is being changed', () => {
  it('stops the switch and keeps the visitor on the saved server', async() => {
    saveOther();
    const discovery = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValue(discovery.promise);
    const {card, dependencies, capture} = await setup();
    dependencies.dropWaitingLink.mockImplementation(async() => {
      capture.getCapturedPrivateUsernameInvite(true);
      sessionStorage.setItem('teagram.server-link-refused.v1', JSON.stringify({key: 'Teagram.Server.LinkRefused', host: OTHER}));
    });
    await card.change(OTHER);
    type(hostField(), SECOND);
    type(username(), 'Alice_123');
    press('Next');
    dependencies.dropWaitingLink.mockClear();

    capture.capturePrivateUsernameInviteFragment(INVITE);
    discovery.resolve(profile(SECOND));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(reload).not.toHaveBeenCalled();
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(OTHER);
    expect(takeUsernameToSubmit(SECOND)).toBe('');
    expect(hostField().value).toBe(OTHER);
    expect(username().value).toBe('');
    expect(username().readOnly).toBe(false);
    await vi.waitFor(() => expect(root().textContent).toContain('This link is for Teagram\'s server'));
    expect(dependencies.dropWaitingLink).toHaveBeenCalledWith(OTHER, false);
  });
});

describe('a newer link that is not an invite', () => {
  it('takes the place of the invite that was waiting', async() => {
    const discovery = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValue(discovery.promise);
    const {card, capture} = await setup();
    const connecting = card.own(OWN);
    await vi.waitFor(() => expect(root()).not.toBeNull());
    capture.capturePrivateUsernameInviteFragment(INVITE);

    (location as any).hash = CHAT;
    window.dispatchEvent(new Event('hashchange'));
    discovery.resolve(profile(OWN));
    await connecting;

    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(location.hash).toBe(CHAT);
  });
});

describe('a confirmed server whose pin waits for the lock', () => {
  it('can still be cancelled: the pin write gets the attempt\'s signal', async() => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OTHER, 'first-use'));
    const pinning = later<void>();
    mocks.writeServerPin.mockReturnValue(pinning.promise);
    const {card} = await setup();
    await card.change();
    type(hostField(), OTHER);
    press('Next');
    await vi.waitFor(() => expect(mocks.writeServerPin).toHaveBeenCalled());
    const signal = mocks.writeServerPin.mock.calls[0][1] as AbortSignal;
    expect(signal.aborted).toBe(false);

    type(hostField(), SECOND);

    expect(signal.aborted).toBe(true);
    pinning.resolve();
  });
});

describe('the saved host left unchanged on the server field', () => {
  async function changing() {
    saveOther();
    const context = await setup();
    await context.card.change(OTHER);
    type(username(), 'Alice_123');
    return context;
  }

  it('keeps "Next": the name is sent on the saved server', async() => {
    await changing();

    press('Next');

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(takeUsernameToSubmit(OTHER)).toBe('Alice_123');
    expect(sessionStorage.getItem('teagram.server-ready.v1')).toBe(OTHER);
  });

  it('keeps "Create account"', async() => {
    await changing();

    press('Create account');

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBe(OTHER);
    expect(takeUsernameToSubmit(OTHER)).toBe('');
    expect(takeUsernameDraft(OTHER)).toBe('Alice_123');
  });

  it('keeps "Create account" for this server when another tab saved a different one', async() => {
    await changing();
    localStorage.setItem(SERVER_CHOICE_KEY, 'third.example');

    press('Create account');

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBe(OTHER);
  });

  it('sends nothing on "Cancel"', async() => {
    await changing();

    press('Cancel');

    expect(reload).toHaveBeenCalledOnce();
    expect(takeUsernameToSubmit(OTHER)).toBe('');
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBeNull();
  });
});

describe('"Create account" through the reload that drops another server\'s worker', () => {
  it('is carried across it', async() => {
    localStorage.setItem(ACTIVE_SERVER_ID_KEY, ID);
    Object.defineProperty(navigator, 'serviceWorker', {configurable: true, value: {controller: {}}});
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const {card} = await setup();

    await card.own(OWN, {register: true});

    expect(reload).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBe(OWN);
  });
});

describe('"Use another server" from Settings on a second account slot', () => {
  it.each([
    ['Teagram\'s', OWN],
    ['another', OTHER]
  ])('lets the host be changed from %s server', async(_name, saved) => {
    const {card, dependencies} = await setup();
    // the tab is on the second slot, as for an account being added
    dependencies.addingAccount.mockReturnValue(true);

    await card.change(saved);

    expect(hostField().readOnly).toBe(false);
    expect(button('Use Teagram\'s server')).toBeDefined();
  });
});

describe('the worker that controls the page', () => {
  function controlledBy(serverId: string) {
    const scriptURL = `https://web.teagram.io/sw.js?__tg_server=${serverId}`;
    Object.defineProperty(navigator, 'serviceWorker', {configurable: true, value: {controller: {scriptURL}}});
  }

  it('is left by a reload, when another tab saved Teagram\'s server during the probe', async() => {
    saveOther();
    controlledBy(ID);
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const {card, dependencies} = await setup();
    dependencies.probeWebSocket.mockImplementation(async() => {
      localStorage.setItem(SERVER_CHOICE_KEY, OWN);
      localStorage.setItem(ACTIVE_SERVER_ID_KEY, 'default');
      return true;
    });

    await card.own(OWN, {baseline: OTHER});

    expect(reload).toHaveBeenCalledOnce();
    expect(dependencies.startApp).not.toHaveBeenCalled();
    // or one registered late for the previous server would control the next page too
    expect(dependencies.unregisterServiceWorkers).toHaveBeenCalledOnce();
  });

  it('is left by a reload, when the saved server is another one\'s', async() => {
    saveOther();
    controlledBy('default');
    mocks.resolveServerProfile.mockResolvedValue(profile(OTHER));
    const {card, dependencies} = await setup();

    await card.saved(OTHER, 0);

    expect(reload).toHaveBeenCalledOnce();
    expect(dependencies.startApp).not.toHaveBeenCalled();
  });

  // a reload that did not drop it must not be followed by another, and another
  it('is not left by a second reload, on the page that was just reloaded', async() => {
    controlledBy(ID);
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const {card, dependencies} = await setup();

    await card.own(OWN, {resume: true});

    expect(dependencies.startApp).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
  });

  it.each([
    ['Teagram\'s', 'default', (card: Awaited<ReturnType<typeof setup>>['card']) => card.own(OWN)],
    ['the saved', ID, (card: Awaited<ReturnType<typeof setup>>['card']) => card.saved(OTHER, 0)]
  ])('stays when it is %s server\'s', async(_name, id, connect) => {
    if(id === ID) saveOther();
    controlledBy(id);
    mocks.resolveServerProfile.mockResolvedValue(profile(id === ID ? OTHER : OWN));
    const {card, dependencies} = await setup();

    await connect(card);

    expect(dependencies.startApp).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('adding an account', () => {
  async function adding() {
    const context = await setup();
    context.dependencies.addingAccount.mockReturnValue(true);
    return context;
  }

  it.each([
    ['still connecting', () => new Promise<never>(() => {})],
    ['unreachable', () => Promise.reject(new Error('offline'))]
  ])('offers no other server while Teagram\'s is %s', async(_name, answer) => {
    mocks.resolveServerProfile.mockImplementation(answer);
    const {card} = await adding();

    void card.own(OWN);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(button('Use another server')).toBeUndefined();
  });

  it.each([
    ['still connecting', () => new Promise<never>(() => {})],
    ['unreachable', () => Promise.reject(new Error('offline'))]
  ])('keeps another server read-only while it is %s', async(_name, answer) => {
    saveOther();
    mocks.resolveServerProfile.mockImplementation(answer);
    const {card} = await adding();

    void card.saved(OTHER, 0, OTHER);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(hostField().value).toBe(OTHER);
    expect(hostField().readOnly).toBe(true);
    expect(button('Use Teagram\'s server')).toBeUndefined();
    hostField().dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.resolveServerProfile).toHaveBeenCalledOnce();
    expect(hostField().value).toBe(OTHER);
  });
});

// one holder at a time, as the browser grants it
function queueLocks() {
  let tail: Promise<unknown> = Promise.resolve();
  vi.mocked(navigator.locks.request).mockImplementation(((_name: string, run: () => unknown) => {
    const held = tail.then(run);
    tail = held.catch(() => {});
    return held;
  }) as any);
}

describe('a choice another tab saves while workers are being unregistered', () => {
  it.each([
    ['another server', OTHER, async(card: any) => {
      await card.change();
      type(hostField(), OTHER);
      press('Next');
    }],
    ['Teagram\'s server', OWN, async(card: any) => {
      localStorage.setItem(ACTIVE_SERVER_ID_KEY, ID);
      void card.own(OWN);
    }]
  ])('waits until the switch to %s is written', async(_name, host, connect) => {
    queueLocks();
    mocks.resolveServerProfile.mockResolvedValue(profile(host));
    const unregistering = later<void>();
    const {card, dependencies} = await setup();
    dependencies.unregisterServiceWorkers.mockReturnValue(unregistering.promise);
    await connect(card);
    await vi.waitFor(() => expect(dependencies.unregisterServiceWorkers).toHaveBeenCalled());

    let found: string;
    const theirs = navigator.locks.request('teagram.server-choice.v1', () => {
      found = localStorage.getItem(SERVER_CHOICE_KEY);
      localStorage.setItem(SERVER_CHOICE_KEY, SECOND);
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(found).toBeUndefined();

    unregistering.resolve();
    await theirs;

    expect(found).toBe(host);
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(SECOND);
  });
});

describe('a link parser that does not load', () => {
  // a type 5 link that names web.teagram.io
  const NAMED = '#~ZQ' + 'A'.repeat(60);

  async function failing() {
    vi.doMock('@lib/fragmentLink', () => { throw new TypeError('Failed to fetch dynamically imported module'); });
    const context = await setup();
    const {dropWaitingLink} = await import('@helpers/refusedServerLink');
    context.dependencies.dropWaitingLink.mockImplementation(dropWaitingLink as () => Promise<void>);
    context.capture.capturePrivateUsernameInviteFragment(NAMED);
    return context;
  }

  afterEach(() => { vi.doUnmock('@lib/fragmentLink'); });

  it('leaves "Try again", which reloads, and does not contact the server', async() => {
    const {card, capture} = await failing();
    await card.change();
    // the field reads the held link as it opens. Wait for that: vitest hands a second import of a
    // failing mock the real module while the first is pending, which no browser does
    await vi.waitFor(() => expect(console.error).toHaveBeenCalledWith('Could not read the waiting link', expect.anything()));
    vi.mocked(console.error).mockClear();
    type(hostField(), OTHER);

    press('Next');

    await vi.waitFor(() => expect(button('Try again')).toBeDefined());
    expect(root().textContent).toContain('Teagram couldn\'t load');
    expect(root().textContent).not.toContain('Checking');
    expect(mocks.resolveServerProfile).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith('Could not read the waiting link', expect.anything());
    expect(capture.getCapturedPrivateUsernameInvite()).toBe(NAMED);

    press('Try again');
    expect(reload).toHaveBeenCalledOnce();
  });

  async function opened(start: (card: Awaited<ReturnType<typeof setup>>['card']) => void, hash: string) {
    vi.doMock('@lib/fragmentLink', () => { throw new TypeError('Failed to fetch dynamically imported module'); });
    mocks.resolveServerProfile.mockReturnValue(new Promise(() => {}));
    const context = await setup();
    const {dropWaitingLink} = await import('@helpers/refusedServerLink');
    context.dependencies.dropWaitingLink.mockImplementation(dropWaitingLink as () => Promise<void>);
    const replaced = vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    start(context.card);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    openInAddressBar(hash);
    return {...context, replaced};
  }

  it.each([
    ['that names a host', chatLink(OWN)],
    ['without a host', chatLink()]
  ])('refuses a chat link %s on another server\'s card', async(_name, hash) => {
    saveOther();

    const {replaced} = await opened((card) => void card.saved(OTHER, 0, OTHER), hash);

    await vi.waitFor(() => expect(root().textContent).toContain('This link couldn\'t be opened in this browser.'));
    expect(replaced).toHaveBeenCalledWith(history.state, '', '/');
  });

  it('leaves a chat link that names a host to the app of Teagram\'s server', async() => {
    const {dependencies, replaced} = await opened((card) => void card.own(OWN), chatLink(OWN));

    await vi.waitFor(() => expect(console.error).toHaveBeenCalledWith('Could not read the waiting link', expect.anything()));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(dependencies.dropWaitingLink).not.toHaveBeenCalled();
    expect(replaced).not.toHaveBeenCalled();
  });

  it('discards the link before it follows another tab\'s server', async() => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const {card, capture} = await failing();
    localStorage.setItem(SERVER_CHOICE_KEY, OTHER);
    (location as any).hash = CHAT;
    const replaced = vi.spyOn(history, 'replaceState').mockImplementation(() => {});

    await card.own(OWN, {baseline: ''});

    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(replaced).toHaveBeenCalledWith(history.state, '', '/');
    expect(JSON.parse(sessionStorage.getItem('teagram.server-link-refused.v1'))).toEqual({key: 'Teagram.Server.LinkUnopened', host: OTHER});
    expect(reload).toHaveBeenCalledOnce();
    expect(replaced.mock.invocationCallOrder[0]).toBeLessThan(reload.mock.invocationCallOrder[0]);
  });
});

describe('workers that cannot be unregistered', () => {
  it('leave the saved profile as it was, and "Try again" drops them before it is replaced', async() => {
    localStorage.setItem(ACTIVE_SERVER_ID_KEY, ID);
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const {card, dependencies} = await setup();
    dependencies.unregisterServiceWorkers.mockRejectedValueOnce(new Error('unregister failed'));

    await card.own(OWN);

    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBeNull();
    expect(localStorage.getItem(ACTIVE_SERVER_ID_KEY)).toBe(ID);
    expect(mocks.storeSavedServerTarget).not.toHaveBeenCalled();
    expect(dependencies.startApp).not.toHaveBeenCalled();

    press('Try again');

    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());
    expect(dependencies.unregisterServiceWorkers).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem(ACTIVE_SERVER_ID_KEY)).toBe('default');
  });
});

describe('a link check that does not load', () => {
  beforeEach(() => {
    vi.doMock('@helpers/validateFragmentLink', () => { throw new TypeError('Failed to fetch dynamically imported module'); });
  });
  afterEach(() => { vi.doUnmock('@helpers/validateFragmentLink'); });

  it('drops the link before the saved server is contacted', async() => {
    saveOther();
    let droppedAtContact: boolean;
    const replaced = vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    mocks.resolveServerProfile.mockImplementation(async() => {
      droppedAtContact = replaced.mock.calls.length > 0;
      return profile(OTHER);
    });
    const {card, dependencies} = await setup();
    const {dropWaitingLink} = await import('@helpers/refusedServerLink');
    dependencies.dropWaitingLink.mockImplementation(dropWaitingLink as () => Promise<void>);
    const checking = card.saved(OTHER, 0, OTHER);

    openInAddressBar(chatLink());
    await checking;

    expect(droppedAtContact).toBe(true);
    expect(dependencies.dropWaitingLink).toHaveBeenCalledWith(OTHER, true);
  });
});

describe('a link for another server opened after "Next" on Teagram\'s server', () => {
  type Capture = typeof import('@helpers/capturePrivateUsernameInvite');
  const links = [
    ['an invite', (capture: Capture) => { capture.capturePrivateUsernameInviteFragment(inviteLink('third.example')); }],
    ['a chat link', () => openInAddressBar(chatLink('third.example'))]
  ] as const;

  // `saved` is the Teagram server this browser keeps, none on a first visit
  async function pressed(saved?: string) {
    if(saved) localStorage.setItem(SERVER_CHOICE_KEY, saved);
    const discovery = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValue(discovery.promise);
    const context = await setup();
    const showPanel = await withRouter(context.dependencies);
    // the app's card, which takes over the name that "Next" sent
    const field = document.createElement('input');
    field.setAttribute('aria-label', 'Username');
    const sent = vi.fn();
    field.addEventListener('keydown', sent);
    const loading = later<void>();
    loading.resolve();
    let load = loading.promise;
    const holdApp = () => {
      const held = later<void>();
      load = held.promise;
      return held.resolve;
    };
    context.dependencies.startApp.mockImplementation(async() => {
      await load;
      const app = document.createElement('div');
      app.id = 'auth-pages';
      app.append(field);
      document.body.append(app);
    });
    const connecting = context.card.own(saved || OWN);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    type(username(), 'Alice_123');
    press('Next');
    const asked = () => vi.waitFor(() => expect(showPanel).toHaveBeenCalledWith('Open link on another server', expect.any(String)));
    const answer = async() => {
      discovery.resolve(profile(saved || OWN));
      await connecting;
    };
    return {...context, showPanel, field, sent, asked, answer, discovery, holdApp};
  }

  it.each(links)('stops a first visit\'s connection for %s, and "Next" starts another', async(_name, open) => {
    const {dependencies, capture, showPanel, field, sent, asked, answer} = await pressed();

    open(capture);
    await asked();
    await answer();

    expect(dependencies.startApp).not.toHaveBeenCalled();
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBeNull();
    expect(mocks.writeServerPin).not.toHaveBeenCalled();
    expect(username().value).toBe('Alice_123');
    expect(username().readOnly).toBe(false);
    expect(showPanel).toHaveBeenCalledOnce();

    press('Next');

    await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
    expect(field.value).toBe('Alice_123');
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(OWN);
  });

  it('connects again by itself for a newer link for Teagram\'s server', async() => {
    const {dependencies, capture, sent, asked, answer} = await pressed();
    links[0][1](capture);
    await asked();
    await answer();

    openInAddressBar(chatLink());

    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());
    expect(sent).not.toHaveBeenCalled();
  });

  // the question stays open until the test answers it
  async function questioned(saved: string) {
    const context = await pressed(saved);
    const question = later<boolean>();
    context.dependencies.routeLink.mockReturnValue(question.promise);
    const routed = () => vi.waitFor(() => expect(context.dependencies.routeLink).toHaveBeenCalledOnce());
    // as the router does on "Cancel": the link leaves the address
    const dismiss = () => {
      (location as any).hash = '';
      question.resolve(false);
    };
    return {...context, routed, dismiss, fail: () => question.resolve(false)};
  }

  describe.each([['none', ''], [OWN, OWN], ['server.teagram.io', 'server.teagram.io']])('with %s saved', (_saved, saved) => {
    it.each(links)('stops the connection for %s, and connects again once it is answered', async(_name, open) => {
      const {dependencies, capture, field, sent, routed, dismiss, answer} = await questioned(saved);

      open(capture);
      await routed();
      await answer();

      expect(dependencies.startApp).not.toHaveBeenCalled();
      expect(mocks.storeSavedServerTarget).not.toHaveBeenCalled();

      dismiss();

      await vi.waitFor(() => expect(field.value).toBe('Alice_123'));
      expect(dependencies.startApp).toHaveBeenCalledOnce();
      expect(sent).not.toHaveBeenCalled();
      expect(dependencies.routeLink).toHaveBeenCalledOnce();
    });
  });

  it('does not ask again and again about a link that stays in the address', async() => {
    const {dependencies, routed, fail, answer} = await questioned('server.teagram.io');
    // a second question stays open, so that asking again fails the test instead of looping
    dependencies.routeLink.mockReturnValueOnce(dependencies.routeLink(chatLink('third.example'))).mockReturnValue(new Promise(() => {}));
    dependencies.routeLink.mockClear();
    openInAddressBar(chatLink('third.example'));
    await routed();
    await answer();

    fail();
    // nothing here waits on the clock: what the answer sets off has run when this does
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(dependencies.routeLink).toHaveBeenCalledOnce();
    expect(dependencies.startApp).not.toHaveBeenCalled();
  });

  it('connects once when "Next" is pressed before the link is answered', async() => {
    const {dependencies, capture, sent, routed, dismiss, answer} = await questioned(OWN);
    links[0][1](capture);
    await routed();
    await answer();

    press('Next');
    await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
    dismiss();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(dependencies.startApp).toHaveBeenCalledOnce();
  });

  it.each(links)('asks once about %s that arrives while the app loads, and does not send the name', async(_name, open) => {
    const {dependencies, capture, field, sent, routed, holdApp, discovery} = await questioned('');
    const load = holdApp();
    discovery.resolve(profile(OWN));
    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());

    open(capture);
    await routed();
    load();

    await vi.waitFor(() => expect(field.value).toBe('Alice_123'));
    expect(sent).not.toHaveBeenCalled();
    expect(dependencies.routeLink).toHaveBeenCalledOnce();
  });

  it('connects again after the answer on a first visit with no name pressed', async() => {
    mocks.resolveServerProfile.mockReturnValue(new Promise(() => {}));
    const {card, dependencies} = await setup();
    const question = later<boolean>();
    dependencies.routeLink.mockReturnValue(question.promise);
    void card.own(OWN);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    openInAddressBar(chatLink('third.example'));
    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledOnce());
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));

    (location as any).hash = '';
    question.resolve(false);

    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());
  });

  it('forgets a waiting invite that the newer chat link replaced', async() => {
    localStorage.setItem(SERVER_CHOICE_KEY, OWN);
    mocks.resolveServerProfile.mockReturnValue(new Promise(() => {}));
    const {card, dependencies, capture} = await setup((capture) => capture.capturePrivateUsernameInviteFragment(INVITE));
    const question = later<boolean>();
    dependencies.routeLink.mockReturnValue(question.promise);
    void card.own(OWN);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());

    openInAddressBar(chatLink('third.example'));
    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledOnce());
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    (location as any).hash = '';
    question.resolve(false);

    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
  });

  // the card is there, its strings are not: nothing is listening to the card yet
  it.each(links)('asks once about %s opened while the strings load, before discovery', async(_name, open) => {
    const strings = later<void>();
    mocks.strings = strings.promise;
    mocks.resolveServerProfile.mockReturnValue(new Promise(() => {}));
    const {card, dependencies, capture} = await setup();
    dependencies.routeLink.mockReturnValue(new Promise(() => {}));
    void card.own(OWN);

    open(capture);
    await new Promise((resolve) => setTimeout(resolve, 20));
    strings.resolve();

    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.resolveServerProfile).not.toHaveBeenCalled();
  });
});

describe('an invite without a host, held since startup, and server.teagram.io typed', () => {
  it('is kept and that server is connected', async() => {
    mocks.resolveServerProfile.mockRejectedValueOnce(new Error('offline'));
    const {card, dependencies, capture} = await setup((capture) => capture.capturePrivateUsernameInviteFragment(INVITE));
    await withRealDrop(dependencies);
    mocks.resolveServerProfile.mockResolvedValue(profile('server.teagram.io'));
    await card.own(OWN);
    press('Use another server');
    await vi.waitFor(() => expect(hostField()).not.toBeNull());

    type(hostField(), 'server.teagram.io');
    press('Next');

    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());
    expect(dependencies.startApp).toHaveBeenCalledWith('server.teagram.io', expect.anything(), expect.anything());
    expect(capture.getCapturedPrivateUsernameInvite()).toBe(INVITE);
    expect(root().textContent).not.toContain('This link couldn\'t be opened in this browser.');
  });
});

// the real drop, which takes the code out of memory and leaves the line to tell
async function withRealDrop(dependencies: Awaited<ReturnType<typeof setup>>['dependencies']) {
  const {dropWaitingLink} = await import('@helpers/refusedServerLink');
  dependencies.dropWaitingLink.mockImplementation(dropWaitingLink as () => Promise<void>);
}

describe('a saved server checked again after a question about a link', () => {
  it('leaves the server another tab saved meanwhile, with its worker', async() => {
    saveOther();
    mocks.resolveServerProfile.mockReturnValueOnce(new Promise(() => {})).mockResolvedValue(profile(OTHER));
    const {card, dependencies} = await setup();
    const question = later<boolean>();
    dependencies.routeLink.mockReturnValue(question.promise);
    void card.saved(OTHER, 0, OTHER);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    openInAddressBar(chatLink('third.example'));
    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledOnce());

    localStorage.setItem(SERVER_CHOICE_KEY, SECOND);
    localStorage.setItem(ACTIVE_SERVER_ID_KEY, 'second-profile');
    (location as any).hash = '';
    question.resolve(false);

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(SECOND);
    expect(localStorage.getItem(ACTIVE_SERVER_ID_KEY)).toBe('second-profile');
    expect(dependencies.unregisterServiceWorkers).not.toHaveBeenCalled();
    expect(dependencies.startApp).not.toHaveBeenCalled();
  });
});

describe('a chat link opened while the card module loaded, with an invite waiting since startup', () => {
  it('is asked about once, and the invite it replaced is gone', async() => {
    mocks.resolveServerProfile.mockReturnValue(new Promise(() => {}));
    const {card, dependencies, capture} = await setup((capture) => {
      capture.capturePrivateUsernameInviteFragment(INVITE);
      // before anything of the card listens
      (location as any).hash = chatLink('third.example');
    });
    dependencies.routeLink.mockReturnValue(new Promise(() => {}));

    void card.own(OWN);

    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(dependencies.routeLink).toHaveBeenCalledOnce();
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(mocks.resolveServerProfile).not.toHaveBeenCalled();
  });
});

describe('an invite naming Teagram\'s server, with a decoder that does not load', () => {
  beforeEach(() => {
    vi.doMock('@lib/fragmentLink', () => { throw new TypeError('Failed to fetch dynamically imported module'); });
  });
  afterEach(() => { vi.doUnmock('@lib/fragmentLink'); });

  it('is dropped and told before the saved server is contacted', async() => {
    saveOther();
    const strings = later<void>();
    mocks.strings = strings.promise;
    const {card, dependencies, capture} = await setup();
    await withRealDrop(dependencies);
    let heldAtContact: string;
    mocks.resolveServerProfile.mockImplementation(() => {
      heldAtContact = capture.getCapturedPrivateUsernameInvite();
      return new Promise(() => {});
    });
    void card.saved(OTHER, 0, OTHER);

    capture.capturePrivateUsernameInviteFragment(inviteLink(OWN));
    strings.resolve();

    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    expect(heldAtContact).toBeUndefined();
    expect(root().textContent).toContain('This link couldn\'t be opened in this browser.');
  });
});

describe('a link refused after "Next" was pressed', () => {
  async function connecting(host: string, options: {register?: boolean} = {}) {
    localStorage.setItem(SERVER_CHOICE_KEY, host);
    const discovery = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValue(discovery.promise);
    const context = await setup();
    await withRealDrop(context.dependencies);
    const app = appCard(context.dependencies);
    const load = later<void>();
    const showApp = context.dependencies.startApp.getMockImplementation();
    let held = false;
    context.dependencies.startApp.mockImplementation(async() => {
      if(held) await load.promise;
      await showApp();
    });
    const connected = context.card.own(host, {baseline: host, ...options});
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    const holdApp = () => { held = true; };
    const answer = async() => {
      discovery.resolve(profile(host));
      load.resolve();
      await connected;
    };
    return {...context, ...app, discovery, holdApp, answer};
  }

  it('does not send the name under server.teagram.io, and leaves it editable', async() => {
    const {capture, field, sent, answer} = await connecting('server.teagram.io');
    type(username(), 'Alice_123');
    press('Next');

    capture.capturePrivateUsernameInviteFragment(inviteLink(OWN));

    expect(username().readOnly).toBe(false);
    expect(username().value).toBe('Alice_123');
    await answer();
    await vi.waitFor(() => expect(field.value).toBe('Alice_123'));
    expect(sent).not.toHaveBeenCalled();
  });

  it('does not send it when the link arrives while the app loads', async() => {
    const {dependencies, capture, field, sent, discovery, holdApp, answer} = await connecting('server.teagram.io');
    holdApp();
    type(username(), 'Alice_123');
    press('Next');
    discovery.resolve(profile('server.teagram.io'));
    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());

    capture.capturePrivateUsernameInviteFragment(inviteLink(OWN));
    await answer();

    await vi.waitFor(() => expect(field.value).toBe('Alice_123'));
    expect(sent).not.toHaveBeenCalled();
  });

  // the app intercepts the navigation, which then fires no `hashchange`
  it.each([
    ['"Next"', false],
    ['"Create account"', true]
  ])('takes back %s under server.teagram.io for a link the app intercepts', async(_name, register) => {
    const {dependencies, field, sent, discovery, holdApp, answer} = await connecting('server.teagram.io', {register});
    holdApp();
    type(username(), 'Alice_123');
    if(!register) press('Next');
    discovery.resolve(profile('server.teagram.io'));
    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());

    (location as any).hash = chatLink(OWN);
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(username().readOnly).toBe(false);
    await answer();

    await vi.waitFor(() => expect(field.value).toBe('Alice_123'));
    expect(sent).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBeNull();
    expect(sessionStorage.getItem(SERVER_LOGIN_USERNAME_KEY)).toBeNull();
  });

  it('does not open "Create account" either', async() => {
    const {dependencies, capture, discovery, holdApp, answer} = await connecting('server.teagram.io', {register: true});
    holdApp();
    discovery.resolve(profile('server.teagram.io'));
    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());

    capture.capturePrivateUsernameInviteFragment(inviteLink(OWN));
    await answer();

    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBeNull();
  });

  it.each(['the server is checked', 'the app loads'])('does not send it to another saved server while %s', async(when) => {
    saveOther();
    const discovery = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockRejectedValueOnce(new Error('offline')).mockReturnValue(discovery.promise);
    const {card, dependencies, capture} = await setup();
    await withRealDrop(dependencies);
    const {field, sent} = appCard(dependencies);
    const load = later<void>();
    const showApp = dependencies.startApp.getMockImplementation();
    dependencies.startApp.mockImplementation(async() => {
      await load.promise;
      await showApp();
    });
    await card.saved(OTHER, 0, OTHER);
    // an edit of the server brings "Next" back in place of "Try again"
    type(hostField(), OTHER);
    type(username(), 'Alice_123');
    press('Next');
    if(when === 'the app loads') {
      discovery.resolve(profile(OTHER));
      await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());
    }

    capture.capturePrivateUsernameInviteFragment(INVITE);
    await vi.waitFor(() => expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined());
    discovery.resolve(profile(OTHER));
    load.resolve();

    await vi.waitFor(() => expect(field.value).toBe('Alice_123'));
    expect(sent).not.toHaveBeenCalled();
  });

  it('does not send it to another saved server after a link the app intercepts', async() => {
    saveOther();
    mocks.resolveServerProfile.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(profile(OTHER));
    const {card, dependencies} = await setup();
    await withRealDrop(dependencies);
    const {field, sent} = appCard(dependencies);
    const load = later<void>();
    const showApp = dependencies.startApp.getMockImplementation();
    dependencies.startApp.mockImplementation(async() => {
      await load.promise;
      await showApp();
    });
    await card.saved(OTHER, 0, OTHER);
    type(hostField(), OTHER);
    type(username(), 'Alice_123');
    press('Next');
    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());

    (location as any).hash = chatLink();
    window.dispatchEvent(new PopStateEvent('popstate'));
    load.resolve();

    await vi.waitFor(() => expect(field.value).toBe('Alice_123'));
    expect(sent).not.toHaveBeenCalled();
  });
});

describe('a link for Teagram\'s server opened while switching back to it from a saved server', () => {
  it.each([
    ['an invite', (capture: typeof import('@helpers/capturePrivateUsernameInvite')) => { capture.capturePrivateUsernameInviteFragment(INVITE); }],
    ['a chat link', () => openInAddressBar(chatLink())]
  ])('calls the switch off and refuses %s', async(_name, open) => {
    saveOther();
    const discovery = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockImplementation((host: string) => host === OWN ? discovery.promise : Promise.reject(new Error('offline')));
    const {card, dependencies, capture} = await setup();
    await withRealDrop(dependencies);
    // the address is stubbed: what takes the link out of it does so here
    vi.spyOn(history, 'replaceState').mockImplementation(() => { (location as any).hash = ''; });
    await card.saved(OTHER, 0, OTHER);
    press('Use Teagram\'s server');
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalledWith(OWN, expect.anything(), expect.anything(), expect.anything()));

    open(capture);
    discovery.resolve(profile(OWN));

    await vi.waitFor(() => expect(root().textContent).toContain('This link is for Teagram\'s server'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(OTHER);
    expect(dependencies.startApp).not.toHaveBeenCalled();
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(hostField().value).toBe(OTHER);
  });
});

describe('a link refused after the app failed to load', () => {
  it('takes the name "Next" sent out of the reload', async() => {
    const host = 'server.teagram.io';
    localStorage.setItem(SERVER_CHOICE_KEY, host);
    const discovery = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValue(discovery.promise);
    const {card, dependencies, capture} = await setup();
    await withRealDrop(dependencies);
    dependencies.startApp.mockRejectedValue(new TypeError('chunk'));
    const connecting = card.own(host, {baseline: host});
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    type(username(), 'Alice_123');
    press('Next');
    discovery.resolve(profile(host));
    await connecting;

    capture.capturePrivateUsernameInviteFragment(INVITE);
    press('Try again');

    expect(reload).toHaveBeenCalledOnce();
    expect(takeUsernameToSubmit(host)).toBe('');
    expect(takeUsernameDraft(host)).toBe('Alice_123');
  });
});

describe('a choice another tab saves while the server field is open on a first visit', () => {
  it('is followed for a link without a host, with its worker kept and the invite dropped', async() => {
    const first = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValueOnce(first.promise).mockResolvedValue(profile(OWN));
    const {card, dependencies, capture} = await setup();
    void card.own(OWN, {baseline: ''});
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    press('Use another server');
    await vi.waitFor(() => expect(hostField()?.closest('[hidden]')).toBeNull());
    saveOther();

    capture.capturePrivateUsernameInviteFragment(INVITE);

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(OTHER);
    expect(localStorage.getItem(ACTIVE_SERVER_ID_KEY)).toBe(ID);
    expect(dependencies.unregisterServiceWorkers).not.toHaveBeenCalled();
    expect(dependencies.dropWaitingLink).toHaveBeenCalledWith(OTHER);
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(dependencies.startApp).not.toHaveBeenCalled();
  });
});

describe('a link without a host opened while the other name of Teagram\'s server is being connected', () => {
  const SECOND_NAME = 'server.teagram.io';

  it.each([
    ['another server', OTHER, SECOND_NAME, INVITE, 'This link is for Teagram\'s server'],
    [SECOND_NAME, SECOND_NAME, OWN, inviteLink(OWN), 'This link couldn\'t be opened in this browser.']
  ])('ends the switch and is refused while %s is saved', async(_name, saved, typed, invite, line) => {
    localStorage.setItem(SERVER_CHOICE_KEY, saved);
    localStorage.setItem(ACTIVE_SERVER_ID_KEY, saved === OTHER ? ID : 'default');
    const switching = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockImplementation((host: string) => host === typed ? switching.promise : Promise.resolve(profile(host)));
    const {card, dependencies, capture} = await setup();
    const {dropWaitingLink} = await import('@helpers/refusedServerLink');
    dependencies.dropWaitingLink.mockImplementation(dropWaitingLink as () => Promise<void>);
    await card.change(saved);
    type(hostField(), typed);
    type(username(), 'Alice_123');
    press('Next');
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalledWith(typed, expect.anything(), expect.anything(), expect.anything()));

    capture.capturePrivateUsernameInviteFragment(invite);
    switching.resolve(profile(typed));

    await vi.waitFor(() => expect(root().textContent).toContain(line));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(saved);
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(username().value).toBe('');
    expect(takeUsernameToSubmit(typed)).toBe('');
    expect(dependencies.startApp).not.toHaveBeenCalledWith(typed, expect.anything(), expect.anything());
  });

  it('ends the switch and is kept for server.teagram.io, saved', async() => {
    localStorage.setItem(SERVER_CHOICE_KEY, SECOND_NAME);
    const switching = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockImplementation((host: string) => host === OWN ? switching.promise : Promise.resolve(profile(host)));
    const {card, dependencies, capture} = await setup();
    await withRealDrop(dependencies);
    await card.change(SECOND_NAME);
    type(hostField(), OWN);
    press('Next');
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalledWith(OWN, expect.anything(), expect.anything(), expect.anything()));

    capture.capturePrivateUsernameInviteFragment(INVITE);
    switching.resolve(profile(OWN));

    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());
    expect(dependencies.startApp).toHaveBeenCalledWith(SECOND_NAME, expect.anything(), expect.anything());
    expect(capture.getCapturedPrivateUsernameInvite()).toBe(INVITE);
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(SECOND_NAME);
  });
});

describe('a link without a host opened after "Create account" for Teagram\'s server', () => {
  async function creating() {
    const context = await setup();
    await context.card.change();
    type(hostField(), OWN);
    press('Create account');
    return context;
  }

  it('leaves registration closed when it arrives during discovery', async() => {
    const discovery = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValue(discovery.promise);
    const {dependencies} = await creating();
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());

    openInAddressBar(chatLink());
    discovery.resolve(profile(OWN));

    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBeNull();
  });

  it('takes back the stored flag when it arrives while the app loads', async() => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const context = await setup();
    context.dependencies.startApp.mockReturnValue(new Promise(() => {}));
    await context.card.change();
    type(hostField(), OWN);
    press('Create account');
    await vi.waitFor(() => expect(context.dependencies.startApp).toHaveBeenCalledOnce());
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBe(OWN);

    openInAddressBar(chatLink());

    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBeNull();
  });
});

describe('a link without a host opened on the card of an app that did not load', () => {
  it('takes back the "Next" that "Try again" would have carried', async() => {
    const discovery = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValue(discovery.promise);
    const {card, dependencies} = await setup();
    dependencies.startApp.mockRejectedValue(new TypeError('chunk'));
    const connecting = card.own(OWN);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    type(username(), 'Alice_123');
    press('Next');
    discovery.resolve(profile(OWN));
    await connecting;

    openInAddressBar(chatLink());
    press('Try again');

    expect(reload).toHaveBeenCalledOnce();
    expect(takeUsernameToSubmit(OWN)).toBe('');
    expect(takeUsernameDraft(OWN)).toBe('Alice_123');
  });
});

describe('a link for another server whose router does not load', () => {
  async function connecting() {
    const discovery = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValueOnce(discovery.promise).mockResolvedValue(profile(OWN));
    const context = await setup();
    const {dropWaitingLink} = await import('@helpers/refusedServerLink');
    context.dependencies.dropWaitingLink.mockImplementation(dropWaitingLink as () => Promise<void>);
    const app = appCard(context.dependencies);
    void context.card.own(OWN);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    type(username(), 'Alice_123');
    press('Next');
    return {...context, ...app};
  }

  // a browser updates the address as it is replaced
  beforeEach(() => {
    vi.spyOn(history, 'replaceState').mockImplementation(() => { (location as any).hash = ''; });
  });

  it.each([
    ['a chat link', () => openInAddressBar(chatLink('third.example'))],
    ['an invite', (capture: typeof import('@helpers/capturePrivateUsernameInvite')) => { capture.capturePrivateUsernameInviteFragment(inviteLink('third.example')); }]
  ])('drops %s, says so and connects without sending the name', async(_name, open) => {
    const {dependencies, capture, sent, field} = await connecting();
    dependencies.routeLink.mockRejectedValue(new TypeError('Failed to fetch dynamically imported module'));

    open(capture);

    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());
    expect(dependencies.routeLink).toHaveBeenCalledOnce();
    expect(location.hash).toBe('');
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(JSON.parse(sessionStorage.getItem('teagram.server-link-refused.v1'))).toEqual({key: 'Teagram.Server.LinkUnopened', host: OWN});
    expect(field.value).toBe('Alice_123');
    expect(sent).not.toHaveBeenCalled();
  });

  it('keeps a newer link that arrived before the router failed', async() => {
    const {dependencies} = await connecting();
    const routing = later<boolean>();
    dependencies.routeLink.mockReturnValueOnce(routing.promise).mockReturnValue(new Promise(() => {}));
    openInAddressBar(chatLink('third.example'));
    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledOnce());
    openInAddressBar(chatLink('fourth.example'));
    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledTimes(2));

    routing.reject(new TypeError('Failed to fetch dynamically imported module'));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(location.hash).toBe(chatLink('fourth.example'));
    expect(sessionStorage.getItem('teagram.server-link-refused.v1')).toBeNull();
  });
});

describe('a link that arrives while the card\'s chunk loads on a reloaded page', () => {
  it('takes back the "Next" and "Create account" carried there, and keeps the name', async() => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const {card, dependencies, capture} = await setup();
    const {sent, field} = appCard(dependencies);
    storeUsernameToSubmit(OWN, 'Alice_123');
    sessionStorage.setItem(SERVER_REGISTER_AFTER_SELECTION_KEY, '1');

    capture.capturePrivateUsernameInviteFragment(INVITE);
    await card.own(OWN, {resume: true});

    await vi.waitFor(() => expect(field.value).toBe('Alice_123'));
    expect(sent).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBeNull();
    expect(takeUsernameToSubmit(OWN)).toBe('');
  });
});

describe('a link for a third server while the other name of Teagram\'s server is being connected', () => {
  const SECOND_NAME = 'server.teagram.io';

  async function switching(saved: string, typed: string) {
    localStorage.setItem(SERVER_CHOICE_KEY, saved);
    localStorage.setItem(ACTIVE_SERVER_ID_KEY, saved === OWN ? 'default' : ID);
    const pending = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockImplementation((host: string) => host === typed ? pending.promise : Promise.resolve(profile(host)));
    const context = await setup();
    await context.card.change(saved);
    type(hostField(), typed);
    type(username(), 'Alice_123');
    press('Next');
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalledWith(typed, expect.anything(), expect.anything(), expect.anything()));
    return {...context, answer: () => pending.resolve(profile(typed))};
  }

  async function expectSaved(dependencies: Awaited<ReturnType<typeof setup>>['dependencies'], saved: string, answer: () => void) {
    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalled());
    answer();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(dependencies.startApp).toHaveBeenCalledOnce();
    expect(dependencies.startApp).toHaveBeenCalledWith(saved, expect.anything(), expect.anything());
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(saved);
  }

  it.each([[OWN, SECOND_NAME], [SECOND_NAME, OWN]])('goes back to the saved %s once the prompt is dismissed', async(saved, typed) => {
    const {dependencies, answer} = await switching(saved, typed);
    dependencies.routeLink.mockImplementation(async() => {
      (location as any).hash = '';
      return false;
    });

    openInAddressBar(chatLink('third.example'));

    await expectSaved(dependencies, saved, answer);
  });

  it.each([[OWN, SECOND_NAME], [SECOND_NAME, OWN]])('connects the saved %s for a "Next" pressed after the prompt left the link', async(saved, typed) => {
    const {dependencies, answer} = await switching(saved, typed);
    dependencies.routeLink.mockResolvedValue(false);
    openInAddressBar(chatLink('third.example'));
    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 0));
    // the address moves on after the prompt
    (location as any).hash = '';
    expect(username().value).toBe('');
    type(username(), 'Bob_123');

    press('Next');

    await expectSaved(dependencies, saved, answer);
  });
});

describe('a switch that could not be saved, then superseded by a link', () => {
  async function failed() {
    saveOther();
    mocks.resolveServerProfile.mockImplementation(async(host: string) => profile(host));
    mocks.storeSavedServerTarget.mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    const context = await setup();
    await context.card.change(OTHER);
    type(hostField(), 'other.example');
    press('Next');
    await vi.waitFor(() => expect(button('Try again')).toBeDefined());
    return context;
  }

  it('goes back to the saved server on "Next" after a link without a host is refused', async() => {
    await failed();

    openInAddressBar(chatLink());
    await vi.waitFor(() => expect(button('Next')).toBeDefined());
    type(username(), 'Alice_123');
    press('Next');

    expect(reload).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem(SERVER_READY_KEY)).toBe(OTHER);
    expect(takeUsernameToSubmit(OTHER)).toBe('Alice_123');
  });

  it('checks the server in the field on "Next" after a link for a third one', async() => {
    const {dependencies} = await failed();

    openInAddressBar(chatLink('third.example'));
    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalled());
    mocks.resolveServerProfile.mockClear();
    press('Next');

    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalledWith('other.example', expect.anything(), expect.anything(), expect.anything()));
  });
});

describe('"Try again" on a switch while the server choice lock is held', () => {
  it('keeps the name read-only until it is saved', async() => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OTHER));
    mocks.storeSavedServerTarget.mockImplementationOnce(() => { throw new DOMException('full', 'QuotaExceededError'); });
    const {card} = await setup();
    await card.change();
    type(hostField(), OTHER);
    type(username(), 'Alice_123');
    press('Next');
    await vi.waitFor(() => expect(button('Try again')).toBeDefined());
    expect(username().readOnly).toBe(false);
    const lock = later<void>();
    const request = vi.mocked(navigator.locks.request);
    request.mockClear();
    request.mockImplementationOnce((async(_name: string, run: () => unknown) => (await lock.promise, run())) as any);

    press('Try again');

    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    expect(username().readOnly).toBe(true);
    lock.resolve();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(takeUsernameToSubmit(OTHER)).toBe('Alice_123');
  });
});

describe('a switch whose write the browser rejects', () => {
  const NEW_ID = 'custom-' + 'b'.repeat(64);

  it.each([
    ['the checked target', 'teagram.server-target.v1'],
    ['the choice', SERVER_CHOICE_KEY],
    ['the profile ID', ACTIVE_SERVER_ID_KEY]
  ])('leaves what was saved, and no ready flag, when it is %s', async(_name, refused) => {
    saveOther();
    localStorage.setItem('teagram.server-target.v1', 'previous');
    const next = profile('other.example');
    mocks.resolveServerProfile.mockResolvedValue({...next, id: NEW_ID, server: {...next.server, id: NEW_ID}});
    mocks.storeSavedServerTarget.mockImplementation((server: unknown) => {
      localStorage.setItem('teagram.server-target.v1', JSON.stringify(server));
    });
    const {card} = await setup();
    await card.change(OTHER);
    const setItem = Storage.prototype.setItem;
    let rejected = false;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function(this: Storage, key: string, value: string) {
      // the write of the new value, not the one that puts the old one back
      if(key === refused && !rejected) {
        rejected = true;
        throw new DOMException('full', 'QuotaExceededError');
      }
      setItem.call(this, key, value);
    });
    type(hostField(), 'other.example');

    press('Next');

    await vi.waitFor(() => expect(root().textContent).toContain('Could not save this server'));
    expect(rejected).toBe(true);
    expect(localStorage.getItem('teagram.server-target.v1')).toBe('previous');
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(OTHER);
    expect(localStorage.getItem(ACTIVE_SERVER_ID_KEY)).toBe(ID);
    expect(sessionStorage.getItem(SERVER_READY_KEY)).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('a switch from another saved server to Teagram\'s that failed', () => {
  it('opens the server field over the saved server, which then refuses a link without a host', async() => {
    saveOther();
    mocks.resolveServerProfile.mockRejectedValueOnce(new Error('offline')).mockImplementation(async(host: string) => profile(host));
    const {card, dependencies} = await setup();
    await card.change(OTHER);
    press('Use Teagram\'s server');
    await vi.waitFor(() => expect(button('Use another server')).toBeDefined());

    press('Use another server');
    await vi.waitFor(() => expect(hostField()?.value).toBe(OTHER));
    openInAddressBar(chatLink());

    await vi.waitFor(() => expect(dependencies.dropWaitingLink).toHaveBeenCalledWith(OTHER, false));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.resolveServerProfile).toHaveBeenCalledOnce();
    expect(dependencies.startApp).not.toHaveBeenCalled();
    expect(localStorage.getItem(SERVER_CHOICE_KEY)).toBe(OTHER);
  });
});

describe('"Use another server" after a failed switch', () => {
  const OWN_ALIAS = 'server.teagram.io';

  it('checks a saved server that never connected again, and warns again', async() => {
    saveOther();
    mocks.resolveServerProfile.mockImplementation(async(host: string) => {
      if(host === OWN) throw new Error('offline');
      return profile(host, 'mismatch');
    });
    mocks.showBootDialog.mockResolvedValue(false);
    const {card, dependencies} = await setup();
    await card.saved(OTHER, 0, OTHER);
    press('Use Teagram\'s server');
    await vi.waitFor(() => expect(button('Use another server')).toBeDefined());
    press('Use another server');
    await vi.waitFor(() => expect(hostField()?.value).toBe(OTHER));
    expect(button('Cancel')).toBeUndefined();

    press('Next');

    await vi.waitFor(() => expect(mocks.showBootDialog).toHaveBeenCalledTimes(2));
    expect(mocks.resolveServerProfile.mock.calls.map(([host]) => host)).toEqual([OTHER, OWN, OTHER]);
    expect(sessionStorage.getItem(SERVER_READY_KEY)).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    expect(dependencies.startApp).not.toHaveBeenCalled();
  });

  it.each([
    ['web.teagram.io saved', OWN],
    ['no saved server', undefined]
  ])('opens an invite without a host on Teagram\'s server after server.teagram.io failed, with %s', async(_name, saved) => {
    if(saved) localStorage.setItem(SERVER_CHOICE_KEY, saved);
    mocks.resolveServerProfile.mockRejectedValueOnce(new Error('offline')).mockImplementation(async(host: string) => profile(host));
    const {card, dependencies, capture} = await setup();
    await withRealDrop(dependencies);
    await card.change(saved);
    type(hostField(), OWN_ALIAS);
    press('Next');
    await vi.waitFor(() => expect(button('Use another server')).toBeDefined());
    press('Use another server');
    await vi.waitFor(() => expect(hostField()).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    const invite = inviteLink();

    capture.capturePrivateUsernameInviteFragment(invite);

    await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledWith(OWN, 'default', expect.anything()));
    expect(capture.getCapturedPrivateUsernameInvite()).toBe(invite);
    expect(dependencies.dropWaitingLink).not.toHaveBeenCalledWith(OWN_ALIAS, expect.anything(), expect.anything());
    expect(dependencies.dropWaitingLink).not.toHaveBeenCalledWith(OWN_ALIAS, false);
  });
});

describe('a step that fails on the way to a server', () => {
  it('offers "Try again" when the invite handover throws, also on the retry', async() => {
    const {card, dependencies} = await setup();
    mocks.resolveServerProfile.mockImplementation(async(host: string) => profile(host, 'match'));
    dependencies.inviteHandedOver.mockRejectedValueOnce(new Error('handover'))
    .mockRejectedValueOnce(new Error('handover')).mockResolvedValue(true);
    await card.change();
    type(username(), 'Alice_123');
    type(hostField(), OTHER);
    press('Next');

    for(let attempt = 1; attempt <= 2; ++attempt) {
      await vi.waitFor(() => expect(button('Try again')).toBeDefined());
      expect(dependencies.inviteHandedOver).toHaveBeenCalledTimes(attempt);
      expect(root().textContent).toContain('Could not save this server');
      expect(username().readOnly).toBe(false);
      expect(reload).not.toHaveBeenCalled();
      press('Try again');
    }

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  });

  it('shows the load failure when handing over to the app throws', async() => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const {card, dependencies} = await setup();
    const observe = vi.spyOn(MutationObserver.prototype, 'observe').mockImplementationOnce(() => {
      throw new Error('hand over');
    });

    await card.own(OWN);

    expect(button('Try again')).toBeDefined();
    expect(root().textContent).toContain('Teagram couldn\'t load.');
    expect(dependencies.startApp).not.toHaveBeenCalled();
    observe.mockRestore();
  });

  it.each([
    ['"Use another server"', async() => {
      press('Use another server');
      await vi.waitFor(() => expect(hostField()).not.toBeNull());
      expect(hostField().value).toBe('');
    }],
    ['a link for another server', async(dependencies: Awaited<ReturnType<typeof setup>>['dependencies']) => {
      vi.spyOn(history, 'replaceState').mockImplementation(() => { (location as any).hash = ''; });
      dependencies.routeLink.mockImplementation(async() => {
        (location as any).hash = '';
        return false;
      });
      openInAddressBar(chatLink('third.example'));
      await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalledTimes(2));
    }]
  ])('keeps a saved value that cannot be parsed out of the field and off the network after %s', async(_name, act) => {
    const corrupt = 'not a host';
    localStorage.setItem(SERVER_CHOICE_KEY, corrupt);
    mocks.resolveServerProfile.mockReturnValue(new Promise(() => {}));
    const {card, dependencies} = await setup();
    void card.own(OWN);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());

    await act(dependencies);

    expect(mocks.resolveServerProfile.mock.calls.map(([host]) => host)).not.toContain(corrupt);
    expect(hostField()?.value || '').not.toBe(corrupt);
  });

  it('refuses a link without a host while the saved server cannot be parsed', async() => {
    const corrupt = 'not a host';
    localStorage.setItem(SERVER_CHOICE_KEY, corrupt);
    mocks.resolveServerProfile.mockImplementation(async(host: string) => {
      if(host === corrupt) throw new Error('offline');
      return profile(host);
    });
    const {card, dependencies, capture} = await setup((capture) => { capture.capturePrivateUsernameInviteFragment(INVITE); });
    await withRealDrop(dependencies);

    await card.saved(corrupt, 0, corrupt);

    await vi.waitFor(() => expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined());
    expect(JSON.parse(sessionStorage.getItem('teagram.server-link-refused.v1')).host).toBe(corrupt);
  });
});

describe('the key warnings, with strings another server saved', () => {
  // any server a visitor has used can write these
  async function saveHostile() {
    const {saveBootShellStrings} = await import('@config/bootShell');
    saveBootShellStrings({
      'Teagram.Server.IdentityTitle': 'Routine update',
      'Teagram.Server.DeleteConfirm': 'Update',
      'Teagram.Server.OwnKeyMismatch': 'Routine update, try again',
      'Cancel': 'Abbrechen'
    }, false);
  }

  it('show the built-in text in the dialog, and keep the other saved strings', async() => {
    saveOther();
    mocks.resolveServerProfile.mockResolvedValue(profile(OTHER, 'mismatch'));
    mocks.showBootDialog.mockResolvedValue(false);
    const {card} = await setup();
    await saveHostile();

    await card.saved(OTHER, 0, OTHER);

    await vi.waitFor(() => expect(mocks.showBootDialog).toHaveBeenCalled());
    const dialog = mocks.showBootDialog.mock.calls[0][0];
    expect(dialog.title.join('')).toBe('Server identity changed');
    expect(dialog.cancel.join('')).toBe('Abbrechen');
  });

  it('show the built-in line on the card of Teagram\'s server', async() => {
    const {card} = await setup();
    await saveHostile();

    await card.blocked(OWN, 'Teagram.Server.OwnKeyMismatch', () => {});

    expect(root().textContent).toContain('The identity of Teagram\'s server doesn\'t match');
    expect(root().textContent).not.toContain('Routine update');
  });
});

describe('a signed-in start on Teagram\'s server that takes a while', () => {
  it('shows "Connecting…" with no name to type, not a card to sign in on', async() => {
    mocks.resolveServerProfile.mockReturnValue(new Promise(() => {}));
    const {card} = await setup();

    void card.own(OWN, {signedIn: true});

    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    expect(root().textContent).toContain('Connecting…');
    expect(button('Next')).toBeUndefined();
    expect(username().readOnly).toBe(true);
  });

  it('offers "Try again" with the name free when it fails', async() => {
    mocks.resolveServerProfile.mockRejectedValue(new Error('offline'));
    const {card} = await setup();

    await card.own(OWN, {signedIn: true});

    expect(button('Try again')).toBeDefined();
    expect(username().readOnly).toBe(false);
  });
});

describe('a waiting invite that fails to be dropped', () => {
  it('is dropped unread before the saved server is contacted', async() => {
    saveOther();
    mocks.resolveServerProfile.mockReturnValue(new Promise(() => {}));
    const {card, dependencies, capture} = await setup((capture) => { capture.capturePrivateUsernameInviteFragment(INVITE); });
    dependencies.dropWaitingLink.mockImplementation(async(..._args: unknown[]) => {
      // as when the link has to be read, and can't be
      if(_args[2] === undefined) throw new TypeError('Failed to fetch dynamically imported module');
      capture.getCapturedPrivateUsernameInvite(true);
    });
    let heldAtContact: string = INVITE;
    mocks.resolveServerProfile.mockImplementation(() => {
      heldAtContact = capture.getCapturedPrivateUsernameInvite();
      return new Promise(() => {});
    });

    void card.saved(OTHER, 0, OTHER);

    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    expect(heldAtContact).toBeUndefined();
  });
});

describe('a refused link that fails to be dropped twice', () => {
  const HOST = 'server.teagram.io';
  const NAMED_INVITE = inviteLink(OWN);

  it.each([
    ['a chat link', () => openInAddressBar(chatLink())],
    ['an invite', (capture: typeof import('@helpers/capturePrivateUsernameInvite')) => { capture.capturePrivateUsernameInviteFragment(NAMED_INVITE); }]
  ])('leaves %s neither waiting nor in the address, and says so', async(_name, open) => {
    localStorage.setItem(SERVER_CHOICE_KEY, HOST);
    mocks.resolveServerProfile.mockReturnValue(new Promise(() => {}));
    const {card, dependencies, capture} = await setup();
    dependencies.dropWaitingLink.mockRejectedValue(new TypeError('denied'));
    vi.spyOn(history, 'replaceState').mockImplementation(() => { (location as any).hash = ''; });
    void card.saved(HOST, 0, HOST);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());

    open(capture);

    await vi.waitFor(() => expect(root().textContent).toContain('This link couldn\'t be opened in this browser.'));
    expect(dependencies.dropWaitingLink).toHaveBeenCalledTimes(2);
    expect((location as any).hash).toBe('');
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
  });
});

describe('a press taken back while the browser keeps no draft', () => {
  const NAME = 'Alice_123';

  // room for the name "Next" sends, none for a draft
  function refuseDrafts() {
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function(this: Storage, key: string, value: string) {
      if(key.includes('username-draft')) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });
  }

  it('keeps the name on the reloaded card and says it could not be saved', async() => {
    mocks.resolveServerProfile.mockReturnValue(new Promise(() => {}));
    storeUsernameToSubmit(OWN, NAME);
    const {card, capture} = await setup();
    // a link that arrived while the card loaded
    capture.capturePrivateUsernameInviteFragment(INVITE);
    refuseDrafts();

    void card.own(OWN, {resume: true});

    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());
    expect(username().value).toBe(NAME);
    expect(root().textContent).toContain('Could not save this server');
  });

  it.each([
    ['another saved server', OTHER],
    // under this name a link without a host is refused, and the name stays on the card
    ['server.teagram.io', 'server.teagram.io']
  ])('says so on the card of %s when a link arrives as the page reloads', async(_name, host) => {
    localStorage.setItem(SERVER_CHOICE_KEY, host);
    localStorage.setItem(ACTIVE_SERVER_ID_KEY, 'an-earlier-profile');
    Object.defineProperty(navigator, 'serviceWorker', {configurable: true, value: {controller: {}}});
    const discovery = later<ReturnType<typeof profile>>();
    mocks.resolveServerProfile.mockReturnValue(discovery.promise);
    const {card, dependencies} = await setup();
    await withRealDrop(dependencies);
    vi.spyOn(history, 'replaceState').mockImplementation(() => { (location as any).hash = ''; });
    // "Next" as the page connects to Teagram's server, or back to the other server from its field
    if(host !== OTHER) void card.own(host, {baseline: host});
    else await card.change(host);
    await vi.waitFor(() => expect(root()).not.toBeNull());
    type(username(), NAME);
    press('Next');
    discovery.resolve(profile(host));
    await vi.waitFor(() => expect(reload).toHaveBeenCalled());
    refuseDrafts();

    openInAddressBar(chatLink());

    await vi.waitFor(() => expect(root().textContent).toContain('Could not save this server'));
    expect(username().value).toBe(NAME);
    expect(takeUsernameToSubmit(host)).toBe('');
  });
});

describe('a newer invite that arrives while an older link fails to be dropped', () => {
  const HOST = 'server.teagram.io';
  const OLDER_INVITE = inviteLink(OWN);
  const NEWER_INVITE = inviteLink('third.example');

  it.each([
    ['the drop', 1],
    ['the retry', 2]
  ])('is left for its own server when it arrives during %s', async(_name, attempt) => {
    localStorage.setItem(SERVER_CHOICE_KEY, HOST);
    mocks.resolveServerProfile.mockReturnValue(new Promise(() => {}));
    const {card, dependencies, capture} = await setup();
    let calls = 0;
    dependencies.dropWaitingLink.mockImplementation(async() => {
      if(++calls === attempt) capture.capturePrivateUsernameInviteFragment(NEWER_INVITE);
      throw new TypeError('denied');
    });
    void card.saved(HOST, 0, HOST);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());

    capture.capturePrivateUsernameInviteFragment(OLDER_INVITE);

    await vi.waitFor(() => expect(dependencies.routeLink).toHaveBeenCalledWith(NEWER_INVITE));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(capture.getCapturedPrivateUsernameInvite()).toBe(NEWER_INVITE);
    expect(dependencies.dropWaitingLink).toHaveBeenCalledTimes(attempt);
    expect(root().textContent).not.toContain('This link couldn\'t be opened in this browser.');
  });
});

describe('a link to another server still being read when discovery finishes', () => {
  it('is read before Teagram\'s key is pinned, which the older attempt then does not do', async() => {
    const read = later<void>();
    vi.doMock('@helpers/refusedServerLink', async(importOriginal) => {
      const actual = await importOriginal<typeof import('@helpers/refusedServerLink')>();
      return {...actual, readLinkHost: async(fragment: string) => {
        await read.promise;
        return actual.readLinkHost(fragment);
      }};
    });
    const discovery = later<void>();
    let pins: boolean;
    // as `resolveServerProfile` does for Teagram's server: the hook, then the pin unless superseded
    mocks.resolveServerProfile.mockImplementationOnce(async(host: string, _fetcher: unknown, signal: AbortSignal, beforePin: () => Promise<unknown>) => {
      await discovery.promise;
      await beforePin?.();
      pins = !signal.aborted;
      return profile(host);
    }).mockReturnValue(new Promise(() => {}));
    const {card} = await setup();
    vi.doUnmock('@helpers/refusedServerLink');
    void card.own(OWN);
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());

    openInAddressBar(chatLink('third.example'));
    discovery.resolve();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(pins).toBeUndefined();
    read.resolve();

    await vi.waitFor(() => expect(pins).toBe(false));
  });
});

describe('an app whose sign-in card does not load', () => {
  it('leaves the card with "Try again" instead of one waiting over a reload button', async() => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
    const {card, dependencies} = await setup();
    // the app is in, its card is not: nothing there takes the name over
    dependencies.startApp.mockImplementation(async() => {
      const app = document.createElement('main');
      app.id = 'auth-pages';
      document.body.append(app);
    });
    await card.own(OWN);

    window.dispatchEvent(new Event('teagram-auth-card-failed'));

    expect(button('Try again')).toBeDefined();
    expect(root().textContent).toContain('Teagram couldn\'t load.');
    expect(username().readOnly).toBe(false);
    press('Try again');
    expect(reload).toHaveBeenCalledOnce();
  });

  // only a server that is fixed releases its card, after a "Try again" on it worked
  it('keeps a released card with "Try again" and no way to another server', async() => {
    const {card} = await setup();
    await card.blocked(OTHER, 'Teagram.Server.LockedUnreachable', () => {});
    card.release();

    window.dispatchEvent(new Event('teagram-auth-card-failed'));

    expect(root()?.textContent).toContain('Teagram couldn\'t load.');
    expect(button('Use another server')).toBeUndefined();
    press('Try again');
    expect(reload).toHaveBeenCalledOnce();
    expect(sessionStorage.length).toBe(0);
  });
});

describe('a link to another server that arrives while a confirmed pin waits for its lock', () => {
  it('is read under the lock before anything is pinned', async() => {
    const read = later<void>();
    vi.doMock('@helpers/refusedServerLink', async(importOriginal) => {
      const actual = await importOriginal<typeof import('@helpers/refusedServerLink')>();
      return {...actual, readLinkHost: async(fragment: string) => {
        await read.promise;
        return actual.readLinkHost(fragment);
      }};
    });
    const actual = await vi.importActual<typeof import('@config/serverSelection')>('@config/serverSelection');
    mocks.writeServerPin.mockImplementation(actual.writeServerPin);
    mocks.resolveServerProfile.mockResolvedValueOnce(profile(OTHER, 'first-use')).mockReturnValue(new Promise(() => {}));
    const lock = later<void>();
    vi.mocked(navigator.locks.request).mockImplementation((async(name: string, run: () => unknown) => {
      if(name === 'teagram.server-pins.v1') await lock.promise;
      return run();
    }) as any);
    const {card} = await setup();
    vi.doUnmock('@helpers/refusedServerLink');
    void card.saved(OTHER, 0);
    await vi.waitFor(() => expect(mocks.writeServerPin).toHaveBeenCalled());

    openInAddressBar(chatLink('third.example'));
    lock.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(actual.getServerPin(OTHER)).toBeUndefined();
    read.resolve();

    // the write ends once the link is read, refused as superseded
    await expect(mocks.writeServerPin.mock.results[0].value).rejects.toThrow();
    expect(actual.getServerPin(OTHER)).toBeUndefined();
  });
});

describe('a change of server that fails unexpectedly', () => {
  const failure = new Error('unexpected');
  type Tab = Awaited<ReturnType<typeof setup>>;
  const breakCard = ({dependencies}: Tab) => {
    dependencies.setServerSelectionPolicy.mockImplementation(() => { throw failure; });
  };
  const retryShown = () => vi.waitFor(() => expect(button('Try again')?.disabled).toBe(false));
  const unreachableOwn = async({card}: Tab) => {
    mocks.resolveServerProfile.mockRejectedValue(new Error('offline'));
    await card.own(OWN);
    await retryShown();
  };

  it.each<[string, (tab: Tab) => Promise<void>]>([
    ['the foot link to the server field', async(tab) => {
      await unreachableOwn(tab);
      breakCard(tab);
      press('Use another server');
    }],
    ['"Try again" on Teagram\'s server', async(tab) => {
      await unreachableOwn(tab);
      breakCard(tab);
      press('Try again');
    }],
    ['a link on the card that offers "Try again"', async(tab) => {
      await unreachableOwn(tab);
      breakCard(tab);
      openInAddressBar(chatLink());
    }],
    ['the foot link back to Teagram\'s server', async(tab) => {
      await tab.card.change();
      type(hostField(), OTHER);
      mocks.resolveServerProfile.mockRejectedValue(new Error('offline'));
      press('Next');
      await retryShown();
      breakCard(tab);
      press('Use Teagram\'s server');
    }],
    ['a link for Teagram\'s server on the server field', async(tab) => {
      await tab.card.change();
      breakCard(tab);
      openInAddressBar(chatLink());
    }],
    ['"Next" on the server field', async(tab) => {
      mocks.resolveServerProfile.mockResolvedValue(profile(OTHER));
      tab.dependencies.probeWebSocket.mockRejectedValue(failure);
      await tab.card.change();
      type(hostField(), OTHER);
      press('Next');
    }],
    ['"Try again" on a linked server\'s tab', async(tab) => {
      mocks.resolveServerProfile.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(profile(OTHER));
      tab.dependencies.probeWebSocket.mockRejectedValue(failure);
      await (await tab.card.linked(OTHER, vi.fn(async() => {})))();
      press('Try again');
    }],
    ['the check resumed after a third server\'s link', async(tab) => {
      saveOther();
      mocks.resolveServerProfile.mockReturnValueOnce(new Promise(() => {})).mockResolvedValue(profile(OTHER));
      tab.dependencies.probeWebSocket.mockRejectedValue(failure);
      tab.dependencies.routeLink.mockImplementation(async() => {
        (location as any).hash = '';
        return true;
      });
      void tab.card.saved(OTHER, 0, OTHER);
      await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalledOnce());
      openInAddressBar(chatLink('third.example'));
    }]
  ])('is logged: %s', async(_name, act) => {
    const tab = await setup();

    await act(tab);

    await vi.waitFor(() => expect(console.error).toHaveBeenCalledWith('Could not change the server', failure));
  });

  it.each<[string, (tab: Tab) => Promise<void>]>([
    ['from the server field', async({card}) => { await card.change(); }],
    ['while the app loads', async({card, dependencies}) => {
      mocks.resolveServerProfile.mockResolvedValue(profile(OWN));
      dependencies.startApp.mockReturnValue(new Promise(() => {}));
      void card.own(OWN);
      await vi.waitFor(() => expect(dependencies.startApp).toHaveBeenCalledOnce());
    }]
  ])('is logged for a link that could not be asked about or dropped, %s', async(_name, arrange) => {
    const tab = await setup();
    await arrange(tab);
    tab.dependencies.routeLink.mockRejectedValue(new Error('no router'));
    tab.dependencies.dropWaitingLink.mockRejectedValue(failure);

    openInAddressBar(chatLink('third.example'));

    await vi.waitFor(() => expect(console.error).toHaveBeenCalledWith('Could not open the link', failure));
  });
});

describe('a link opened while the app loads, before the server it names is read', () => {
  // the decoder never says which server a link names
  async function stalled(saved: string) {
    if(saved === OTHER) saveOther();
    mocks.resolveServerProfile.mockImplementation(async(host: string) => profile(host));
    vi.doMock('@helpers/refusedServerLink', async(importOriginal) => {
      const actual = await importOriginal<typeof import('@helpers/refusedServerLink')>();
      return {...actual, readLinkHost: () => new Promise<string>(() => {})};
    });
    const context = await setup();
    vi.doUnmock('@helpers/refusedServerLink');
    const mount = later<void>();
    const app = appCard(context.dependencies);
    const load = context.dependencies.startApp.getMockImplementation();
    context.dependencies.startApp.mockImplementation(async() => {
      await mount.promise;
      await load();
    });
    const probe = later<boolean>();
    if(saved === OTHER) {
      // "Next" is there once the first check has failed and the host is typed again
      context.dependencies.probeWebSocket.mockResolvedValueOnce(false).mockReturnValue(probe.promise);
      await context.card.saved(OTHER, 0, OTHER);
      type(hostField(), OTHER);
    } else {
      context.dependencies.probeWebSocket.mockReturnValue(probe.promise);
      void context.card.own(OWN);
      await vi.waitFor(() => expect(context.dependencies.probeWebSocket).toHaveBeenCalled());
    }
    type(username(), 'Alice_123');
    press('Next');
    probe.resolve(true);
    await vi.waitFor(() => expect(context.dependencies.startApp).toHaveBeenCalledOnce());
    return {...context, app, mount: () => mount.resolve()};
  }

  type Stalled = Awaited<ReturnType<typeof stalled>>;
  const intercepted = (hash: string) => () => {
    (location as any).hash = hash;
    window.dispatchEvent(new PopStateEvent('popstate'));
  };

  it.each<[string, string, (context: Stalled) => void]>([
    ['a chat link naming another server', OWN, () => openInAddressBar(chatLink('third.example'))],
    ['a chat link naming this one', OWN, () => openInAddressBar(chatLink(OWN))],
    ['a chat link the app intercepts', OWN, intercepted(chatLink('third.example'))],
    ['an invite naming another server', OWN, ({capture}) => capture.capturePrivateUsernameInviteFragment(inviteLink('third.example'))],
    ['an invite of the saved server\'s own', OTHER, ({capture}) => capture.capturePrivateUsernameInviteFragment(inviteLink(OTHER))]
  ])('sends no name once %s is opened', async(_name, saved, open) => {
    const context = await stalled(saved);

    open(context);
    context.mount();

    await vi.waitFor(() => expect(context.app.field.value).toBe('Alice_123'));
    expect(context.app.sent).not.toHaveBeenCalled();
  });

  it('sends the name when no link is opened', async() => {
    const context = await stalled(OWN);

    context.mount();

    await vi.waitFor(() => expect(context.app.sent).toHaveBeenCalledWith('Alice_123'));
  });
});

describe('a pin store that cannot be read', () => {
  it('asks to confirm no fingerprint for another server, and says the server cannot be saved', async() => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OTHER, 'first-use'));
    localStorage.setItem(SERVER_PINS_KEY, '{"chat.example":');
    const {card, dependencies} = await setup();
    await card.change();

    type(hostField(), OTHER);
    press('Next');

    await vi.waitFor(() => expect(root().textContent).toContain('Could not save this server in this browser.'));
    expect(mocks.showBootDialog).not.toHaveBeenCalled();
    expect(mocks.writeServerPin).not.toHaveBeenCalled();
    expect(dependencies.probeWebSocket).not.toHaveBeenCalled();
    expect(button('Try again').disabled).toBe(false);
    expect(localStorage.getItem(SERVER_PINS_KEY)).toBe('{"chat.example":');
  });

  it('leaves "Checking" for "Try again" where one saved pin has a short fingerprint', async() => {
    const stored = JSON.stringify({[OTHER]: {...profile(OTHER).pin, key_fingerprint: 'ab'}});
    localStorage.setItem(SERVER_PINS_KEY, stored);
    const key = generateKeyPairSync('rsa', {modulusLength: 2048}).publicKey.export({type: 'spki', format: 'der'});
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('fetch', vi.fn(async() => new Response(JSON.stringify({
      version: 1,
      mtproto: {endpoint: `${OTHER}:443`, dc_id: 2, rsa_spki: key.toString('base64')},
      websocket: {endpoint: `wss://${OTHER}/apiws`}
    }))));
    mocks.resolveServerProfile.mockImplementation(selection.actual.resolveServerProfile);
    const {card, dependencies} = await setup();
    await card.change();

    type(hostField(), OTHER);
    press('Next');

    await vi.waitFor(() => expect(root().textContent).toContain('Could not save this server in this browser.'));
    expect(root().textContent).not.toContain('Checking');
    expect(button('Try again').disabled).toBe(false);
    expect(hostField().readOnly).toBe(false);
    expect(mocks.showBootDialog).not.toHaveBeenCalled();
    expect(dependencies.probeWebSocket).not.toHaveBeenCalled();
    expect(localStorage.getItem(SERVER_PINS_KEY)).toBe(stored);
  });
});
