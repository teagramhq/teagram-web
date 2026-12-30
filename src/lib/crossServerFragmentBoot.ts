import {createCrossServerFragmentRouter} from '@lib/crossServerFragmentRouter';
import {CROSS_SERVER_PROFILE_QUERY_PARAM, makeServerLocalFragment, readCrossServerProfileContext, writeCrossServerProfileContext} from '@lib/crossServerFragment';
import type {CrossServerProfileContext} from '@lib/crossServerFragment';
import {decodeFragmentLink, FragmentLinkError, toHex, type FragmentLink, type InviteSecret} from '@lib/fragmentLink';
import {markPrivateUsernameInviteForElsewhere, RETRYABLE_INVITE_HANDOFF_TIMEOUT_MS} from '@helpers/capturePrivateUsernameInvite';
import {isPrivateUsernameInviteAccountHandoffPending, preparePrivateUsernameInviteAccountHandoff, rejectPrivateUsernameInviteAccountHandoff} from '@helpers/privateUsernameInviteHandoff';

export type CrossServerBootPanel = {
  showPanel: (title: string, description?: string) => {shell: HTMLElement, card: HTMLElement},
  createButton: (label: string, onClick: () => void, secondary?: boolean) => HTMLButtonElement,
  addError: (card: HTMLElement, message: string) => void
};

type RouteContext = {targetWindow: Window, used: boolean, invite: boolean};
type TransferFailureReason = 'server-identity-mismatch' | 'invite-for-other-server' | 'server-identity-unavailable' | 'transfer-failed';
type PendingTransferFailure =
  | {host: string, reason: 'transfer-failed', fragment: string}
  | {host: string, reason: Exclude<TransferFailureReason, 'transfer-failed'>};

export function createPendingTransferFailure(fragment: string, host: string, reason: TransferFailureReason): PendingTransferFailure {
  return reason === 'transfer-failed' ? {host, reason, fragment} : {host, reason};
}

