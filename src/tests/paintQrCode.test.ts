const mocks = vi.hoisted(() => ({
  buildFragmentLinkURL: vi.fn(async(_link?: unknown) => 'https://web.teagram.io/#~QQHDpNc'),
  logError: vi.fn(),
  toastNew: vi.fn()
}));

vi.mock('@helpers/loadFragmentLinks', () => ({loadFragmentLinks: () => import('@lib/fragmentLink')}));
vi.mock('@helpers/fragmentLinkURL', () => ({
  buildFragmentLinkURLOrReport: async(getLink: () => unknown, onError?: () => void) => {
    try {
      return await mocks.buildFragmentLinkURL(getLink());
    } catch(error) {
      mocks.logError('Could not build a link', error);
      onError?.();
    }
  }
}));
vi.mock('@lib/logger', () => ({logger: () => ({error: mocks.logError})}));
vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));

import {buildTelegramUserQrUrl, paintQrCode} from '@helpers/qrCode/paintQrCode';

describe('paintQrCode', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('waits for the current qr-code-styling canvas promise', async() => {
    vi.stubGlobal('fetch', vi.fn(async() => ({
      ok: true,
      text: async() => '<svg style="fill:#000;"></svg>'
    })));

    class QRCodeStylingStub {
      public _canvasDrawingPromise = Promise.resolve();

      public append(host: HTMLElement) {
        host.append(document.createElement('canvas'));
      }
    }

    const host = document.createElement('div');
    const result = await paintQrCode({
      data: 'test',
      size: 128,
      host,
      background: '#fff',
      foreground: '#000',
      logoColor: '#123456',
      QRCodeStylingCtor: QRCodeStylingStub
    });

    expect(result.canvas).toBeInstanceOf(HTMLCanvasElement);
    expect(result.canvas.parentElement).toBe(host);
  });

  it('encodes a username QR as the canonical v1 profile link', async() => {
    await expect(buildTelegramUserQrUrl('alice')).resolves.toBe('https://web.teagram.io/#~QQHDpNc');
  });

  it('logs and reports username URL failures instead of leaving the QR resource errored', async() => {
    const failure = new Error('server host unavailable');
    mocks.buildFragmentLinkURL.mockRejectedValueOnce(failure);

    await expect(buildTelegramUserQrUrl('alice')).resolves.toBeUndefined();
    expect(mocks.logError).toHaveBeenCalledWith('Could not build a link', failure);
    await vi.waitFor(() => expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'}));
  });
});
