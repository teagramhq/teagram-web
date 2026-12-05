import {afterEach, describe, expect, it, vi} from 'vitest';
import {bootReservedInviteAccountProfile} from '../bootstrapPrivateUsernameInviteAccount';

vi.mock('@helpers/privateUsernameInviteAccountHandoff', () => ({
  getReservedInviteAccountProfileRejection: vi.fn(() => undefined)
}));

describe('reserved private username invite account profile', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('does not offer forget or choose another when the pinned server identity changes', async() => {
    const profileId = `custom-${'a'.repeat(64)}`;
    const pin = {
      host: 'chat.example',
      endpoint: 'wss://chat.example/apiws',
      dc_id: 1,
      key_fingerprint: 'a'.repeat(64)
    };
    const discovered = {
      host: 'chat.example',
      id: profileId,
      target: {mode: 'private', endpoint: pin.endpoint},
      pin,
      spkiFingerprint: 'b'.repeat(64),
      guestSignUpEnabled: false
    };
    const profile = {host: 'chat.example', id: profileId, pin};
    const showServerIdentityChanged = vi.fn((
      _discovered: unknown,
      _pin: unknown,
      _id: string,
      options?: {allowForget?: boolean, allowChooseAnother?: boolean}
    ) => {
      if(options?.allowChooseAnother !== false) {
        const button = document.createElement('button');
        button.textContent = 'Choose another server';
        document.body.append(button);
      }
      if(options?.allowForget !== false) {
        const button = document.createElement('button');
        button.textContent = 'Forget this server';
        document.body.append(button);
      }
    });
    const dependencies = {
      buildTarget: undefined,
      pageHost: 'web.teagram.io',
      pinMatches: vi.fn(() => false),
      resolveServerProfile: vi.fn(async() => ({
        id: profileId,
        pinState: 'mismatch',
        pin,
        server: discovered
      })),
      websocketConnectionFailureMessage: vi.fn(() => 'Could not connect'),
      setServerSelectionPolicy: vi.fn(),
      setActiveContext: vi.fn(),
      setConnectPolicy: vi.fn(),
      setServerSelectionAction: vi.fn(),
      createServerSelectionAction: vi.fn(),
      probeWebSocket: vi.fn(async() => true),
      showPanel: vi.fn(() => {
        const card = document.createElement('div');
        document.body.append(card);
        return {card};
      }),
      addError: vi.fn(),
      serverDiscoveryErrorMessage: vi.fn(() => 'Could not discover this server'),
      showServerIdentityChanged,
      startPrivateUsernameInviteHandoff: vi.fn(async() => undefined),
      rejectPendingPrivateUsernameInviteHandoff: vi.fn(async() => undefined),
      importApp: vi.fn(async() => undefined)
    } as unknown as Parameters<typeof bootReservedInviteAccountProfile>[2];

    await bootReservedInviteAccountProfile(profile, false, dependencies);

    expect(showServerIdentityChanged).toHaveBeenCalledWith(discovered, pin, profileId, {
      allowForget: false,
      allowChooseAnother: false
    });
    expect([...document.querySelectorAll('button')].map((button) => button.textContent)).not.toContain('Forget this server');
    expect([...document.querySelectorAll('button')].map((button) => button.textContent)).not.toContain('Choose another server');
  });
});
