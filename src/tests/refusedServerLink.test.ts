import {dropWaitingLink, getRefusedServerLink, refuseServerLink} from '@helpers/refusedServerLink';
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
