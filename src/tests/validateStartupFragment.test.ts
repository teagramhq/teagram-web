import {afterEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  normalizeServerHost: vi.fn((host: string) => host.toLowerCase()),
  isServerSelectionOrigin: vi.fn((host: string) => host === 'web.teagram.io'),
  isDispatchableFragment: vi.fn(),
  logError: vi.fn()
}));

vi.mock('@config/serverSelection', () => ({
  DEFAULT_SERVER_HOST: 'web.teagram.io',
  SERVER_CHOICE_KEY: 'teagram.server-choice.v1',
  isServerSelectionOrigin: mocks.isServerSelectionOrigin,
  normalizeServerHost: mocks.normalizeServerHost
}));

vi.mock('@lib/fragmentLink', () => ({isDispatchableFragment: mocks.isDispatchableFragment}));
vi.mock('@lib/logger', () => ({logger: () => ({error: mocks.logError})}));

import {validateStartupFragment} from '@helpers/validateFragmentLink';

describe('startup fragment validation', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('logs and rejects a malformed saved server choice before treating the link as non-default', async() => {
    const failure = new Error('invalid saved host');
    mocks.normalizeServerHost.mockImplementationOnce(() => { throw failure; });
    mocks.isDispatchableFragment.mockReturnValue(false);
    vi.stubGlobal('localStorage', {getItem: () => 'invalid host'});

    await expect(validateStartupFragment('#~QQHDpNc', undefined, 'web.teagram.io')).resolves.toBe(false);

    expect(mocks.logError).toHaveBeenCalledWith('Could not parse saved server choice for fragment validation', failure);
    expect(mocks.isDispatchableFragment).toHaveBeenCalledWith('#~QQHDpNc', false);
  });
});
