// A v1 link without a host is Teagram's server's, which a page may be connected to as
// `web.teagram.io` or as `server.teagram.io`. Every type of it against every way a server is named.
import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {getRefusedServerLink, dropWaitingLink, refuseOpenedLinks} from '@helpers/refusedServerLink';
import {capturePrivateUsernameInviteFragment, getCapturedPrivateUsernameInvite} from '@helpers/capturePrivateUsernameInvite';
import {chatLink, encodeFragmentLink, inviteLink} from './helpers/fragmentLink';

const mocks = vi.hoisted(() => ({
  resolveUsername: vi.fn(),
  op: vi.fn(),
  processPrivatePostLink: vi.fn(),
  processJoinChatLink: vi.fn(),
  processStickerSetLink: vi.fn(),
  handleSignedInInviteLink: vi.fn()
}));

vi.mock('@lib/appImManager', () => ({default: {op: mocks.op}}));
vi.mock('@lib/rootScope', () => ({default: {myId: 1, managers: {appUsersManager: {resolveUsername: mocks.resolveUsername}}}}));
vi.mock('@lib/internalLinkProcessor', () => ({
  default: {
    processPrivatePostLink: mocks.processPrivatePostLink,
    processJoinChatLink: mocks.processJoinChatLink,
    processStickerSetLink: mocks.processStickerSetLink
  }
}));
vi.mock('@components/toast', () => ({toastNew: vi.fn()}));
// the opener the loader hands out pulls in the app
vi.mock('@lib/fragmentLinks', () => ({}));
vi.mock('@/pages/privateUsernameInviteFlow', () => ({
  handleSignedInInviteLink: mocks.handleSignedInInviteLink,
  handleSignedInInviteLinks: vi.fn()
}));

const OWN = 'web.teagram.io';
const OTHER_NAME = 'server.teagram.io';
const NOT_TEAGRAM = ['server.teagram.io:443', 'server.teagram.io.example.org', 'notserver.teagram.io', 'chat.example'];

const LINKS = {
  1: (host?: string) => encodeFragmentLink({type: 1, host, username: 'alice'}),
  2: (host?: string) => encodeFragmentLink({type: 2, host, username: 'qa_link_check_1222', messageId: BigInt(2)}),
  3: (host?: string) => encodeFragmentLink({type: 3, host, channelId: BigInt(5), messageId: BigInt(2)}),
  4: chatLink,
  5: inviteLink,
  6: (host?: string) => encodeFragmentLink({type: 6, host, shortName: 'stickers'}),
  7: (host?: string) => encodeFragmentLink({type: 7, host, shortName: 'emoji'})
};
const TYPES = [1, 2, 3, 4, 5, 6, 7] as const;
const OPENER = {
  1: mocks.resolveUsername,
  2: mocks.resolveUsername,
  3: mocks.processPrivatePostLink,
  4: mocks.processJoinChatLink,
  5: mocks.handleSignedInInviteLink,
  6: mocks.processStickerSetLink,
  7: mocks.processStickerSetLink
};

// as `setActiveContext` leaves the window
function connectTo(host?: string) {
  const runtime = window as any;
  runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = host;
  runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = !host || host === OWN ? 'default' : 'custom-' + 'a'.repeat(64);
}

const open = (hash: string) => history.replaceState(null, '', `/${hash}`);
const opened = () => Object.values(OPENER).some((opener) => opener.mock.calls.length);

let fragmentLinkOpen: typeof import('@lib/fragmentLinkOpen');

beforeAll(async() => {
  fragmentLinkOpen = await import('@lib/fragmentLinkOpen');
  await import('@helpers/validateFragmentLink');
}, 120_000);

beforeEach(() => {
  mocks.resolveUsername.mockResolvedValue({_: 'user', id: 1});
  mocks.handleSignedInInviteLink.mockResolvedValue(undefined);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  Object.values(mocks).forEach((mock) => mock.mockReset());
  vi.restoreAllMocks();
  connectTo(undefined);
  getCapturedPrivateUsernameInvite(true);
  sessionStorage.clear();
  localStorage.clear();
  open('');
});

