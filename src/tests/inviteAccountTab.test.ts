import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {OwnServerKeyError} from '@config/serverSelection';
import {CROSS_SERVER_PROFILE_CONTEXT_KEY} from '@config/serverHost';
import {decodeV1InviteSecret} from '@/lib/fragmentLink';
import {RETRYABLE_INVITE_HANDOFF_TIMEOUT_MS} from '@helpers/capturePrivateUsernameInvite';
import {createInviteTab} from './helpers/inviteTab';
import {chatLink, encodeFragmentLink, inviteLink} from './helpers/fragmentLink';

const mocks = vi.hoisted(() => ({
  getRuntimeServerId: vi.fn(),
  resolveServerProfile: vi.fn(),
  getActiveServerHost: vi.fn(),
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
  getActiveServerHost: mocks.getActiveServerHost,
  getActiveServerPin: () => profile(mocks.getActiveServerHost(), 'default').pin,
  getRuntimeServerId: mocks.getRuntimeServerId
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
  mocks.getRuntimeServerId.mockReturnValue('default');
  mocks.getActiveServerHost.mockReturnValue(OWN);
  sockets.length = 0;
  vi.stubGlobal('open', account.open);
  vi.stubGlobal('WebSocket', OpeningSocket);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  document.body.classList.add('has-auth-pages');
});

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock('../index');
  vi.doUnmock('@lib/reservedInviteAccountProfile');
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
async function sendFromSignedInApp(inviteHost?: string) {
  const {handleSignedInInviteLink} = await import('@/pages/privateUsernameInviteFlow');
  let settled = false;
  const done = handleSignedInInviteLink(SECRET, 'v1', inviteHost).then(() => { settled = true; });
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
const inviteDropped = () => expect.objectContaining({type: 'invite-secret-superseded'});

// the app, as its registration form takes the invite. `taken` answers what it got
function appTakingTheInvite() {
  const taken = vi.fn(async() => (await import('@/pages/privateUsernameInvite')).takePrivateUsernameV1InviteFragment());
  vi.doMock('../index', () => (taken(), {}));
  return taken;
}

// a link the visitor opens in this tab. An invite is handed to the capture itself: its listeners on the
// window stay those of the first document a test file starts
async function openLink(fragment: string) {
  const capture = await import('@helpers/capturePrivateUsernameInvite');
  if(capture.capturePrivateUsernameInviteFragment(fragment)) return;
  location.hash = fragment;
  await new Promise((resolve) => setTimeout(resolve, 20));
}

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

  it('registers nothing with the invite after a chat link is opened, which stays pending', async() => {
    const taken = appTakingTheInvite();
    mocks.resolveServerProfile
    .mockRejectedValueOnce(new OwnServerKeyError('b'.repeat(64)))
    .mockResolvedValue(profile(OWN, 'default'));
    const sent = await sendFromSignedInApp();
    account.arrive('/?account=2');
    await start();
    await vi.waitFor(() => expect(button('Try again')).toBeDefined());

    await openLink(chatLink());
    button('Try again').click();
    await vi.waitFor(() => expect(taken).toHaveBeenCalledOnce());
    await sent.done;

    expect(await taken.mock.results[0].value).toBeUndefined();
    expect(location.hash).toBe(chatLink());
    // dropped, not rejected: a rejected invite has its sender close this tab
    expect(account.sender.postMessage).toHaveBeenCalledExactlyOnceWith(inviteDropped(), expect.any(String));
    expect(account.tab.postMessage).not.toHaveBeenCalled();
    expect(account.tab.close).not.toHaveBeenCalled();
    expect(mocks.toastNew).not.toHaveBeenCalled();
  });

  it('keeps no slot for a link opened after the invite was rejected', async() => {
    mocks.resolveServerProfile.mockResolvedValue({...profile(OWN, 'default'), pinState: 'mismatch'});
    await sendFromSignedInApp();
    account.arrive('/?account=2');
    await start();
    await vi.waitFor(() => expect(button('Try again')).toBeDefined());
    expect(window.name).toBe('');

    await openLink(chatLink());

    // an empty slot kept for no invite would be signed in to, past the accounts after it
    const capture = await import('@helpers/capturePrivateUsernameInvite');
    expect(capture.isInviteReservedSlot()).toBe(false);
  });

  it('keeps the tab of a newer invite past the older one\'s timeout', async() => {
    mocks.resolveServerProfile.mockRejectedValue(new OwnServerKeyError('b'.repeat(64)));
    vi.useFakeTimers();
    const sent = await sendFromSignedInApp();
    account.arrive('/?account=2');
    await start();
    await vi.advanceTimersByTimeAsync(1_000);

    await openLink(inviteLink(OWN));
    await vi.advanceTimersByTimeAsync(RETRYABLE_INVITE_HANDOFF_TIMEOUT_MS);
    await sent.done;

    expect(account.tab.close).not.toHaveBeenCalled();
    expect(window.name).toBe('');
    // the slot stays this invite's, though the tab no longer carries the older one's name
    const capture = await import('@helpers/capturePrivateUsernameInvite');
    expect(capture.isInviteReservedSlot()).toBe(true);
    expect(account.sender.postMessage).toHaveBeenCalledExactlyOnceWith(inviteDropped(), expect.any(String));
    expect(account.tab.postMessage).not.toHaveBeenCalled();
    expect(mocks.toastNew).not.toHaveBeenCalled();
  });
});

