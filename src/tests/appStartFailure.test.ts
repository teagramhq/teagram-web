import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@lib/apiManagerProxy', () => ({default: {
  sendEnvironment: () => {},
  loadAllStates: async() => ({1: {state: {authState: {_: 'authStateSignIn'}}, resetStorages: new Set()}}),
  sendAllStates: async() => {},
  hasSomeonePremium: async() => false,
  onLanguageChange: () => {}
}}));
vi.mock('@environment/imageMimeTypesSupport', () => ({default: new Set<string>(), IMAGE_MIME_TYPES_SUPPORTED_PROMISE: Promise.resolve([] as string[])}));
vi.mock('@lib/getProxiedManagers', () => ({default: () => ({rootScope: {getPremium: async() => false}})}));
vi.mock('@helpers/preventDeadlock', () => ({preventCrossTabDynamicImportDeadlock: async() => {}}));
vi.mock('@components/passcodeLock/passcodeLockScreenController', () => ({default: {waitForUnlock: async(run: () => unknown) => run()}}));
vi.mock('@lib/singleInstance', () => ({default: {addEventListener: () => {}, start: async() => {}}}));
vi.mock('@lib/commonStateStorage', () => ({default: {get: async(): Promise<void> => {}}}));
vi.mock('@components/chat/bubbles/chatBackground', () => ({default: {attach: () => {}, setBackground: () => {}}}));
vi.mock('@helpers/themeController', () => ({default: {setThemeListener: () => {}, isNight: () => false}}));
vi.mock('@lib/accounts/accountController', () => ({default: {
  getAccountNumbers: async(): Promise<number[]> => [],
  getFreeAccountNumber: async() => 1
}}));
vi.mock('@lib/telegramMeWebManager', () => ({default: {setAuthorized: () => {}}}));
vi.mock('@lib/webPushApiManager', () => ({default: {unsubscribe: () => {}}}));
vi.mock('@lib/langPack', async(importOriginal) => {
  const actual = await importOriginal<typeof import('@lib/langPack')>();
  Object.assign(actual.default, {
    getCacheLangPackAndApply: async() => ({lang_code: 'en', localVersion: 0}),
    getLastRequestedLangCode: () => 'en',
    getLocalVersion: () => 0,
    getLangPackAndApply: async(): Promise<void> => {},
    setTimeFormat: () => {},
    // as with a pack that did not load
    format: (key: string) => key
  });
  return {...actual, checkLangPackForUpdates: () => {}};
});

vi.mock('@config/serverSelection', async(importOriginal) => ({
  ...await importOriginal<typeof import('@config/serverSelection')>(),
  resolveServerProfile: async(host: string) => {
    await connection;
    const pin = {host, endpoint: `wss://${host}/apiws`, dc_id: 2, key_fingerprint: 'a'.repeat(64)};
    const server = {host, id: 'custom-' + 'a'.repeat(64), target: {mode: 'private', endpoint: pin.endpoint}, pin};
    return {id: 'default', server, pin, pinState: 'match'};
  },
  storeSavedServerTarget: () => {}
}));
vi.mock('@components/putPreloader', () => ({putPreloader: (element: Element) => element.append(document.createElement('svg'))}));
vi.mock('@/pages/bootstrapIm', () => ({bootstrapIm: async() => {}, importAppTopLevel: async() => {}}));

let connection: Promise<void>;

const root = () => document.querySelector<HTMLElement>('#auth-pages');
const username = () => root().querySelector<HTMLInputElement>('input[aria-label="Username"]');
const button = (label: string) => [...root().querySelectorAll('button')]
.find((element) => element.textContent === label && !element.closest('[hidden]') && !element.hidden);

afterEach(() => {
  vi.doUnmock('@/pages/mountAuthFlow');
  vi.doUnmock('@/pages/backToPreviousAccount');
  vi.doUnmock('@/pages/cards/PrivateSignInCard');
  vi.doUnmock('@config/mtprotoTarget');
  vi.resetModules();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  document.body.replaceChildren();
  document.body.classList.remove('has-auth-pages');
});

const reloadButton = () => [...document.querySelectorAll('button')]
.find((element) => element.textContent === 'Reload Page');

// One mock a path: two queued for the same one resolve in either order, and the last to resolve wins
function mockStartChunks(failing: string) {
  if(failing !== '@/pages/mountAuthFlow') vi.doMock('@/pages/mountAuthFlow', () => ({mountAuthFlow: () => {}}));
  vi.doMock(failing, () => { throw new TypeError('chunk'); });
}

