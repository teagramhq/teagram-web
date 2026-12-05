import type {MtprotoTarget} from '@config/mtprotoTarget';
import {
  type DiscoveredServer,
  type ServerSelectionAction,
  type ServerSelectionState
} from '@config/serverSelection';
import {
  getReservedInviteAccountProfileRejection,
  type PrivateUsernameInviteAccountProfileContext
} from '@helpers/privateUsernameInviteAccountHandoff';

type InviteIdentityRejection = 'server-identity-mismatch' | 'server-identity-unavailable' | 'invite-for-other-server';

type Dependencies = {
  buildTarget?: MtprotoTarget,
  pageHost: string,
  pinMatches: typeof import('@config/serverSelection').pinMatches,
  resolveServerProfile: typeof import('@config/serverSelection').resolveServerProfile,
  websocketConnectionFailureMessage: typeof import('@config/serverSelection').websocketConnectionFailureMessage,
  setServerSelectionPolicy: () => void,
  setActiveContext: (id: string, host: string, target: MtprotoTarget, discovered?: DiscoveredServer) => void,
  setConnectPolicy: (host: string, target?: MtprotoTarget, enforceInCurrentDocument?: boolean) => void,
  setServerSelectionAction: (action?: ServerSelectionAction) => void,
  createServerSelectionAction: (initial: ServerSelectionState, initialActiveHost?: string) => ServerSelectionAction,
  probeWebSocket: (endpoint: string) => Promise<boolean>,
  showPanel: (title: string, description?: string) => {card: HTMLElement},
  addError: (card: HTMLElement, message: string) => void,
  serverDiscoveryErrorMessage: (host: string, error: unknown) => string,
  showServerIdentityChanged: (
    discovered: DiscoveredServer,
    pin: NonNullable<PrivateUsernameInviteAccountProfileContext['pin']>,
    id: string,
    options?: {allowForget?: boolean, allowChooseAnother?: boolean}
  ) => void,
  startPrivateUsernameInviteHandoff: () => Promise<unknown>,
  rejectPendingPrivateUsernameInviteHandoff: (reason?: InviteIdentityRejection) => Promise<unknown>,
  importApp: () => Promise<unknown>
};

export async function bootReservedInviteAccountProfile(
  profile: PrivateUsernameInviteAccountProfileContext,
  persistProfileForAccountTab: boolean,
  dependencies: Dependencies
) {
  const {
    buildTarget,
    pageHost,
    pinMatches,
    resolveServerProfile,
    websocketConnectionFailureMessage,
    setServerSelectionPolicy,
    setActiveContext,
    setConnectPolicy,
    setServerSelectionAction,
    createServerSelectionAction,
    probeWebSocket,
    showPanel,
    addError,
    serverDiscoveryErrorMessage,
    showServerIdentityChanged,
    startPrivateUsernameInviteHandoff,
    rejectPendingPrivateUsernameInviteHandoff,
    importApp
  } = dependencies;

  setServerSelectionPolicy();
  const startAccountTab = async() => {
    const accountHandoff = await import('@helpers/privateUsernameInviteAccountHandoff');
    if(persistProfileForAccountTab) accountHandoff.storePrivateUsernameInviteAccountProfileContext(profile);
    await startPrivateUsernameInviteHandoff();
    await importApp();
  };
  const reject = async(reason: InviteIdentityRejection, message: string, mismatch?: {
    discovered: DiscoveredServer,
    pin: NonNullable<PrivateUsernameInviteAccountProfileContext['pin']>,
    id: string
  }) => {
    await rejectPendingPrivateUsernameInviteHandoff(reason);
    if(mismatch) {
      showServerIdentityChanged(mismatch.discovered, mismatch.pin, mismatch.id, {
        allowForget: false,
        allowChooseAnother: false
      });
    } else {
      const {card} = showPanel('Could not verify this server profile');
      addError(card, message);
    }
  };

  const accountHandoff = await import('@helpers/privateUsernameInviteAccountHandoff');
  const profileRejection = accountHandoff.getReservedInviteAccountProfileRejection(profile, buildTarget, pageHost);
  if(profileRejection) {
    await reject(profileRejection.reason, profileRejection.message);
    return;
  }

  if(profile.id === 'default' && !profile.pin && buildTarget) {
    const host = buildTarget.mode === 'private' ? new URL(buildTarget.endpoint).hostname : pageHost;
    setActiveContext('default', host, buildTarget);
    setConnectPolicy(host, buildTarget, true);
    await startAccountTab();
    return;
  }

  if(!profile.pin) {
    await reject('server-identity-unavailable', `The confirmed profile for ${profile.host} is no longer available.`);
    return;
  }

  let resolved: Awaited<ReturnType<typeof resolveServerProfile>>;
  try {
    resolved = await resolveServerProfile(profile.host);
  } catch(error) {
    console.error('Could not restore the reserved account server profile', error);
    const {card} = showPanel('Could not connect to this server');
    addError(card, serverDiscoveryErrorMessage(profile.host, error));
    return;
  }
  if(resolved.pinState === 'mismatch') {
    await reject('server-identity-mismatch', '', {discovered: resolved.server, pin: resolved.pin!, id: resolved.id});
    return;
  }
  if(resolved.id !== profile.id || !pinMatches(resolved.server, profile.pin)) {
    const mismatch = !pinMatches(resolved.server, profile.pin) ?
      {discovered: resolved.server, pin: profile.pin, id: profile.id} : undefined;
    await reject('server-identity-mismatch', `The confirmed profile for ${profile.host} changed.`, mismatch);
    return;
  }
  if(!await probeWebSocket(resolved.server.target.endpoint)) {
    const {card} = showPanel('Could not connect to this server');
    addError(card, websocketConnectionFailureMessage(profile.host));
    return;
  }

  setActiveContext(resolved.id, profile.host, resolved.server.target, resolved.server);
  setConnectPolicy(profile.host, resolved.server.target, true);
  setServerSelectionAction(createServerSelectionAction({phase: 'connected', host: profile.host, locked: true}, profile.host));
  await startAccountTab();
}
