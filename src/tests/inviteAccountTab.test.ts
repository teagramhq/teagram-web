import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {OwnServerKeyError} from '@config/serverSelection';
import {CROSS_SERVER_PROFILE_CONTEXT_KEY} from '@config/serverHost';
import {decodeV1InviteSecret} from '@/lib/fragmentLink';
import {createInviteTab} from './helpers/inviteTab';

const mocks = vi.hoisted(() => ({
  resolveServerProfile: vi.fn(),
  toast: vi.fn(),
  toastNew: vi.fn()
}));

vi.mock('@config/serverSelection', async(importOriginal) => ({
  ...await importOriginal<typeof import('@config/serverSelection')>(),
  resolveServerProfile: mocks.resolveServerProfile,
  isServerSelectionOrigin: () => true
}));
vi.mock('@config/serverContext', async(importOriginal) => ({
  ...await importOriginal<typeof import('@config/serverContext')>(),
  getActiveServerHost: () => 'web.teagram.io',
  getActiveServerPin: () => ({host: 'web.teagram.io', endpoint: 'wss://web.teagram.io/apiws', dc_id: 2, key_fingerprint: 'a'.repeat(64)}),
  getRuntimeServerId: () => 'default'
}));
vi.mock('@lib/accounts/accountController', () => ({default: {getTotalAccounts: async() => 1}}));
vi.mock('@lib/apiManagerProxy', () => ({default: {hasSomeonePremium: async() => true}}));
vi.mock('@components/confirmationPopup', () => ({default: async(options: {onConfirmClick?: () => void}) => options.onConfirmClick?.()}));
// as the sidebar adds an account for an invite
vi.mock('@components/sidebarLeft', () => ({default: {
  addAccount: async(_event: undefined, _forceSameTab: boolean, _hash: string, handoff: import('@helpers/privateUsernameInviteHandoff').PrivateUsernameInviteAccountHandoff) => {
    const {changeAccountWithPrivateInviteHandoff} = await import('@lib/accounts/changeAccount');
    if(await changeAccountWithPrivateInviteHandoff(2, handoff)) return 'added';
    handoff.cancel();
    return 'handoff-failed';
  }
}}));
vi.mock('@components/toast', () => ({toast: mocks.toast, toastNew: mocks.toastNew}));
vi.mock('@helpers/themeController', () => ({default: {setThemeListener: vi.fn()}}));
vi.mock('@components/putPreloader', () => ({putPreloader: (element: Element) => element.append(document.createElement('svg'))}));
vi.mock('@environment/touchSupport', () => ({default: true}));

const OWN = 'web.teagram.io';
const OTHER = 'chat.example';
const INVITE = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
const SECRET = decodeV1InviteSecret(INVITE)!;
const LOAD_FAILED = 'Teagram couldn\'t load. Try again, then open your invite link again.';

function profile(host: string, id: string) {
  const pin = {host, endpoint: `wss://${host}/apiws`, dc_id: 2, key_fingerprint: 'a'.repeat(64)};
  const server = {host, id, target: {mode: 'private', endpoint: pin.endpoint}, pin, spkiFingerprint: 'a'.repeat(64), guestSignUpEnabled: false};
  return {id, server, pin, pinState: 'match'};
}

const sockets: string[] = [];
class OpeningSocket extends EventTarget {
  static CLOSING = 2;
  readyState = 1;

  constructor(url: string) {
    super();
    sockets.push(url);
    queueMicrotask(() => this.dispatchEvent(new Event('open')));
  }

  close() {
    this.readyState = 3;
  }
}

const card = () => document.querySelector<HTMLElement>('#auth-pages');
const button = (label: string) => [...card()?.querySelectorAll('button') || []]
.find((element) => element.textContent === label && !element.closest('[hidden]') && !element.hidden);

let account: ReturnType<typeof createInviteTab>;

// the first import of these takes longer on a busy machine than a test may
beforeAll(async() => {
  await import('@/bootstrap');
  await import('@/bootstrapServerCard');
  await import('@/pages/privateUsernameInviteFlow');
  await import('@lib/accounts/changeAccount');
  await import('@lib/crossServerFragmentBoot');
  await import('@/lang');
}, 120_000);

beforeEach(() => {
  account = createInviteTab();
  sockets.length = 0;
  vi.stubGlobal('open', account.open);
  vi.stubGlobal('WebSocket', OpeningSocket);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  document.body.classList.add('has-auth-pages');
});

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock('../index');
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.values(mocks).forEach((mock) => mock.mockReset());
  account.leave();
  // what a tab's start leaves on its window, which the next one must not read
  Object.keys(window).filter((key) => key.startsWith('__TEAGRAM_') || key.startsWith('__teagram'))
  .forEach((key) => delete (window as any)[key]);
  localStorage.clear();
  sessionStorage.clear();
  document.body.replaceChildren();
  document.body.classList.remove('has-auth-pages');
});

// the signed-in app: the visitor agrees to add an account for the invite. `done` settles with the handoff
async function sendFromSignedInApp() {
  const {handleSignedInInviteLink} = await import('@/pages/privateUsernameInviteFlow');
  let settled = false;
  const done = handleSignedInInviteLink(SECRET, 'v1').then(() => { settled = true; });
  await vi.waitFor(() => expect(account.tab.location.replace).toHaveBeenCalled());
  return {done, settled: () => settled};
}