describe('the account tab for an invite without a host, added on server.teagram.io', () => {
  it('is handed the invite, which stays out of addresses and storage', async() => {
    const host = 'server.teagram.io';
    const id = 'custom-' + 'a'.repeat(64);
    const taken = appTakingTheInvite();
    mocks.getActiveServerHost.mockReturnValue(host);
    mocks.getRuntimeServerId.mockReturnValue(id);
    mocks.resolveServerProfile.mockResolvedValue(profile(host, id));
    const stored = vi.spyOn(Storage.prototype, 'setItem');
    const addressed = [vi.spyOn(history, 'replaceState'), vi.spyOn(history, 'pushState')];
    const sent = await sendFromSignedInApp();
    account.arrive('/?account=2');

    await start();
    await sent.done;

    await vi.waitFor(() => expect(taken).toHaveBeenCalledOnce());
    const invite = await taken.mock.results[0].value;
    expect(invite).toMatch(/^#~R/);
    expect(decodeV1InviteSecret(invite)).toBe(SECRET);
    expect(mocks.resolveServerProfile).toHaveBeenCalledWith(host);
    expect(mocks.toastNew).not.toHaveBeenCalled();
    const places = JSON.stringify([
      account.open.mock.calls,
      account.tab.location.replace.mock.calls,
      addressed.flatMap((spy) => spy.mock.calls),
      stored.mock.calls,
      {...localStorage},
      {...sessionStorage},
      location.href
    ]);
    // what is stored does pass through the spy
    expect(places).toContain(host);
    expect(places).not.toContain(SECRET);
    expect(places).not.toContain(invite.slice(2));
  });
});

describe('the account tab for an invite, with a changed key of another server', () => {
  it('stays open on the warning, while its sender drops the invite at once', async() => {
    const id = 'custom-' + 'a'.repeat(64);
    const changed = profile(OTHER, id);
    mocks.getActiveServerHost.mockReturnValue(OTHER);
    mocks.getRuntimeServerId.mockReturnValue(id);
    mocks.resolveServerProfile.mockResolvedValue({
      ...changed,
      server: {...changed.server, spkiFingerprint: 'b'.repeat(64)},
      pinState: 'mismatch'
    });
    const sent = await sendFromSignedInApp(OTHER);
    account.arrive('/?account=2');

    await start();
    await sent.done;

    const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
    await vi.waitFor(() => expect(dialog()?.textContent).toContain('bbbb-bbbb'));
    expect(dialog().textContent).toContain('aaaa-aaaa');
    expect(account.tab.close).not.toHaveBeenCalled();
    expect(account.tab.postMessage).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledExactlyOnceWith('The server identity changed. The invite was discarded for your safety.');
    expect(mocks.toastNew).not.toHaveBeenCalled();

    [...dialog().querySelectorAll('button')].find((element) => element.textContent === 'Cancel').click();

    expect(dialog()).toBeNull();
    expect(card().textContent).toContain('no longer matches the identity pinned in this browser');
    expect(account.tab.close).not.toHaveBeenCalled();
    expect(sockets).toEqual([]);
  });
});

describe('a chat link opened after an invite, before the app is in', () => {
  it('leaves only the chat link when both arrive during the account tab\'s first check', async() => {
    const taken = appTakingTheInvite();
    let pass: () => void;
    mocks.resolveServerProfile.mockImplementation(() => new Promise((resolve) => { pass = () => resolve(profile(OWN, 'default')); }));
    const sent = await sendFromSignedInApp();
    account.arrive('/?account=2');
    const started = start();
    await vi.waitFor(() => expect(pass).toBeDefined());

    // links without a host: the invite leaves the address as it is captured
    await openLink(INVITE);
    await openLink(chatLink());
    pass();
    await started;

    await vi.waitFor(() => expect(taken).toHaveBeenCalledOnce());
    expect(await taken.mock.results[0].value).toBeUndefined();
    const capture = await import('@helpers/capturePrivateUsernameInvite');
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(location.hash).toBe(chatLink());
    expect(account.tab.close).not.toHaveBeenCalled();
    await sent.done;
  });
});

// no tab is opened for a handoff with a link of its own, so one there at its start is the visitor's
describe('a handoff tab that starts with a link already in its address', () => {
  const links = [
    ['a username link', encodeFragmentLink({type: 1, username: 'somebody'})],
    ['a message link', encodeFragmentLink({type: 2, username: 'somebody', messageId: BigInt(1)})],
    ['a channel message link', encodeFragmentLink({type: 3, channelId: BigInt(1), messageId: BigInt(1)})]
  ] as const;

  async function expectOnlyTheLink(taken: ReturnType<typeof appTakingTheInvite>, link: string) {
    await vi.waitFor(() => expect(taken).toHaveBeenCalledOnce());
    expect(await taken.mock.results[0].value).toBeUndefined();
    expect(location.hash).toBe(link);
    expect(account.sender.postMessage).toHaveBeenCalledExactlyOnceWith(inviteDropped(), expect.any(String));
    expect(account.tab.postMessage).not.toHaveBeenCalled();
    expect(account.tab.close).not.toHaveBeenCalled();
  }

  it.each(links)('leaves the account tab no older invite beside %s', async(_name, link) => {
    const taken = appTakingTheInvite();
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN, 'default'));
    const sent = await sendFromSignedInApp();
    account.arrive('/?account=2' + link);

    await start();

    await expectOnlyTheLink(taken, link);
    await sent.done;
  });

  it.each(links)('leaves a linked tab no older invite beside %s', async(_name, link) => {
    const taken = appTakingTheInvite();
    const id = 'custom-' + 'a'.repeat(64);
    mocks.getRuntimeServerId.mockReturnValue(id);
    mocks.resolveServerProfile.mockResolvedValue(profile(OTHER, id));
    const {preparePrivateUsernameInviteAccountHandoff} = await import('@helpers/privateUsernameInviteHandoff');
    const handoff = preparePrivateUsernameInviteAccountHandoff(SECRET, window, {targetHost: OTHER});
    const transferred = handoff.transferTo(new URL('/?__tg_cross_server_profile=1', location.origin));
    sessionStorage.setItem(CROSS_SERVER_PROFILE_CONTEXT_KEY, JSON.stringify({host: OTHER, ready: true}));
    account.arrive('/?__tg_cross_server_profile=1' + link);

    await start();

    await expectOnlyTheLink(taken, link);
    expect(await transferred).toBe(true);
  });

  // an invite leaves the address as the page reads it, before startup begins
  it.each([
    ['an account tab', OWN, undefined, async(): Promise<string> => {
      await sendFromSignedInApp();
      return '/?account=2';
    }],
    ['a linked tab', OTHER, OTHER, async(): Promise<string> => {
      mocks.getRuntimeServerId.mockReturnValue('custom-' + 'a'.repeat(64));
      const {preparePrivateUsernameInviteAccountHandoff} = await import('@helpers/privateUsernameInviteHandoff');
      const handoff = preparePrivateUsernameInviteAccountHandoff(SECRET, window, {targetHost: OTHER, timeoutMs: RETRYABLE_INVITE_HANDOFF_TIMEOUT_MS});
      void handoff.transferTo(new URL('/?__tg_cross_server_profile=1', location.origin));
      sessionStorage.setItem(CROSS_SERVER_PROFILE_CONTEXT_KEY, JSON.stringify({host: OTHER, ready: false}));
      return '/?__tg_cross_server_profile=1';
    }]
  ] as const)('keeps %s open for the newer invite in its address, past the older one\'s timeout', async(_name, host, linkHost, send) => {
    const taken = appTakingTheInvite();
    const newer = inviteLink(linkHost);
    const id = host === OWN ? 'default' : 'custom-' + 'a'.repeat(64);
    mocks.resolveServerProfile.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(profile(host, id));
    vi.useFakeTimers({shouldAdvanceTime: true});
    const url = await send();
    account.arrive(url);
    // the address the page is opened with: past the capture an earlier test put on `history`
    History.prototype.replaceState.call(history, history.state, '', url + newer);

    await start();
    await vi.waitFor(() => expect(button('Try again')).toBeDefined());

    expect(account.sender.postMessage).toHaveBeenCalledExactlyOnceWith(inviteDropped(), expect.any(String));
    await vi.advanceTimersByTimeAsync(RETRYABLE_INVITE_HANDOFF_TIMEOUT_MS);
    expect(account.tab.close).not.toHaveBeenCalled();

    button('Try again').click();
    await vi.waitFor(() => expect(taken).toHaveBeenCalledOnce());
    expect(await taken.mock.results[0].value).toBe(newer);
    expect(account.tab.postMessage).not.toHaveBeenCalled();
  });
});

