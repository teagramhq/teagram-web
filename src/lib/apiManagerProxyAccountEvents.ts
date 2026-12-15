import type {ActiveAccountNumber} from '@lib/accounts/types';
import AccountController from '@lib/accounts/accountController';
import type {BroadcastEvents} from '@lib/rootScope';
import rootScope from '@lib/rootScope';
import type {State} from '@config/state';
import toggleStorages from '@helpers/toggleStorages';
import webPushApiManager from '@lib/webPushApiManager';
import pause from '@helpers/schedulers/pause';
import noop from '@helpers/noop';
import Modes from '@config/modes';
import {isPrivateUsernameV1InviteFragment} from '@/pages/privateUsernameInvite';
import {createAppURLForAccount} from '@lib/accounts/createAppURLForAccount';
import appNavigationController from '@components/appNavigationController';
import {setCurrentAccount} from '@lib/accounts/getCurrentAccount';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {replaceAppStateSilent} from '@stores/appState';

type LoggingOutPayload = BroadcastEvents['logging_out'];

type LoggingOutState = {
  handled: Set<string>,
  pending: LoggingOutPayload[],
  promise?: Promise<void>
};

const loggingOutStates = new WeakMap<object, LoggingOutState>();

type AccountData = Awaited<ReturnType<typeof AccountController.get>>;
export type AccountSwitchResult = 'switched' | 'reload';

export type AccountSwitchHost = {
  invoke: (method: string, params?: unknown) => Promise<unknown>,
  invokeVoid: (method: string, params?: unknown) => Promise<unknown>,
  closeMTProtoWorker: () => void,
  dispatchUserAuth: (single?: boolean, accountData?: AccountData) => Promise<void>,
  updateTabState: (key: 'accountNumber', value: ActiveAccountNumber) => void,
  serviceMessagePort?: {invokeVoid: (method: string, ...args: unknown[]) => unknown},
  resetAccountMirrors: () => void,
  mirrors: {state: State, peers: Record<string, unknown>}
};

export function handleLoggingOut(
  stateKey: object,
  payload: LoggingOutPayload,
  initialAccount: ActiveAccountNumber,
  actions: {
    log: {error: (message: string, error: unknown) => void},
    setAuthorized: () => Promise<unknown> | void,
    terminate: () => unknown,
    unregister: () => Promise<unknown> | undefined,
    closeWorker: () => void
  }
) {
  let state = loggingOutStates.get(stateKey);
  if(!state) {
    state = {handled: new Set(), pending: []};
    loggingOutStates.set(stateKey, state);
  }

  const eventKey = payload.eventId ? `event:${payload.eventId}` : `payload:${JSON.stringify([
    payload.accountNumber ?? null,
    payload.migrateTo ?? null,
    Object.entries(payload.moves ?? {}).sort(([a], [b]) => Number(a) - Number(b))
  ])}`;
  if(state.handled.has(eventKey)) return;
  state.handled.add(eventKey);
  state.pending.push(payload);
  if(state.promise) return;

  let keepHash = false;
  let clearSameSlotHash = false;
  const runCleanup = (action: () => unknown) => Promise.resolve().then(action).catch((error) => {
    actions.log.error('sign-out cleanup failed', error);
  });
  state.promise = Promise.all([
    runCleanup(() => toggleStorages(false, true)),
    Promise.race([runCleanup(() => actions.setAuthorized()), pause(3000)]),
    runCleanup(() => webPushApiManager.unsubscribe()),
    runCleanup(() => actions.terminate()),
    runCleanup(() => actions.unregister())
  ]).then(() => {
    let destination: ActiveAccountNumber | undefined = initialAccount;
    let shouldClear = false;
    for(const event of state!.pending.splice(0)) {
      if(event.accountNumber === undefined) {
        destination = undefined;
        shouldClear = true;
        keepHash = false;
        clearSameSlotHash = false;
      } else if(destination !== undefined && event.moves?.[destination]) {
        destination = event.moves[destination];
        keepHash = true;
        clearSameSlotHash = false;
      } else if(destination === event.accountNumber) {
        destination = event.migrateTo;
        shouldClear = !event.migrateTo;
        keepHash = false;
        clearSameSlotHash = event.migrateTo === initialAccount;
      }
    }
    reloadAfterLoggedOut(initialAccount, destination, shouldClear, keepHash, actions.closeWorker, clearSameSlotHash);
  }).finally(() => {
    state!.promise = undefined;
  });
}

