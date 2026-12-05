import {afterEach, describe, expect, it, vi} from 'vitest';

const handoffMocks = vi.hoisted(() => ({
  capture: vi.fn(),
  reject: vi.fn()
}));

vi.mock('@config/deploymentConfig', () => ({fetchTeagramDeploymentConfig: vi.fn(async() => undefined)}));
vi.mock('@config/serverHost', () => ({
  CROSS_SERVER_PROFILE_CONTEXT_KEY: 'cross-server-profile',
  hasCrossServerProfileContext: () => false
}));
vi.mock('@config/serverSelection', () => ({
  ACTIVE_SERVER_ID_KEY: 'active-server-id',
  DEFAULT_SERVER_HOST: 'web.teagram.io',
  SERVER_CHOICE_KEY: 'server-choice',
  SERVER_TARGET_KEY: 'server-target',
  cleanServerHost: vi.fn(),
  forgetServer: vi.fn(),
  formatServerKeyId: vi.fn(),
  formatSPKIFingerprint: vi.fn(),
  getServerConnectSources: () => ['https:', 'wss:'],
  getServerPin: vi.fn(),
  getSavedServerTarget: vi.fn(),
  getServerProfileId: vi.fn(),
  isServerSelectionOrigin: () => false,
  normalizeServerHost: vi.fn(),
  resolveServerProfile: vi.fn(),
  setServerSelectionAction: vi.fn(),
  storeSavedServerTarget: vi.fn(),
  websocketConnectionFailureMessage: vi.fn(),
  writeServerPin: vi.fn()
}));
vi.mock('@helpers/privateUsernameInviteHandoff', () => ({
  capturePrivateUsernameInviteAccountHandoff: handoffMocks.capture,
  rejectPrivateUsernameInviteAccountHandoff: handoffMocks.reject,
  isPrivateUsernameInviteAccountHandoffPending: () => false,
  preparePrivateUsernameInviteAccountHandoff: vi.fn()
}));
vi.mock('@lib/langPack', () => ({i18n: () => ''}));
vi.mock('@components/putPreloader', () => ({putPreloader: vi.fn()}));
vi.mock('@components/serverEndpointDetails', () => ({createServerEndpointBlock: vi.fn()}));
vi.mock('../index', () => ({}));

describe('bootstrap private username invite account handoff', () => {
  afterEach(() => {
    vi.resetModules();
    handoffMocks.capture.mockReset();
    handoffMocks.reject.mockReset();
    window.name = '';
    history.replaceState(history.state, '', '/');
    document.head.querySelectorAll('[data-server-policy]').forEach((element) => element.remove());
    delete (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__;
    delete (window as any).__TEAGRAM_ACTIVE_SERVER_ID__;
    delete (window as any).__TEAGRAM_ACTIVE_MTPROTO_TARGET__;
  });

  it('handles a deferred account invite on a non-selection origin without deployment config', async() => {
    localStorage.clear();
    sessionStorage.clear();
    window.name = 'teagram-v1-invite:12345678-1234-1234-1234-123456789abc';
    history.replaceState(history.state, '', '/?account=3');
    handoffMocks.capture.mockImplementation(async() => true);
    handoffMocks.reject.mockImplementation(() => true);

    const {startBootstrap} = await import('@/bootstrap');
    await startBootstrap();

    expect(handoffMocks.capture).toHaveBeenCalledOnce();
    expect(handoffMocks.reject).not.toHaveBeenCalled();
    expect(handoffMocks.capture.mock.calls[0][2]).toBe((window as any).__TEAGRAM_ACTIVE_SERVER_HOST__);
    expect((window as any).__TEAGRAM_ACTIVE_SERVER_HOST__).toBe(location.hostname);
  });

  it('rejects a deferred invite with a non-retryable reason when no build target exists', async() => {
    handoffMocks.reject.mockResolvedValue(true);

    const {bootWithoutTarget} = await import('@/bootstrap');
    await bootWithoutTarget(true);

    expect(handoffMocks.reject).toHaveBeenCalledOnce();
    expect(handoffMocks.reject).toHaveBeenCalledWith(window, 'server-identity-unavailable');
  });
});
