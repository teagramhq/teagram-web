import type {MtprotoTarget} from '@config/mtprotoTarget';
import {
  isOwnServerHost,
  isStorageError,
  OwnServerKeyError,
  OwnServerKeyListError,
  type DiscoveredServer,
  type ServerSelectionAction
} from '@config/serverSelection';
import type {BootShellString} from '@config/bootShell';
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
  setServerSelectionPolicy: () => void,
  setActiveContext: (id: string, host: string, target: MtprotoTarget, discovered?: DiscoveredServer) => void,
  setConnectPolicy: (host: string, target?: MtprotoTarget, enforceInCurrentDocument?: boolean) => void,
  setServerSelectionAction: (action?: ServerSelectionAction) => void,
  createAppAction: (host: string, locked?: boolean) => ServerSelectionAction,
  probeWebSocket: (endpoint: string) => Promise<boolean>,
  showPanel: (title: string, description?: string) => {card: HTMLElement},
  addError: (card: HTMLElement, message: string) => void,
  // the sign-in card with the reason and "Try again"
  showBlocked: (host: string, key: BootShellString, retry: () => void) => Promise<void>,
  // that card gives way to the app's, when a "Try again" on it worked
  releaseBlocked: () => Promise<void>,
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
    setServerSelectionPolicy,
    setActiveContext,
    setConnectPolicy,
    setServerSelectionAction,
    createAppAction,
    probeWebSocket,
    showPanel,
    addError,
    showBlocked,
    releaseBlocked,
    startPrivateUsernameInviteHandoff,
    rejectPendingPrivateUsernameInviteHandoff,
    importApp
  } = dependencies;

  setServerSelectionPolicy();
  const startAccountTab = async() => {
    const accountHandoff = await import('@helpers/privateUsernameInviteAccountHandoff');
    if(persistProfileForAccountTab) {
      try {
        accountHandoff.storePrivateUsernameInviteAccountProfileContext(profile);
      } catch(error) {
        console.error('Could not keep the reserved account server profile', error);
        await showBlocked(profile.host, 'Teagram.Server.SaveFailed', retry);
        return;
      }
    }
    await releaseBlocked();
    await startPrivateUsernameInviteHandoff();
    await importApp();
  };
  // detached from startup: what it throws is told on the card
  const retry = (): void => void bootReservedInviteAccountProfile(profile, persistProfileForAccountTab, dependencies)
  .catch(showFailure);
  const showFailure = async(error: unknown) => {
    console.error('Could not restore the reserved account server profile', error);
    await showBlocked(profile.host, error instanceof OwnServerKeyListError ? 'Teagram.Server.LoadFailed' :
      isStorageError(error) ? 'Teagram.Server.SaveFailed' : 'Teagram.Server.LockedUnreachable', retry);
  };
  const reject = async(reason: InviteIdentityRejection, message: string) => {
    await rejectPendingPrivateUsernameInviteHandoff(reason);
    const {card} = showPanel('Could not verify this server profile');
    addError(card, message);
  };
  // the server is not the confirmed one: the invite is dropped and the card says why
  const rejectIdentity = async(key: BootShellString) => {
    await rejectPendingPrivateUsernameInviteHandoff('server-identity-mismatch');
    await showBlocked(profile.host, key, retry);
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
    if(error instanceof OwnServerKeyError) {
      console.error('Could not restore the reserved account server profile', error);
      await rejectIdentity('Teagram.Server.OwnKeyMismatch');
    } else {
      await showFailure(error);
    }
    return;
  }
  // Teagram's server was checked against the listed keys, and its pin follows them
  if(resolved.pinState === 'mismatch' || resolved.id !== profile.id ||
    !isOwnServerHost(profile.host) && !pinMatches(resolved.server, profile.pin)) {
    await rejectIdentity('Teagram.Server.KeyMismatch');
    return;
  }
  if(!await probeWebSocket(resolved.server.target.endpoint)) {
    await showBlocked(profile.host, 'Teagram.Server.LockedUnreachable', retry);
    return;
  }

  setActiveContext(resolved.id, profile.host, resolved.server.target, resolved.server);
  setConnectPolicy(profile.host, resolved.server.target, true);
  setServerSelectionAction(createAppAction(profile.host, true));
  await startAccountTab();
}
