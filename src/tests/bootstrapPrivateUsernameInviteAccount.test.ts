import {afterEach, describe, expect, it, vi} from 'vitest';
import {bootReservedInviteAccountProfile} from '../bootstrapPrivateUsernameInviteAccount';
import {OwnServerKeyError} from '@config/serverSelection';

vi.mock('@helpers/privateUsernameInviteAccountHandoff', () => ({
  getReservedInviteAccountProfileRejection: vi.fn(() => undefined)
}));

describe('reserved private username invite account profile', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  const profileId = `custom-${'a'.repeat(64)}`;

  function reservedProfile(host: string) {
    const pin = {host, endpoint: `wss://${host}/apiws`, dc_id: 1, key_fingerprint: 'a'.repeat(64)};
    const server = {
      host,
      id: profileId,
      target: {mode: 'private', endpoint: pin.endpoint},
      pin: {...pin, key_fingerprint: 'b'.repeat(64)},
      spkiFingerprint: 'b'.repeat(64),
      guestSignUpEnabled: false
    };
    return {profile: {host, id: profileId, pin}, server};
  }

  function dependencies(resolve: () => Promise<unknown>) {
    return {
      buildTarget: undefined as undefined,
      pageHost: 'web.teagram.io',
      pinMatches: vi.fn(() => false),
      resolveServerProfile: vi.fn(resolve),
      setServerSelectionPolicy: vi.fn(),
      setActiveContext: vi.fn(),
      setConnectPolicy: vi.fn(),
      setServerSelectionAction: vi.fn(),
      createAppAction: vi.fn(),
      probeWebSocket: vi.fn(async() => true),
      showPanel: vi.fn(),
      addError: vi.fn(),
      showBlocked: vi.fn(async() => undefined),
      startPrivateUsernameInviteHandoff: vi.fn(async() => undefined),
      rejectPendingPrivateUsernameInviteHandoff: vi.fn(async() => undefined),
      importApp: vi.fn(async() => undefined)
    };
  }

  const boot = (profile: ReturnType<typeof reservedProfile>['profile'], deps: ReturnType<typeof dependencies>) =>
    bootReservedInviteAccountProfile(profile, false, deps as unknown as Parameters<typeof bootReservedInviteAccountProfile>[2]);

  it('shows the card, with no way to forget or change, when the pinned server identity changes', async() => {
    const {profile, server} = reservedProfile('chat.example');
    const deps = dependencies(async() => ({id: profileId, pinState: 'mismatch', pin: profile.pin, server}));

    await boot(profile, deps);

    expect(deps.showBlocked).toHaveBeenCalledWith('chat.example', 'Teagram.Server.KeyMismatch', expect.any(Function));
    expect(deps.rejectPendingPrivateUsernameInviteHandoff).toHaveBeenCalledWith('server-identity-mismatch');
    expect(deps.showPanel).not.toHaveBeenCalled();
    expect(deps.importApp).not.toHaveBeenCalled();
  });

  it('connects to Teagram\'s server when its listed key replaced the confirmed one', async() => {
    const {profile, server} = reservedProfile('server.teagram.io');
    const deps = dependencies(async() => ({id: profileId, pinState: 'match', pin: server.pin, server}));

    await boot(profile, deps);

    expect(deps.showBlocked).not.toHaveBeenCalled();
    expect(deps.importApp).toHaveBeenCalledOnce();
  });

  it('refuses an unlisted key of Teagram\'s server in the account tab', async() => {
    const {profile} = reservedProfile('server.teagram.io');
    const deps = dependencies(async() => { throw new OwnServerKeyError('b'.repeat(64)); });

    await boot(profile, deps);

    expect(deps.showBlocked).toHaveBeenCalledWith('server.teagram.io', 'Teagram.Server.OwnKeyMismatch', expect.any(Function));
    expect(deps.importApp).not.toHaveBeenCalled();
    expect(deps.probeWebSocket).not.toHaveBeenCalled();
  });
});