async function start() {
  // the tab's own document
  vi.resetModules();
  const {startBootstrap} = await import('@/bootstrap');
  await startBootstrap();
}

const inviteSent = () => expect.objectContaining({type: 'invite-secret'});

describe('the account tab for an invite, with an unlisted key of Teagram\'s server', () => {
  it('leaves the invite with its sender, and opens nothing until a listed key passes on "Try again"', async() => {
    const importApp = vi.fn();
    vi.doMock('../index', () => (importApp(), {}));
    mocks.resolveServerProfile
    .mockRejectedValueOnce(new OwnServerKeyError('b'.repeat(64)))
    .mockResolvedValue(profile(OWN, 'default'));
    vi.useFakeTimers();
    const sent = await sendFromSignedInApp();
    account.arrive('/?account=2');

    await start();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(card().textContent).toContain('doesn\'t match the one this page expects');
    expect(account.tab.close).not.toHaveBeenCalled();
    expect(account.tab.postMessage).not.toHaveBeenCalled();
    expect(sockets).toEqual([]);
    expect(importApp).not.toHaveBeenCalled();
    expect(sent.settled()).toBe(false);

    button('Try again').click();
    await vi.waitFor(() => expect(importApp).toHaveBeenCalledOnce());
    await sent.done;

    expect(sockets).toEqual([`wss://${OWN}/apiws`]);
    expect(account.tab.postMessage).toHaveBeenCalledExactlyOnceWith(inviteSent(), expect.any(String));
    expect(account.tab.close).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(mocks.toastNew).not.toHaveBeenCalled();
  });
});

// what the app does when its first card does not come, as `index.ts` and `AuthCardsHost` report it
async function appWithoutItsCard() {
  const app = document.createElement('main');
  app.id = 'app-pages';
  document.body.append(app);
  const unclaimed = window.dispatchEvent(new Event('teagram-auth-card-failed', {cancelable: true}));
  app.dataset.unclaimed = String(unclaimed);
}

const tabs = [
  ['an account tab', async() => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN, 'default'));
    await sendFromSignedInApp();
    account.arrive('/?account=2');
  }],
  ['a linked tab', async() => {
    mocks.resolveServerProfile.mockResolvedValue(profile(OTHER, 'custom-' + 'a'.repeat(64)));
    const {preparePrivateUsernameInviteAccountHandoff} = await import('@helpers/privateUsernameInviteHandoff');
    const handoff = preparePrivateUsernameInviteAccountHandoff(SECRET, window, {targetHost: OTHER});
    void handoff.transferTo(new URL('/?__tg_cross_server_profile=1', location.origin));
    sessionStorage.setItem(CROSS_SERVER_PROFILE_CONTEXT_KEY, JSON.stringify({host: OTHER, ready: true}));
    account.arrive('/?__tg_cross_server_profile=1');
  }]
] as const;

describe.each(tabs)('%s that has taken its invite', (_name, send) => {
  async function expectFixedCard() {
    await vi.waitFor(() => expect(card()?.textContent).toContain(LOAD_FAILED));
    expect(account.tab.postMessage).toHaveBeenCalledExactlyOnceWith(inviteSent(), expect.any(String));
    const reload = vi.fn();
    vi.stubGlobal('location', {reload});
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reload).not.toHaveBeenCalled();
    button('Try again').click();
    expect(reload).toHaveBeenCalledOnce();
    expect(button('Use another server')).toBeUndefined();
  }

  it('hands the invite to the app\'s card, and leaves nothing of its own on the page', async() => {
    vi.doMock('../index', () => {
      const app = document.createElement('main');
      app.id = 'auth-pages';
      app.append(document.createElement('input'));
      document.body.append(app);
      return {};
    });
    await send();

    await start();
    const capture = await import('@helpers/capturePrivateUsernameInvite');

    await vi.waitFor(() => expect(capture.getCapturedPrivateUsernameInvite()).toBeDefined());
    await vi.waitFor(() => expect(capture.isPrivateUsernameInviteReserved(capture.getCapturedPrivateUsernameInvite())).toBe(false));
    // the app's card failing later than its mount is the app's to tell
    const unclaimed = window.dispatchEvent(new Event('teagram-auth-card-failed', {cancelable: true}));
    expect(unclaimed).toBe(true);
    expect(document.querySelectorAll('#auth-pages')).toHaveLength(1);
    expect(document.body.textContent).toBe('');
  });

  it('says on the fixed card that the app did not load, and reloads only on request', async() => {
    vi.doMock('../index', () => { throw new TypeError('chunk'); });
    await send();

    await start();

    await expectFixedCard();
    expect(document.querySelector('.server-picker')).toBeNull();
  });

  it('says so too when the app loads and its first card does not', async() => {
    vi.doMock('../index', () => (appWithoutItsCard(), {}));
    await send();

    await start();

    await expectFixedCard();
    expect(document.querySelector<HTMLElement>('#app-pages').dataset.unclaimed).toBe('false');
  });
});