export function reloadLoggedOut(
  currentAccount: ActiveAccountNumber,
  accountNumber: ActiveAccountNumber | undefined,
  migrateTo: ActiveAccountNumber | undefined,
  moves: Partial<Record<ActiveAccountNumber, ActiveAccountNumber>> | undefined,
  closeWorker: () => void
) {
  let destination: ActiveAccountNumber | undefined = currentAccount;
  let shouldClear = false;
  let keepHash = false;
  let clearSameSlotHash = false;
  if(!accountNumber) {
    destination = undefined;
    shouldClear = true;
  } else if(moves?.[currentAccount]) {
    destination = moves[currentAccount];
    keepHash = true;
  } else if(currentAccount === accountNumber) {
    destination = migrateTo;
    shouldClear = !migrateTo;
    clearSameSlotHash = migrateTo === currentAccount;
  }
  reloadAfterLoggedOut(currentAccount, destination, shouldClear, keepHash, closeWorker, clearSameSlotHash);
}

function reloadAfterLoggedOut(
  currentAccount: ActiveAccountNumber,
  destination: ActiveAccountNumber | undefined,
  shouldClear: boolean,
  keepHash: boolean,
  closeWorker: () => void,
  clearSameSlotHash = false
) {
  let url = new URL(location.href);
  if(shouldClear) {
    url.hash = url.hash.startsWith('#~') && !isPrivateUsernameV1InviteFragment(url.hash) ? url.hash : '';
    url.search = '';
  } else if(destination !== undefined && destination !== currentAccount) {
    url = createAppURLForAccount(destination, undefined, keepHash);
  } else if(clearSameSlotHash) {
    url.hash = '';
  }
  if(isPrivateUsernameV1InviteFragment(url.hash)) url.hash = '';
  if(Modes.test) url.searchParams.set('test', '1');
  closeWorker();
  appNavigationController.reload(url);
}

async function workerUserMatches(
  accountNumber: ActiveAccountNumber,
  userId: PeerId,
  readWorkerUserId: () => Promise<PeerId | undefined>
) {
  const workerUserId = await readWorkerUserId();
  if(!(await AccountController.holds(accountNumber, userId))) {
    throw Object.assign(new Error('Account slot changed before switching'), {type: 'ACCOUNT_SLOT_CHANGED'});
  }
  return String(workerUserId) === String(userId);
}

export async function switchAccount(proxy: AccountSwitchHost, accountNumber: ActiveAccountNumber): Promise<AccountSwitchResult> {
  const accountData = await AccountController.get(accountNumber, true);
  // * the menu may be stale: a slot Web A took, or one signed out, since it was opened is not this tab's to switch to
  if(!AccountController.isSignedIn(accountData)) {
    throw Object.assign(new Error('Account is not signed in'), {type: 'ACCOUNT_NOT_SIGNED_IN'});
  }

  // * Web A can replace a production slot while its worker still holds the previous user's managers and mirrors.
  if(!(await workerUserMatches(accountNumber, accountData.userId, () => proxy.invoke('getAccountUserId', {accountNumber}) as Promise<PeerId | undefined>))) {
    proxy.invokeVoid('terminate', undefined);
    proxy.closeMTProtoWorker();
    appNavigationController.reload(createAppURLForAccount(accountNumber));
    return 'reload';
  }

  setCurrentAccount(accountNumber);
  void proxy.dispatchUserAuth(true, accountData);
  // * the session of the account switched to, which begins here
  // oxlint-disable-next-line tweb/managers-before-await -- the new account's session, begun just above
  const managers = bindManagersToSession(rootScope.managers);
  proxy.updateTabState('accountNumber', accountNumber);
  // * the service worker streams media for the account of the tab, and the tab's url would not tell it
  proxy.serviceMessagePort?.invokeVoid('tabAccount', accountNumber);
  proxy.resetAccountMirrors();

  const [state] = await Promise.all([
    managers.appStateManager.getState(),
    proxy.invoke('mirrorAll', {accountNumber})
  ]);

  proxy.mirrors.state = state;
  replaceAppStateSilent(state);

  // * an account this tab has not shown yet can lack even itself, and the screens read it at once
  if(!proxy.mirrors.peers[rootScope.myId]) {
    await managers.appUsersManager.getApiUsers([{_: 'inputUserSelf'}]).catch(noop);
  }

  rootScope.premium = await managers.rootScope.getPremium();
  return 'switched';
}

if(import.meta.hot) import.meta.hot.accept();
