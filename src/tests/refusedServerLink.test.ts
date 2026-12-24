import {dropWaitingLink, getRefusedServerLink, refuseOpenedLinks, refuseServerLink, subscribeToRefusedServerLink} from '@helpers/refusedServerLink';
import {capturePrivateUsernameInviteFragment, getCapturedPrivateUsernameInvite} from '@helpers/capturePrivateUsernameInvite';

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

    refuseServerLink('Teagram.Server.LinkRefused');

    expect(logged).toHaveBeenCalledWith('Could not keep the refused link', expect.any(DOMException));
    expect(getRefusedServerLink()).toBe('Teagram.Server.LinkRefused');
    logged.mockClear();
    expect(getRefusedServerLink(true)).toBe('Teagram.Server.LinkRefused');
    expect(logged).toHaveBeenCalledWith('Could not keep the refused link', expect.any(DOMException));
    expect(getRefusedServerLink()).toBeUndefined();
  });

  test('is told once after the reload', () => {
    sessionStorage.setItem('teagram.server-link-refused.v1', 'Teagram.Server.LinkUnopened');

    expect(getRefusedServerLink(true)).toBe('Teagram.Server.LinkUnopened');
    expect(getRefusedServerLink()).toBeUndefined();
  });
});

// version 1, type 5, naming its host: the host in base 40, then the secret
function invite(host: string) {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz-._:';
  let value = BigInt(0);
  for(const character of host) value = value * BigInt(40) + BigInt(alphabet.indexOf(character) + 1);
  const bytes: number[] = [];
  for(; value > BigInt(0); value >>= BigInt(8)) bytes.unshift(Number(value & BigInt(255)));
  return '#~' + btoa(String.fromCharCode(0x65, bytes.length, ...bytes, ...new Array(32).fill(0xbb)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const HOSTLESS = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';

describe('a link dropped before another server is contacted', () => {
  afterEach(() => {
    getCapturedPrivateUsernameInvite(true);
    sessionStorage.clear();
  });

  it.each([
    ['without a host', HOSTLESS],
    ['that names web.teagram.io', invite('web.teagram.io')]
  ])('takes an invite %s out of memory', async(_name, fragment) => {
    capturePrivateUsernameInviteFragment(fragment);

    await dropWaitingLink('chat.example');

    expect(getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(getRefusedServerLink(true)).toBe('Teagram.Server.LinkRefused');
  });

  it('keeps an invite for a third server', async() => {
    const fragment = invite('other.example');
    capturePrivateUsernameInviteFragment(fragment);

    await dropWaitingLink('chat.example');

    expect(getCapturedPrivateUsernameInvite()).toBe(fragment);
    expect(getRefusedServerLink()).toBeUndefined();
  });

  it('takes a capture that startup rejected, whatever it names', async() => {
    const fragment = invite('other.example');
    capturePrivateUsernameInviteFragment(fragment);

    await dropWaitingLink('server.teagram.io', false, fragment);

    expect(getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(getRefusedServerLink(true)).toBe('Teagram.Server.LinkUnopened');
  });
});

// version 1, type 4 (chat invite); a host, in base 40, is named before the hash
function chatLink(host?: string) {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz-._:';
  let value = BigInt(0);
  for(const character of host || '') value = value * BigInt(40) + BigInt(alphabet.indexOf(character) + 1);
  const name: number[] = [];
  for(; value > BigInt(0); value >>= BigInt(8)) name.unshift(Number(value & BigInt(255)));
  const bytes = host ? [0x64, name.length, ...name] : [0x44];
  return '#~' + btoa(String.fromCharCode(...bytes, ...new Array(16).fill(0xbb)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

describe('a chat link opened once the app runs on another server', () => {
  let stop: () => void;
  let unsubscribe: () => void;
  const told = vi.fn();

  function open(server: string, hash: string) {
    stop = refuseOpenedLinks(server);
    unsubscribe = subscribeToRefusedServerLink(told);
    // as the address bar does it
    location.hash = hash;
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
    ['without a host, on server.teagram.io', chatLink(), 'server.teagram.io', 'Teagram.Server.LinkUnopened'],
    ['that cannot be read', '#~RA', 'chat.example', 'Teagram.Server.LinkUnopened']
  ])('tells that one %s was not opened', async(_name, hash, server, key) => {
    open(server, hash);

    await vi.waitFor(() => expect(told).toHaveBeenCalledOnce());
    expect(getRefusedServerLink(true)).toBe(key);
  });

  it.each([
    ['for a third server', chatLink('third.example')],
    // its own capture refuses it, so it is told once
    ['that is an invite', HOSTLESS]
  ])('says nothing about one %s', async(_name, hash) => {
    open('chat.example', hash);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(told).not.toHaveBeenCalled();
    expect(getRefusedServerLink()).toBeUndefined();
  });
});
