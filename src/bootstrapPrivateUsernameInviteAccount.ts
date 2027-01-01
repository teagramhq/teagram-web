import type {MtprotoTarget} from '@config/mtprotoTarget';
import {
  isOwnServerHost,
  type DiscoveredServer,
  type ServerSelectionAction
} from '@config/serverSelection';
import type {ChangedIdentity} from './bootstrapServerCard';
import type {BootShellString} from '@config/bootShell';
import {lockedServerErrorKey} from '@config/serverFailureKeys';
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
  showBlocked: (host: string, key: BootShellString, retry: () => void, changed?: ChangedIdentity) => Promise<void>,
  // the app's card is to take over: from that one when a "Try again" on it worked, else from one that
  // stands by unseen, to say that the app or its card did not load
  releaseBlocked: (host: string) => Promise<void>,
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
    await releaseBlocked(profile.host);
    await startPrivateUsernameInviteHandoff();
    await importApp();
  };
  // detached from startup: what it throws is told on the card
  const retry = (): void => void bootReservedInviteAccountProfile(profile, persistProfileForAccountTab, dependencies)
  .catch(showFailure);
  const showFailure = async(error: unknown) => {
    console.error('Could not restore the reserved account server profile', error);
    await showBlocked(profile.host, lockedServerErrorKey(profile.host, error), retry);
  };
  const reject = async(reason: InviteIdentityRejection, message: string) => {
    await rejectPendingPrivateUsernameInviteHandoff(reason);
    const {card} = showPanel('Could not verify this server profile');
    addError(card, message);
  };
  const accountHandoff = await import('@helpers/privateUsernameInviteAccountHandoff');
  const profileRejection = accountHandoff.getReservedInviteAccountProfileRejection(profile, buildTarget, pageHost);
  if(profileRejection) {
    await reject(profileRejection.reason, profileRejection.message);
    return;
  }

  if(profile.id === 'default' && !profile.pin && buildTarget) {
    const host = buildTarget.mode === 'private' ? new URL(buildTarget.endpoint).hostname : pageHost;
    let target = buildTarget;
    let discovered: DiscoveredServer;
    // a build may name Teagram's server too: its key is checked before anything connects, and what
    // passed is connected to, as the key the build names may have been retired since
    if(isOwnServerHost(host)) {
      try {
        ({server: discovered} = await resolveServerProfile(host));
        target = discovered.target;
      } catch(error) {
        await showFailure(error);
        return;
      }
    }
    setActiveContext('default', host, target, discovered);
    setConnectPolicy(host, target, true);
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
    // the invite stays with its sender while "Try again" is offered, for an unlisted key too
    await showFailure(error);
    return;
  }
  // Teagram's server was checked against the listed keys, and its pin follows them
  if(resolved.pinState === 'mismatch' || resolved.id !== profile.id ||
    !isOwnServerHost(profile.host) && !pinMatches(resolved.server, profile.pin)) {
    // the server is not the confirmed one: the invite is dropped and the card says why
    await rejectPendingPrivateUsernameInviteHandoff('server-identity-mismatch');
    const pin = resolved.pinState === 'mismatch' ? resolved.pin :
      pinMatches(resolved.server, profile.pin) ? undefined : profile.pin;
    await showBlocked(profile.host, 'Teagram.Server.KeyMismatch', retry, pin && {server: resolved.server, pin});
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
