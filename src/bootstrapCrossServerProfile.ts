import type {CrossServerProfileContext} from '@lib/crossServerFragment';
import {OwnServerKeyError, type DiscoveredServer, type ServerSelectionAction} from '@config/serverSelection';
import {CROSS_SERVER_PROFILE_CONTEXT_KEY} from '@config/serverHost';
import {clearCrossServerProfileFragment, readCrossServerProfileContext} from '@lib/crossServerFragment';

type Dependencies = {
  showPanel: (title: string, description?: string) => {shell: HTMLElement, card: HTMLElement},
  createButton: (label: string, onClick: () => void | Promise<void>, secondary?: boolean) => HTMLButtonElement,
  addError: (card: HTMLElement, message: string) => void,
  setServerSelectionPolicy: () => void,
  resolveServerProfile: typeof import('@config/serverSelection').resolveServerProfile,
  probeWebSocket: (endpoint: string) => Promise<boolean>,
  setActiveContext: (id: string, host: string, target: DiscoveredServer['target'], discovered?: DiscoveredServer) => void,
  setConnectPolicy: (host: string, target?: DiscoveredServer['target'], enforceInCurrentDocument?: boolean) => void,
  setServerSelectionAction: (action?: ServerSelectionAction) => void,
  createAppAction: (host: string, locked?: boolean) => ServerSelectionAction,
  startPrivateUsernameInviteHandoff: () => Promise<unknown>,
  rejectPendingPrivateUsernameInviteHandoff: (reason?: 'server-identity-mismatch') => Promise<unknown>,
  importApp: () => Promise<unknown>,
  // the card with the linked server fixed in it; resolves to the function that checks it. "refused"
  // is a key this tab has just been shown: the card then says so, and checks again at "Try again"
  startLinkedSelection: (
    host: string,
    onSelected: (host: string) => Promise<void>,
    refused?: OwnServerKeyError
  ) => Promise<() => Promise<unknown>>
};

export async function bootCrossServerProfileContext(dependencies: Dependencies) {
  const context = readCrossServerProfileContext();
  if(!context) {
    try {
      sessionStorage.removeItem(CROSS_SERVER_PROFILE_CONTEXT_KEY);
    } catch{}
    return false;
  }

  (window as any).__TEAGRAM_CLEAR_CROSS_SERVER_PROFILE_FRAGMENT__ = clearCrossServerProfileFragment;
  await bootCrossServerProfile(context, dependencies);
  return true;
}

export async function bootCrossServerProfile(context: CrossServerProfileContext, dependencies: Dependencies) {
  const {host} = context;
  const {bootCrossServerProfile: boot} = await import('@lib/crossServerFragmentBoot');
  let refused: OwnServerKeyError;
  await boot(context, {
    showPanel: dependencies.showPanel,
    createButton: dependencies.createButton,
    addError: dependencies.addError,
    setPolicy: dependencies.setServerSelectionPolicy,
    async restore() {
      try {
        const profile = await dependencies.resolveServerProfile(host);
        if(profile.pinState === 'mismatch') {
          await dependencies.rejectPendingPrivateUsernameInviteHandoff('server-identity-mismatch');
          return false;
        }
        if(profile.pinState === 'match' && await dependencies.probeWebSocket(profile.server.target.endpoint)) {
          dependencies.setActiveContext(profile.id, host, profile.server.target, profile.server);
          dependencies.setConnectPolicy(host, profile.server.target, true);
          dependencies.setServerSelectionAction(dependencies.createAppAction(host, true));
          await dependencies.startPrivateUsernameInviteHandoff();
          try {
            await dependencies.importApp();
          } catch(error) {
            // the server passed: checking it again would only reload into the same missing file
            console.error('Could not load the app', error);
            const {card} = dependencies.showPanel('Could not load Teagram');
            dependencies.addError(card, 'Reload this page to try again.');
            card.append(dependencies.createButton('Reload Page', () => location.reload()));
          }
          return true;
        }
      } catch(error) {
        console.error('Could not restore the linked server profile', error);
        if(error instanceof OwnServerKeyError) refused = error;
      }
      return false;
    },
    startSelection: (onSelected) => dependencies.startLinkedSelection(host, onSelected, refused)
  });
}
