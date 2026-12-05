import type {CrossServerProfileContext} from '@lib/crossServerFragment';
import type {DiscoveredServer, ServerSelectionAction, ServerSelectionState} from '@config/serverSelection';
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
  createServerSelectionAction: (
    initial: ServerSelectionState,
    initialActiveHost?: string,
    keepDefaultInviteInDocument?: boolean,
    onSelected?: (host: string, id: string, server: DiscoveredServer, signal: AbortSignal) => Promise<void>
  ) => ServerSelectionAction,
  startPrivateUsernameInviteHandoff: () => Promise<unknown>,
  rejectPendingPrivateUsernameInviteHandoff: (reason?: 'server-identity-mismatch') => Promise<unknown>,
  importApp: () => Promise<unknown>,
  startSelectionApp: (action: ServerSelectionAction) => Promise<void>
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
          dependencies.setServerSelectionAction(dependencies.createServerSelectionAction({phase: 'connected', host, locked: true}, host));
          await dependencies.startPrivateUsernameInviteHandoff();
          await dependencies.importApp();
          return true;
        }
      } catch(error) {
        console.error('Could not restore the linked server profile', error);
      }
      return false;
    },
    async startSelection(onSelected) {
      const action = dependencies.createServerSelectionAction({phase: 'checking', host, locked: true}, undefined, false, onSelected);
      await dependencies.startSelectionApp(action);
      return action.select;
    }
  });
}
