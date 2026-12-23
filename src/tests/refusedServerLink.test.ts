import {getRefusedServerLink, refuseServerLink} from '@helpers/refusedServerLink';

describe('a refused link', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  test('is still told in this document when storage refuses the write', () => {
    const denied = () => { throw new DOMException('denied', 'QuotaExceededError'); };
    vi.stubGlobal('sessionStorage', {getItem: (): null => null, setItem: denied, removeItem: denied});

    refuseServerLink('Teagram.Server.LinkRefused');

    expect(getRefusedServerLink()).toBe('Teagram.Server.LinkRefused');
    expect(getRefusedServerLink(true)).toBe('Teagram.Server.LinkRefused');
    expect(getRefusedServerLink()).toBeUndefined();
  });

  test('is told once after the reload', () => {
    sessionStorage.setItem('teagram.server-link-refused.v1', 'Teagram.Server.LinkUnopened');

    expect(getRefusedServerLink(true)).toBe('Teagram.Server.LinkUnopened');
    expect(getRefusedServerLink()).toBeUndefined();
  });
});