// The panel code stays in bootstrap and is passed in, so this module loads only when a hosted link arrives.
export function createBootCrossServerRouter(
  defaultHost: string,
  ui: CrossServerBootPanel,
  // resolves once whoever else reads an opened link has read it
  linksRead?: () => Promise<unknown>
) {
  const {showPanel, createButton, addError} = ui;

  function clearSourceHash(fragment: string) {
    if(location.hash === fragment) {
      history.replaceState(history.state, '', `${location.pathname}${location.search}`);
      // The navigation controller lives in the app chunk, which registers this reset once it has loaded.
      (window as any).__TEAGRAM_CLEAR_APP_HASH__?.();
    }
    if(fragment.startsWith('#~Z')) {
      (window as any).__TEAGRAM_CLEAR_CAPTURED_PRIVATE_USERNAME_INVITE__?.(fragment);
      (window as any).__TEAGRAM_CLEAR_PRIVATE_USERNAME_INVITE__?.(fragment);
    }
  }

  // the invites on their way from this page to their new tabs
  const handovers = new Set<Promise<boolean>>();
  // the panel that says why an invite did not arrive, until another one takes its place
  let failureShell: HTMLElement | undefined;
  // the presses of "Try again" not yet answered, whose question stands where that panel was
  let retrying = 0;
  let activeConfirmationShell: HTMLElement | undefined;
  let retryRoute: (fragment: string) => void = () => {};
  const pendingTransferFailures: PendingTransferFailure[] = [];

  function showPendingTransferFailures() {
    if(activeConfirmationShell?.isConnected || !pendingTransferFailures.length) return;
    const failures = pendingTransferFailures.splice(0);
    const {shell, card} = showPanel('Could not open this server');
    failureShell = shell;
    failures.forEach((failure) => {
      addError(card, failure.reason === 'server-identity-mismatch' ?
        'The server identity changed. The invite was discarded for your safety.' : failure.reason === 'server-identity-unavailable' ?
          `This invite is for ${failure.host}. Open it on ${failure.host} to continue.` : failure.reason === 'invite-for-other-server' ?
            `This invite is for a different server (${failure.host}), so it was not added here.` :
            'The invite could not be transferred. It is still available; try again.');
      if(failure.reason === 'transfer-failed') card.append(createButton('Try again', () => retryRoute(failure.fragment)));
    });
  }

  function confirm(host: string, signal: AbortSignal, isCurrent: () => boolean, link: FragmentLink) {
    return new Promise<{confirmed: boolean, context?: RouteContext, dispose: () => void}>((resolve) => {
      let settled = false;
      let context: RouteContext | undefined;
      const {shell, card} = showPanel(
        'Open link on another server',
        'This is a different server. Your current account stays signed in in this tab; signing in there is separate.'
      );
      activeConfirmationShell = shell;
      const server = document.createElement('p');
      server.textContent = host;
      server.dir = 'ltr';
      card.append(server);

      const finish = (confirmed: boolean, targetWindow?: Window) => {
        if(settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        if(activeConfirmationShell === shell) activeConfirmationShell = undefined;
        if(targetWindow) context = {targetWindow, used: false, invite: link.type === 5};
        shell.remove();
        showPendingTransferFailures();
        resolve({
          confirmed,
          ...(context ? {context} : {}),
          dispose() {
            shell.remove();
            if(context && !context.used) context.targetWindow.close();
          }
        });
      };
      const onAbort = () => finish(false);

      const confirmButton = createButton('Confirm and open', () => {
        if(signal.aborted || !isCurrent()) {
          finish(false);
          return;
        }
        const targetWindow = window.open('about:blank', '_blank');
        if(!targetWindow) {
          addError(card, 'Allow pop-ups to open this server in a new tab.');
          return;
        }
        finish(true, targetWindow);
      });
      card.append(confirmButton);
      card.append(createButton('Cancel', () => finish(false), true));
      confirmButton.focus();
      signal.addEventListener('abort', onAbort, {once: true});
      if(signal.aborted) onAbort();
    });
  }

  function open(link: FragmentLink, context: RouteContext, signal: AbortSignal, fragment: string) {
    if(signal.aborted || !link.host) return;
    const localFragment = link.type === 5 ? '' : makeServerLocalFragment(link);
    const targetUrl = new URL(location.href);
    targetUrl.searchParams.delete('account');
    targetUrl.searchParams.delete('__tg_server');
    targetUrl.searchParams.delete('__tg_target');
    targetUrl.searchParams.set(CROSS_SERVER_PROFILE_QUERY_PARAM, '1');
    targetUrl.hash = localFragment;
    let inviteHandoff: ReturnType<typeof preparePrivateUsernameInviteAccountHandoff>;
    let identityRejected = false;
    let inviteForOtherServer = false;
    let targetUnavailable = false;
    if(link.type === 5) {
      markPrivateUsernameInviteForElsewhere(fragment);
      inviteHandoff = preparePrivateUsernameInviteAccountHandoff(toHex(link.secret) as InviteSecret, window, {
        targetWindow: context.targetWindow,
        targetHost: link.host,
        timeoutMs: RETRYABLE_INVITE_HANDOFF_TIMEOUT_MS,
        onIdentityMismatch: () => { identityRejected = true; },
        onInviteForOtherServer: () => { inviteForOtherServer = true; },
        onTargetUnavailable: () => { targetUnavailable = true; }
      });
      if(!inviteHandoff) throw new Error('The invite could not be prepared for the confirmed server.');
    }
    try {
      context.targetWindow.sessionStorage.clear();
      writeCrossServerProfileContext(context.targetWindow.sessionStorage, link.host, localFragment || undefined);
      if(!context.invite) context.targetWindow.opener = null;
      if(inviteHandoff) {
        context.used = true;
        const reportTransferFailure = () => {
          const reason: TransferFailureReason = identityRejected ? 'server-identity-mismatch' :
            targetUnavailable ? 'server-identity-unavailable' : inviteForOtherServer ? 'invite-for-other-server' : 'transfer-failed';
          if(reason !== 'transfer-failed') clearSourceHash(fragment);
          try {
            context.targetWindow.close();
          } catch(error) {
            console.error('could not close the failed invite tab', error);
          }
          pendingTransferFailures.push(createPendingTransferFailure(fragment, link.host ?? defaultHost, reason));
          showPendingTransferFailures();
        };
        const finishTransfer = (transferred: boolean) => {
          if(transferred) clearSourceHash(fragment);
          else reportTransferFailure();
          return transferred;
        };
        const handover: Promise<boolean> = inviteHandoff.transferTo(targetUrl).then(finishTransfer, (error) => {
          console.error('invite account handoff failed', error);
          return finishTransfer(false);
        }).finally(() => handovers.delete(handover));
        handovers.add(handover);
        return;
      } else {
        context.targetWindow.location.replace(targetUrl.href);
      }
      context.used = true;
      clearSourceHash(fragment);
    } catch{
      inviteHandoff?.cancel();
      throw new Error('The separate server tab could not be prepared. Check browser storage and pop-up settings.');
    }
  }

  const router = createCrossServerFragmentRouter({
    defaultHost,
    async decode(fragment) {
      if(!/^#~(?!(?:[A-P]|[a-z0-9_-]))/.test(fragment)) return;
      try {
        return decodeFragmentLink(fragment);
      } catch(error) {
        if(error instanceof FragmentLinkError) return;
        throw error;
      }
    },
    getHash: () => location.hash,
    // either answer takes the link out of the address, also from under a reader that is still on it
    confirm: async(...args) => {
      const confirmation = await confirm(...args);
      await linksRead?.();
      return confirmation;
    },
    resolveServer: async(host) => host,
    open: async(link, host, context, signal, fragment) => {
      if(host !== link.host || !context) throw new Error('The confirmed host no longer matches this link');
      await open(link, context, signal, fragment);
    },
    onCancel: clearSourceHash,
    onError: () => {
      const {card} = showPanel('Could not open this server');
      addError(card, 'The separate server tab could not be opened. Check browser storage and pop-up settings.');
    }
  });
  retryRoute = (fragment) => {
    retrying++;
    void router.route(fragment, true).finally(() => retrying--);
  };
  router.listen(window);
  // resolves to whether no invite still needs this page: none failed on the way, is being tried
  // again, or has its failure still to be read
  const handedOver = async() => (await Promise.all(Array.from(handovers))).every(Boolean) &&
    !retrying && !pendingTransferFailures.length && !failureShell?.isConnected;
  return Object.assign(router, {handedOver});
}

export async function routeHostedStartupFragment(
  fragment: string,
  defaultHost: string,
  route: (fragment: string) => Promise<boolean>
) {
  try {
    const link = decodeFragmentLink(fragment);
    if(link.host && link.host !== defaultHost) await route(fragment);
  } catch(error) {
    if(!(error instanceof FragmentLinkError)) throw error;
  }
}

export type CrossServerProfileBootDeps = CrossServerBootPanel & {
  setPolicy: () => void,
  restore: (host: string) => Promise<boolean>,
  // a link was opened in this tab since it started
  openedLink: () => boolean,
  startSelection: (
    // `false` when the server could not be switched to
    onSelected: (host: string) => Promise<boolean | void>
  ) => Promise<(givenUp: () => void) => Promise<unknown>>
};

// A tab opened for a linked server either restores that server's own profile or asks the user to confirm the server.
export async function bootCrossServerProfile(context: CrossServerProfileContext, deps: CrossServerProfileBootDeps) {
  const {host} = context;
  deps.setPolicy();
  if(context.ready && await deps.restore(host)) return;

  const select = await deps.startSelection(async(selectedHost) => {
    const savedContext = readCrossServerProfileContext();
    const pendingFragment = savedContext?.host === selectedHost && savedContext.pendingFragment === location.hash ?
      savedContext.pendingFragment : undefined;
    try {
      writeCrossServerProfileContext(sessionStorage, selectedHost, pendingFragment, true);
    } catch(error) {
      const {card} = deps.showPanel('Could not prepare this server profile');
      deps.addError(card, error instanceof Error ? error.message : 'Browser storage is unavailable.');
      return;
    }
    // A reload would lose that link, an invite being held in memory only, and the next page would
    // take the older invite a sender still holds. So the tab goes on in this document
    if(deps.openedLink()) return deps.restore(selectedHost);
    location.reload();
  });
  // the sender of an invite keeps it, and this tab, for as long as its server can be tried again
  void select(() => {
    if(!readCrossServerProfileContext()?.ready && isPrivateUsernameInviteAccountHandoffPending()) {
      rejectPrivateUsernameInviteAccountHandoff();
    }
  });
}
