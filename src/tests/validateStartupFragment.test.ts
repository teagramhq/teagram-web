import {afterEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  normalizeServerHost: vi.fn((host: string) => host.toLowerCase()),
  isServerSelectionOrigin: vi.fn((host: string) => host === 'web.teagram.io'),
  decodeFragmentLink: vi.fn((): {type: number, host?: string, username?: string, secret?: Uint8Array} => ({type: 1, username: 'alice'})),
  isDispatchableFragment: vi.fn(),
  logError: vi.fn()
}));

vi.mock('@config/serverSelection', () => ({
  DEFAULT_SERVER_HOST: 'web.teagram.io',
  SERVER_CHOICE_KEY: 'teagram.server-choice.v1',
  isServerSelectionOrigin: mocks.isServerSelectionOrigin,
  normalizeServerHost: mocks.normalizeServerHost
}));

vi.mock('@lib/fragmentLink', () => ({
  FragmentLinkError: class extends Error {},
  decodeFragmentLink: mocks.decodeFragmentLink,
  isDispatchableFragment: mocks.isDispatchableFragment
}));
vi.mock('@lib/logger', () => ({logger: () => ({error: mocks.logError})}));

import {clearIfCurrent, validateFragmentLink, validateStartupFragment} from '@helpers/validateFragmentLink';

describe('startup fragment validation', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('logs and rejects a malformed saved server choice before treating the link as non-default', async() => {
    const failure = new Error('invalid saved host');
    mocks.normalizeServerHost.mockImplementationOnce(() => { throw failure; });
    mocks.isDispatchableFragment.mockReturnValue(false);
    vi.stubGlobal('localStorage', {getItem: () => 'invalid host'});

    await expect(validateStartupFragment('#~QQHDpNc', undefined, 'web.teagram.io')).resolves.toBe(false);

    expect(mocks.logError).toHaveBeenCalledWith('Could not parse saved server choice for fragment validation', failure);
    // no server to open it on can be told
    expect(mocks.isDispatchableFragment).toHaveBeenCalledWith('#~QQHDpNc', false, undefined);
  });

  it('preserves a newer route when delayed startup validation rejects the original fragment', async() => {
    const previousUrl = location.href;
    const startupFragment = '#~QQ';
    let markDecoderStarted!: () => void;
    let rejectValidation!: (valid: boolean) => void;
    const decoderStarted = new Promise<void>((resolve) => markDecoderStarted = resolve);
    mocks.isDispatchableFragment.mockImplementationOnce(() => {
      markDecoderStarted();
      return new Promise<boolean>((resolve) => rejectValidation = resolve);
    });
    history.replaceState(history.state, '', `${location.pathname}${location.search}${startupFragment}`);

    try {
      const clearing = clearIfCurrent(startupFragment, validateStartupFragment(
        startupFragment,
        {server: 'web.teagram.io', autoGuest: false},
        'web.teagram.io'
      ));
      await decoderStarted;
      history.replaceState(history.state, '', `${location.pathname}${location.search}#@user`);
      rejectValidation(false);
      await clearing;

      expect(location.hash).toBe('#@user');
    } finally {
      history.replaceState(history.state, '', previousUrl);
    }
  });

  it('accepts a hosted profile fragment without dispatching it on the current server', async() => {
    mocks.isDispatchableFragment.mockClear();
    mocks.decodeFragmentLink.mockReturnValueOnce({type: 1, host: 'chat.example', username: 'alice'});

    await expect(validateFragmentLink('#~YQsL89lf9Nd0cL6ssQHDpNc', false)).resolves.toBe(true);

    expect(mocks.isDispatchableFragment).not.toHaveBeenCalled();
  });

  it('accepts a hosted type-5 invite for routing without dispatching it on this server', async() => {
    mocks.decodeFragmentLink.mockClear().mockReturnValueOnce({type: 5, host: 'chat.example', secret: new Uint8Array(32)});
    mocks.isDispatchableFragment.mockClear();
    await expect(validateFragmentLink('#~ZQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f', true)).resolves.toBe(true);

    expect(mocks.decodeFragmentLink).toHaveBeenCalledOnce();
    expect(mocks.isDispatchableFragment).not.toHaveBeenCalled();
  });
});