describe.each(TYPES)('a type %s link without a host', (type) => {
  it.each([OWN, OTHER_NAME])('opens on a page connected to %s', async(host) => {
    connectTo(host);

    await fragmentLinkOpen.openFragmentLink(LINKS[type](), host === OWN);

    expect(OPENER[type]).toHaveBeenCalledOnce();
  });

  it.each([...NOT_TEAGRAM, undefined])('does not open on a page connected to %s', async(host) => {
    connectTo(host);

    await fragmentLinkOpen.openFragmentLink(LINKS[type](), false);

    expect(opened()).toBe(false);
  });

  // what a waiting link is when another server takes over: a chat link in the address, an invite in memory
  function wait() {
    const link = LINKS[type]();
    if(type === 5) capturePrivateUsernameInviteFragment(link);
    else open(link);
    return link;
  }
  const waiting = () => type === 5 ? getCapturedPrivateUsernameInvite() : location.hash;

  it('stays for server.teagram.io', async() => {
    const link = wait();

    expect(await dropWaitingLink(OTHER_NAME)).toBe(false);

    expect(waiting()).toBe(link);
    expect(getRefusedServerLink(OTHER_NAME, true)).toBeUndefined();
  });

  it.each(NOT_TEAGRAM)('is dropped for %s', async(host) => {
    wait();

    expect(await dropWaitingLink(host)).toBe(true);

    expect(waiting() || '').toBe('');
    expect(getRefusedServerLink(host, true)).toBeDefined();
  });

  it.each([OWN, OTHER_NAME])('is read at startup for a saved or configured %s', async(host) => {
    const {validateStartupFragment} = await import('@helpers/validateFragmentLink');
    if(type === 5) return; // captured apart: see the startup tests
    localStorage.setItem('teagram.server-choice.v1', host);

    expect(await validateStartupFragment(LINKS[type](), undefined, OWN)).toBe(true);
    expect(await validateStartupFragment(LINKS[type](), {server: host, autoGuest: false}, OWN)).toBe(true);
  });

  it.each(NOT_TEAGRAM)('is rejected at startup for a saved %s', async(host) => {
    const {validateStartupFragment} = await import('@helpers/validateFragmentLink');
    localStorage.setItem('teagram.server-choice.v1', host);

    expect(await validateStartupFragment(LINKS[type](), undefined, OWN)).toBe(false);
  });

  it('that names web.teagram.io is still refused on server.teagram.io', async() => {
    connectTo(OTHER_NAME);
    const named = LINKS[type](OWN);

    await fragmentLinkOpen.openFragmentLink(named, false);
    expect(opened()).toBe(false);

    const {validateStartupFragment} = await import('@helpers/validateFragmentLink');
    localStorage.setItem('teagram.server-choice.v1', OTHER_NAME);
    expect(await validateStartupFragment(named, undefined, OWN)).toBe(false);

    if(type === 5) capturePrivateUsernameInviteFragment(named);
    else open(named);
    expect(await dropWaitingLink(OTHER_NAME)).toBe(true);
    expect(getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(location.hash).toBe('');
    expect(getRefusedServerLink(OTHER_NAME, true)).toBe('Teagram.Server.LinkUnopened');
  });
});

describe('a code without a host that cannot be read', () => {
  it.each(['#~RQ', '#~RA', '#~QA'])('%s is dropped for server.teagram.io', async(code) => {
    if(!capturePrivateUsernameInviteFragment(code)) open(code);

    expect(await dropWaitingLink(OTHER_NAME)).toBe(true);

    expect(location.hash).toBe('');
    expect(getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(getRefusedServerLink(OTHER_NAME, true)).toBe('Teagram.Server.LinkUnopened');
  });
});

describe('a link opened once the app runs on server.teagram.io', () => {
  let stop: () => void;
  afterEach(() => stop());

  function go(hash: string) {
    stop = refuseOpenedLinks(OTHER_NAME);
    open(hash);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }

  it.each(TYPES.filter((type) => type !== 5))('is left to the app when it is of type %s, without a host', async(type) => {
    const {isReadableFragment} = await import('@helpers/validateFragmentLink');
    go(LINKS[type]());
    await isReadableFragment(LINKS[type]());
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(location.hash).toBe(LINKS[type]());
    expect(getRefusedServerLink(OTHER_NAME, true)).toBeUndefined();
  });

  it.each(TYPES.filter((type) => type !== 5))('takes a refused link\'s line away when it is of type %s', async(type) => {
    go(chatLink(OWN));
    await vi.waitFor(() => expect(getRefusedServerLink(OTHER_NAME)).toBe('Teagram.Server.LinkUnopened'));

    open(LINKS[type]());
    window.dispatchEvent(new PopStateEvent('popstate'));

    await vi.waitFor(() => expect(getRefusedServerLink(OTHER_NAME)).toBeUndefined());
    expect(location.hash).toBe(LINKS[type]());
  });

  it('does not take away the line of a link refused after it', async() => {
    const {isReadableFragment} = await import('@helpers/validateFragmentLink');
    go(LINKS[2]());
    open(chatLink(OWN));
    window.dispatchEvent(new PopStateEvent('popstate'));

    await vi.waitFor(() => expect(location.hash).toBe(''));
    await isReadableFragment(LINKS[2]());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(getRefusedServerLink(OTHER_NAME, true)).toBe('Teagram.Server.LinkUnopened');
  });

  it('is refused when it names web.teagram.io', async() => {
    go(chatLink(OWN));

    await vi.waitFor(() => expect(location.hash).toBe(''));
    expect(getRefusedServerLink(OTHER_NAME, true)).toBe('Teagram.Server.LinkUnopened');
  });
});

describe('a captured invite without a host, in the running app', () => {
  // the app's module listens to the captures from the moment it loads
  async function capture(host: string, code = inviteLink()) {
    vi.resetModules();
    connectTo(host);
    const invites = await import('@helpers/capturePrivateUsernameInvite');
    const selection = await import('@config/serverSelection');
    selection.setServerSelectionAction({host, change: () => true});
    const app = await import('@/pages/privateUsernameInvite');
    const refused = await import('@helpers/refusedServerLink');
    const listener = vi.fn();
    app.subscribeToPrivateUsernameV1InviteFragment(listener);
    invites.capturePrivateUsernameInviteFragment(code);
    return {invites, refused, listener, code};
  }

  it('is taken on server.teagram.io', async() => {
    const {listener, refused, code} = await capture(OTHER_NAME);

    expect(listener).toHaveBeenCalledWith(code);
    expect(refused.getRefusedServerLink(OTHER_NAME, true)).toBeUndefined();
  });

  it.each(NOT_TEAGRAM)('is refused on %s, and goes nowhere', async(host) => {
    const {invites, listener, refused} = await capture(host);

    expect(listener).not.toHaveBeenCalled();
    expect(invites.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(refused.getRefusedServerLink(host, true)).toBeDefined();
  });

  // cut short, with each prefix of a sign-up invite
  it.each(['#~RQ', '#~ZQ'])('is refused on server.teagram.io when %s cannot be read', async(code) => {
    const {invites, refused} = await capture(OTHER_NAME, code);

    await vi.waitFor(() => expect(refused.getRefusedServerLink(OTHER_NAME)).toBe('Teagram.Server.LinkUnopened'));
    expect(invites.getCapturedPrivateUsernameInvite()).toBeUndefined();
  });

  it.each([
    [OTHER_NAME, true],
    ['chat.example', false]
  ])('is loaded for sign-up on %s: %s', async(host, loaded) => {
    connectTo(host);
    const {loadFragmentLinksImpl} = await import('@helpers/loadFragmentLinksImpl');

    expect(!!await loadFragmentLinksImpl(inviteLink(), false)).toBe(loaded);
  });
});