describe('an account tab that "Try again" brought to the app\'s passcode lock', () => {
  it('drops the invite it was handed for a chat link opened on the lock', async() => {
    // the app, with its invite module, up to its lock
    vi.doMock('../index', async() => {
      await import('@/pages/privateUsernameInvite');
      const lock = document.createElement('div');
      lock.classList.add('passcode-lock-screen');
      document.body.append(lock);
      return {};
    });
    mocks.resolveServerProfile.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(profile(OWN, 'default'));
    await sendFromSignedInApp();
    account.arrive('/?account=2');
    await start();
    await vi.waitFor(() => expect(button('Try again')).toBeDefined());

    button('Try again').click();
    await vi.waitFor(() => expect(document.querySelector('.passcode-lock-screen')).not.toBeNull());
    const capture = await import('@helpers/capturePrivateUsernameInvite');
    await vi.waitFor(() => expect(capture.getCapturedPrivateUsernameInvite()).toBeDefined());
    await vi.waitFor(() => expect(card()).toBeNull());
    await openLink(chatLink());

    // what registration would take once unlocked
    const invites = await import('@/pages/privateUsernameInvite');
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(invites.takePrivateUsernameV1InviteFragment()).toBeUndefined();
    expect(location.hash).toBe(chatLink());
  });
});

