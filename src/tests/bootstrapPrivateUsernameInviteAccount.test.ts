import {afterEach, describe, expect, it, vi} from 'vitest';
import {bootReservedInviteAccountProfile} from '../bootstrapPrivateUsernameInviteAccount';
import {OwnServerKeyError, OwnServerKeyListError, ServerUnreachableError} from '@config/serverSelection';
import {createBootSignInCard} from '@/pages/bootSignInCard';

vi.mock('@helpers/themeController', () => ({default: {setThemeListener: vi.fn()}}));
vi.mock('@environment/touchSupport', () => ({default: true}));
const storeProfile = vi.hoisted(() => vi.fn());
vi.mock('@helpers/privateUsernameInviteAccountHandoff', () => ({
  getReservedInviteAccountProfileRejection: vi.fn(() => undefined),
  storePrivateUsernameInviteAccountProfileContext: storeProfile
}));

describe('reserved private username invite account profile', () => {
  afterEach(() => {
    document.body.replaceChildren();
    storeProfile.mockReset();
    vi.restoreAllMocks();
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
      releaseBlocked: vi.fn(async() => undefined),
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

    expect(deps.showBlocked).toHaveBeenCalledWith('chat.example', 'Teagram.Server.KeyMismatch', expect.any(Function), {server, pin: profile.pin});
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
    expect(deps.rejectPendingPrivateUsernameInviteHandoff).not.toHaveBeenCalled();
    expect(deps.importApp).not.toHaveBeenCalled();
    expect(deps.probeWebSocket).not.toHaveBeenCalled();
  });

  // an account tab of a page on the build target: no pin, and the server is the one the build names
  function buildTargetTab(host: string, resolve: () => Promise<unknown>) {
    const buildTarget = {mode: 'private', endpoint: `wss://${host}/apiws`};
    return {profile: {host, id: 'default'}, deps: {...dependencies(resolve), buildTarget}};
  }

  it.each(['web.teagram.io', 'server.teagram.io'])('opens no connection to an unlisted key of %s named by the build', async(host) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const {profile, deps} = buildTargetTab(host, async() => { throw new OwnServerKeyError('b'.repeat(64)); });

    await bootReservedInviteAccountProfile(profile, false, deps as unknown as Parameters<typeof bootReservedInviteAccountProfile>[2]);

    expect(deps.showBlocked).toHaveBeenCalledWith(host, 'Teagram.Server.OwnKeyMismatch', expect.any(Function));
    expect(deps.setActiveContext).not.toHaveBeenCalled();
    expect(deps.setConnectPolicy).not.toHaveBeenCalled();
    expect(deps.startPrivateUsernameInviteHandoff).not.toHaveBeenCalled();
    expect(deps.importApp).not.toHaveBeenCalled();
  });

  it.each(['web.teagram.io', 'server.teagram.io'])('gives the account tab of %s the server it checked, not the key the build names', async(host) => {
    const {server} = reservedProfile(host);
    const {profile, deps} = buildTargetTab(host, async() => ({id: 'default', pinState: 'match', pin: server.pin, server}));
    // the build still names the key the server had before it was changed
    Object.assign(deps.buildTarget, {fingerprint: 'retired'});
    Object.assign(server.target, {fingerprint: 'listed'});

    await bootReservedInviteAccountProfile(profile, false, deps as unknown as Parameters<typeof bootReservedInviteAccountProfile>[2]);

    expect(deps.resolveServerProfile).toHaveBeenCalledWith(host);
    expect(deps.setActiveContext).toHaveBeenCalledWith('default', host, server.target, server);
    expect(deps.setConnectPolicy).toHaveBeenCalledWith(host, server.target, true);
    expect(deps.importApp).toHaveBeenCalledOnce();
  });

  it('asks no other server for its key before the account tab starts on the build target', async() => {
    const {profile, deps} = buildTargetTab('chat.example', async() => { throw new Error('unexpected'); });

    await bootReservedInviteAccountProfile(profile, false, deps as unknown as Parameters<typeof bootReservedInviteAccountProfile>[2]);

    expect(deps.resolveServerProfile).not.toHaveBeenCalled();
    expect(deps.setActiveContext).toHaveBeenCalledWith('default', 'chat.example', deps.buildTarget, undefined);
    expect(deps.setConnectPolicy).toHaveBeenCalledWith('chat.example', deps.buildTarget, true);
    expect(deps.importApp).toHaveBeenCalledOnce();
  });

  const full = () => new DOMException('full', 'QuotaExceededError');

  it('says that the verified profile could not be kept, and goes on once it can', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const {profile, server} = reservedProfile('server.teagram.io');
    let attempts = 0;
    const deps = dependencies(async() => {
      if(!attempts++) throw new Error('offline');
      return {id: profileId, pinState: 'match', pin: server.pin, server};
    });
    storeProfile.mockImplementationOnce(() => { throw full(); });
    const lastRetry = () => (deps.showBlocked.mock.lastCall as unknown[])[2] as () => void;
    await bootReservedInviteAccountProfile(profile, true, deps as unknown as Parameters<typeof bootReservedInviteAccountProfile>[2]);

    lastRetry()();

    await vi.waitFor(() => expect(deps.showBlocked).toHaveBeenLastCalledWith('server.teagram.io', 'Teagram.Server.SaveFailed', expect.any(Function)));
    expect(deps.importApp).not.toHaveBeenCalled();
    expect(deps.releaseBlocked).not.toHaveBeenCalled();

    lastRetry()();

    await vi.waitFor(() => expect(deps.importApp).toHaveBeenCalledOnce());
  });

  it.each([
    ['the pin of Teagram\'s server cannot be written', async() => { throw full(); }, 'Teagram.Server.SaveFailed'],
    ['the server cannot be reached', async() => { throw new ServerUnreachableError('offline'); }, 'Teagram.Server.LockedUnreachable'],
    ['the page fails on its own', async() => { throw new Error('unexpected'); }, 'Teagram.Server.LoadFailed'],
    ['the build lists no key', async() => { throw new OwnServerKeyListError(); }, 'Teagram.Server.LoadFailed']
  ])('says so when %s', async(_name, resolve, key) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const {profile} = reservedProfile('server.teagram.io');
    const deps = dependencies(resolve);

    await boot(profile, deps);

    expect(deps.showBlocked).toHaveBeenCalledWith('server.teagram.io', key, expect.any(Function));
  });

  it('says so on the card when a retry fails later than that', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const {profile, server} = reservedProfile('server.teagram.io');
    let attempts = 0;
    const deps = dependencies(async() => {
      if(!attempts++) throw new Error('offline');
      return {id: profileId, pinState: 'match', pin: server.pin, server};
    });
    deps.importApp.mockRejectedValue(new TypeError('chunk'));
    await boot(profile, deps);

    ((deps.showBlocked.mock.lastCall as unknown[])[2] as () => void)();

    await vi.waitFor(() => expect(deps.showBlocked).toHaveBeenCalledTimes(2));
  });

  it('leaves only the app\'s screen after "Try again" on the blocked card works', async() => {
    const {profile, server} = reservedProfile('server.teagram.io');
    const card = createBootSignInCard((key) => [key], {submit: () => retry()});
    let retry: () => void;
    let attempts = 0;
    const deps = dependencies(async() => {
      if(!attempts++) throw new Error('offline');
      return {id: profileId, pinState: 'match', pin: server.pin, server};
    });
    deps.showBlocked.mockImplementation(async(...args: unknown[]) => {
      retry = args[2] as () => void;
      card.update({retry: true});
      card.show();
    });
    deps.releaseBlocked.mockImplementation(async() => { card.handOver(() => false); });
    deps.importApp.mockImplementation(async() => {
      const app = document.createElement('main');
      app.id = 'auth-pages';
      app.append(document.createElement('input'));
      document.body.append(app);
    });
    document.body.classList.add('has-auth-pages');
    await boot(profile, deps);

    retry();

    await vi.waitFor(() => expect(deps.importApp).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(document.querySelectorAll('#auth-pages')).toHaveLength(1));
    expect(document.querySelector('#auth-pages').tagName).toBe('MAIN');
    document.body.classList.remove('has-auth-pages');
  });
});