// a site locked to one server and a resumed start load the app with no card of their own
describe('an app that fails to start with no card waiting for it', () => {
  it.each([
    ['@/pages/mountAuthFlow'],
    ['@/pages/backToPreviousAccount']
  ])('offers a reload when %s does not load', async(path) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    document.body.classList.add('has-auth-pages');
    mockStartChunks(path);
    const controller = (await import('@components/appNavigationController')).default;
    const reload = vi.spyOn(controller, 'reload').mockImplementation(() => {});

    await import('../index');

    await vi.waitFor(() => expect(reloadButton()).toBeDefined(), {timeout: 60_000});
    reloadButton().click();
    expect(reload).toHaveBeenCalledOnce();
  }, 120_000);
});

// a card drawn before the app hands over to the app's, and waits for it
describe('an app that does not get as far as its sign-in card', () => {
  it.each([
    ['@/pages/mountAuthFlow'],
    ['@/pages/backToPreviousAccount']
  ])('gives the name back with "Try again" when %s does not load', async(path) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {request: async(_name: string, run: () => unknown) => run()}
    });
    document.body.classList.add('has-auth-pages');
    mockStartChunks(path);
    let connect: () => void;
    connection = new Promise<void>((resolve) => connect = resolve);

    const {createServerCard} = await import('../bootstrapServerCard');
    const card = createServerCard({
      startupCaptures: undefined,
      setServerSelectionPolicy: () => {},
      probeWebSocket: async() => true,
      unregisterServiceWorkers: async() => {},
      dropWaitingLink: async() => {},
      addingAccount: () => false,
      routeLink: async() => true,
      inviteHandedOver: async() => true,
      startApp: async() => { await import('../index'); }
    });
    const connecting = card.own('web.teagram.io');
    await vi.waitFor(() => expect(username()).toBeTruthy());
    username().value = 'alice_123';
    username().dispatchEvent(new Event('input', {bubbles: true}));
    button('Next').click();
    expect(username().readOnly).toBe(true);
    connect();
    await connecting;

    await vi.waitFor(() => expect(button('Try again')).toBeDefined(), {timeout: 60_000});
    expect(root().textContent).toContain('Teagram couldn\'t load.');
    expect(username().readOnly).toBe(false);
    expect(username().value).toBe('alice_123');
    expect(reloadButton()).toBeUndefined();
  }, 120_000);
});

// a linked or account tab takes its invite before the app is in: only a card can say how to get it back
describe('a tab that has taken its invite, whose app loads and shows no sign-in card', () => {
  it.each([
    ['@/pages/mountAuthFlow'],
    ['@/pages/cards/PrivateSignInCard']
  ])('puts the card that says so in place of the reload button when %s does not load', async(path) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {request: async(_name: string, run: () => unknown) => run()}
    });
    document.body.classList.add('has-auth-pages');
    const failedImport = vi.fn();
    vi.doMock(path, () => {
      failedImport();
      throw new TypeError('chunk');
    });
    if(path !== '@/pages/mountAuthFlow') {
      // a private server's build, whose sign-in card is the private one
      vi.doMock('@config/mtprotoTarget', async(importOriginal) => ({
        ...await importOriginal<typeof import('@config/mtprotoTarget')>(),
        isPrivateMtprotoTarget: () => true
      }));
      // the real host, mounted without `mountAuthFlow`, whose hot-update bookkeeping a test run lacks
      vi.doMock('@/pages/mountAuthFlow', async() => {
        const {createComponent, render} = await import('solid-js/web');
        const {default: AuthCardsHost} = await import('@/pages/AuthCardsHost');
        const {navigateAuth} = await import('@/pages/authFlow');
        return {mountAuthFlow: (_state: unknown, options: Parameters<typeof AuthCardsHost>[0]) => {
          navigateAuth({name: 'signIn'});
          render(() => createComponent(AuthCardsHost, options), document.body);
        }};
      });
    }

    const {capturePrivateUsernameInviteFragment} = await import('@helpers/capturePrivateUsernameInvite');
    const {createServerCard} = await import('../bootstrapServerCard');
    const card = createServerCard({
      startupCaptures: undefined,
      setServerSelectionPolicy: () => {},
      probeWebSocket: async() => true,
      unregisterServiceWorkers: async() => {},
      dropWaitingLink: async() => {},
      addingAccount: () => false,
      routeLink: async() => true,
      inviteHandedOver: async() => true,
      startApp: async() => {}
    });
    await card.standBy('chat.example');
    expect(root()).toBeNull();
    capturePrivateUsernameInviteFragment('#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f');

    await import('../index');

    await vi.waitFor(() => expect(document.body.textContent)
    .toContain('Teagram couldn\'t load. Try again, then open your invite link again.'), {timeout: 60_000});
    expect(failedImport).toHaveBeenCalled();
    expect(button('Try again')).toBeDefined();
    expect(reloadButton()).toBeUndefined();
  }, 120_000);
});