describe('a linked tab whose invite waits for "Try again"', () => {
  const newer = inviteLink(OTHER);
  const id = 'custom-' + 'a'.repeat(64);

  // the tab, on its card after a check that failed. `transferred` is what the invite's sender is told
  async function blockedLinkedTab(host = OTHER) {
    mocks.getRuntimeServerId.mockReturnValue(id);
    mocks.resolveServerProfile.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(profile(host, id));
    const {preparePrivateUsernameInviteAccountHandoff} = await import('@helpers/privateUsernameInviteHandoff');
    const handoff = preparePrivateUsernameInviteAccountHandoff(SECRET, window, {
      // an invite without a host is Teagram's own server's
      targetHost: host === OTHER ? host : undefined,
      timeoutMs: RETRYABLE_INVITE_HANDOFF_TIMEOUT_MS
    });
    const transferred = handoff.transferTo(new URL('/?__tg_cross_server_profile=1', location.origin));
    sessionStorage.setItem(CROSS_SERVER_PROFILE_CONTEXT_KEY, JSON.stringify({host, ready: false}));
    account.arrive('/?__tg_cross_server_profile=1');
    await start();
    await vi.waitFor(() => expect(button('Try again')).toBeDefined());
    return {transferred};
  }

  it('offers "Try again" when the server does not answer the switch in this document', async() => {
    const taken = appTakingTheInvite();
    await blockedLinkedTab();
    await openLink(newer);
    mocks.resolveServerProfile.mockResolvedValueOnce(profile(OTHER, id)).mockRejectedValueOnce(new Error('offline'));

    button('Try again').click();
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalledTimes(3));
    await vi.waitFor(() => expect(button('Try again')?.disabled).toBe(false));
    expect(taken).not.toHaveBeenCalled();
    expect(account.sender.postMessage).toHaveBeenCalledExactlyOnceWith(inviteDropped(), expect.any(String));
    expect(account.tab.postMessage).not.toHaveBeenCalled();

    button('Try again').click();
    await vi.waitFor(() => expect(taken).toHaveBeenCalledOnce());
    expect(await taken.mock.results[0].value).toBe(newer);
  });

  it.each([
    ['an invite', newer],
    ['a chat link', chatLink(OTHER)]
  ])('has its sender drop the older invite at once after %s, so a reload is not handed it', async(_name, link) => {
    const taken = appTakingTheInvite();
    const {transferred} = await blockedLinkedTab();

    // looked at as the link lands, before any chunk asked for then can have come
    const capture = await import('@helpers/capturePrivateUsernameInvite');
    if(!capture.capturePrivateUsernameInviteFragment(link)) {
      const landed = new Promise((resolve) => window.addEventListener('hashchange', resolve, {once: true}));
      location.hash = link;
      await landed;
    }

    expect(window.name).toBe('');
    expect(account.sender.postMessage).toHaveBeenCalledExactlyOnceWith(inviteDropped(), expect.any(String));
    // the tab is reloaded before any check of the server passed, and the next one passes
    document.body.replaceChildren();
    location.hash = '';
    sessionStorage.setItem(CROSS_SERVER_PROFILE_CONTEXT_KEY, JSON.stringify({host: OTHER, ready: true}));
    mocks.resolveServerProfile.mockResolvedValue(profile(OTHER, id));
    await start();
    await vi.waitFor(() => expect(taken).toHaveBeenCalledOnce());
    expect(await taken.mock.results[0].value).toBeUndefined();
    expect(await transferred).toBe(true);
    expect(account.sender.postMessage).toHaveBeenCalledExactlyOnceWith(inviteDropped(), expect.any(String));
    expect(account.tab.postMessage).not.toHaveBeenCalled();
    expect(account.tab.close).not.toHaveBeenCalled();
  });

  it('is left open by the older invite\'s timeout after a newer invite', async() => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    const {transferred} = await blockedLinkedTab();

    await openLink(newer);
    await vi.advanceTimersByTimeAsync(RETRYABLE_INVITE_HANDOFF_TIMEOUT_MS);

    // a transfer that failed is what has the sender close this tab
    expect(await transferred).toBe(true);
    expect(account.tab.close).not.toHaveBeenCalled();
  });

  it('says the key is not the expected one when the switch in this document is shown such a key', async() => {
    const taken = appTakingTheInvite();
    await blockedLinkedTab('server.teagram.io');
    await openLink(chatLink());
    mocks.resolveServerProfile
    .mockResolvedValueOnce(profile('server.teagram.io', id))
    .mockRejectedValueOnce(new OwnServerKeyError('b'.repeat(64)));

    button('Try again').click();

    await vi.waitFor(() => expect(card().textContent).toContain('doesn\'t match the one this page expects'));
    expect(mocks.resolveServerProfile).toHaveBeenCalledTimes(3);
    expect(button('Try again')?.disabled).toBe(false);
    expect(taken).not.toHaveBeenCalled();
    expect(account.tab.postMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['an invite', newer, newer],
    ['a chat link', chatLink(OTHER), undefined]
  ])('switches in this document after %s for its server is opened', async(_name, link, registered) => {
    const taken = appTakingTheInvite();
    const {transferred} = await blockedLinkedTab();

    await openLink(link);
    button('Try again').click();
    await vi.waitFor(() => expect(taken).toHaveBeenCalledOnce());

    expect(await taken.mock.results[0].value).toBe(registered);
    // the older invite is retired, so no later start of this tab asks its sender again
    expect(await transferred).toBe(true);
    expect(window.name).toBe('');
    expect(account.tab.close).not.toHaveBeenCalled();
    const kept = JSON.stringify([{...sessionStorage}, {...localStorage}, location.href]);
    expect(kept).not.toContain(newer.slice(3));
    expect(kept).not.toContain('b'.repeat(64));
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

// Last in the file: after a mock in its imports, vitest keeps the handoff module from one test to the next,
// and it reads the window's name only as it loads
describe('an account tab opened a newer invite while the chunk of its handoff is on its way', () => {
  const newer = inviteLink();

  // the reloaded tab saves its choice, which it only does under a lock: jsdom has none
  beforeEach(() => {
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {request: async(_name: string, run: () => unknown) => run()}
    });
  });
  afterEach(() => { Reflect.deleteProperty(navigator, 'locks'); });

  async function openWhileHeld() {
    const taken = appTakingTheInvite();
    mocks.resolveServerProfile.mockResolvedValue(profile(OWN, 'default'));
    const sent = await sendFromSignedInApp();
    account.arrive('/?account=2');
    // the handoff's chunk waits for this module of its own, which holds no state a later test could read
    let arrive: () => void;
    const held = new Promise<void>((resolve) => { arrive = resolve; });
    const asked = vi.fn();
    vi.doMock('@lib/reservedInviteAccountProfile', async(importOriginal) => {
      asked();
      await held;
      return importOriginal();
    });
    const started = start();
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());

    await openLink(newer);

    expect(window.name).toBe('');
    expect(account.sender.postMessage).toHaveBeenCalledExactlyOnceWith(inviteDropped(), expect.any(String));
    return {taken, sent, started, arrive};
  }

  it('is not handed the older one by an immediate reload', async() => {
    const {taken} = await openWhileHeld();
    // the reloaded tab starts as any tab does, on a site with no deployment configuration
    vi.stubGlobal('fetch', vi.fn(async() => new Response('', {status: 404})));

    await start();

    await vi.waitFor(() => expect(taken).toHaveBeenCalledOnce());
    expect(await taken.mock.results[0].value).toBeUndefined();
    expect(account.tab.postMessage).not.toHaveBeenCalled();
    expect(account.tab.close).not.toHaveBeenCalled();
  });

  it('still confirms its server once the chunk is there, and registers with the newer one', async() => {
    const {taken, sent, started, arrive} = await openWhileHeld();

    arrive();
    await started;

    await vi.waitFor(() => expect(taken).toHaveBeenCalledOnce());
    expect(await taken.mock.results[0].value).toBe(newer);
    expect(document.querySelector('.server-picker')).toBeNull();
    await sent.done;
    expect(account.tab.close).not.toHaveBeenCalled();
  });
});
