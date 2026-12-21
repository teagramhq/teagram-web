import type {ActiveAccountNumber} from '@lib/accounts/types';
import AccountController from '@lib/accounts/accountController';
import {logger} from '@lib/logger';
import type {BroadcastEvents} from '@lib/rootScope';
import rootScope from '@lib/rootScope';
import {_resetHistoryStorages} from '@stores/historyStorages';
import {resetPeers} from '@stores/peers';
import {resetLoadedURLCache} from '@helpers/dom/loadedUrlCache';
import type {Mirrors} from './apiManagerProxy';
import {createAppURLForAccount} from '@lib/accounts/createAppURLForAccount';
import appNavigationController from '@components/appNavigationController';
import {setCurrentAccount} from '@lib/accounts/getCurrentAccount';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {replaceAppStateSilent} from '@stores/appState';
import {createLoggedOutURL, getLoggingOutEventKey, runLoggingOutCleanup} from './apiManagerProxyUtils';

type LoggingOutPayload = BroadcastEvents['logging_out'];
type LoggingOutFold = {
  destination: ActiveAccountNumber | undefined,
  shouldClear: boolean,
  keepHash: boolean,
  clearSameSlotHash: boolean
};

type LoggingOutState = {
  handled: Set<string>,
  pending: LoggingOutPayload[],
  promise?: Promise<void>
};

const loggingOutStates = new WeakMap<object, LoggingOutState>();
const log = logger('AccountEvents');

type AccountData = Awaited<ReturnType<typeof AccountController.get>>;
export type AccountSwitchResult = 'switched' | 'reload' | 'stale';

export type AccountSwitchHost = {
  invoke: (method: string, params?: unknown) => Promise<unknown>,
  invokeVoid: (method: string, params?: unknown) => Promise<unknown>,
  closeMTProtoWorker: () => void,
  dispatchUserAuth: (single?: boolean, accountData?: AccountData) => Promise<void>,
  updateTabState: (key: 'accountNumber', value: ActiveAccountNumber) => void,
  serviceMessagePort?: {invokeVoid: (method: string, ...args: unknown[]) => unknown},
  appConfig: unknown,
  mirrors: Mirrors
};

export function resetAccountMirrors(proxy: AccountSwitchHost) {
  // * thumbs and stickerThumbs are left to the snapshot: it reconciles them in full
  resetLoadedURLCache();
  proxy.mirrors.avatars = {};
  proxy.mirrors.messages = {};
  proxy.mirrors.groupedMessages = {};
  proxy.mirrors.peers = {};
  proxy.mirrors.availableReactions = undefined;
  proxy.appConfig = undefined;
  resetPeers();
  _resetHistoryStorages();
}

export function handleLoggingOut(
  stateKey: object,
  payload: LoggingOutPayload,
  initialAccount: ActiveAccountNumber,
  actions: {
    log: {error: (message: string, error: unknown) => void},
    setAuthorized: () => Promise<unknown> | void,
    terminate: () => unknown,
    unregister: () => Promise<unknown> | undefined,
    closeWorker: () => void,
    foldLoggingOutEvents: (initialAccount: ActiveAccountNumber, events: LoggingOutPayload[]) => LoggingOutFold
  }
) {
  let state = loggingOutStates.get(stateKey);
  if(!state) {
    state = {handled: new Set(), pending: []};
    loggingOutStates.set(stateKey, state);
  }

  const eventKey = getLoggingOutEventKey(payload);
  if(state.handled.has(eventKey)) return;
  state.handled.add(eventKey);
  state.pending.push(payload);
  if(state.promise) return;

  state.promise = runLoggingOutCleanup(actions).then(() => {
    const {destination, shouldClear, keepHash, clearSameSlotHash} = actions.foldLoggingOutEvents(
      initialAccount,
      state!.pending.splice(0)
    );
    actions.closeWorker();
    appNavigationController.reload(createLoggedOutURL(
      initialAccount,
      destination,
      shouldClear,
      keepHash,
      clearSameSlotHash
    ));
  }).catch((error) => {
    actions.log.error('sign-out reload failed', error);
    try {
      appNavigationController.reload(new URL('/', location.href));
    } catch(reloadError) {
      actions.log.error('sign-out fallback reload failed', reloadError);
    }
  }).finally(() => {
    state!.promise = undefined;
  });
}

export async function switchAccount(
  proxy: AccountSwitchHost,
  accountNumber: ActiveAccountNumber,
  expectedUserId?: number,
  beforeSwitch?: () => void,
  verifyKey?: () => Promise<boolean>
): Promise<AccountSwitchResult> {
  const accountData = await AccountController.get(accountNumber, true);
  const warnMismatch = (actual?: PeerId) => log.warn('notification recipient mismatch', accountNumber, expectedUserId, actual);
  // * the menu may be stale: a slot Web A took, or one signed out, since it was opened is not this tab's to switch to
  if(!AccountController.isSignedIn(accountData) || (expectedUserId && accountData.userId !== expectedUserId)) {
    if(expectedUserId) {
      warnMismatch(accountData.userId);
      return 'stale';
    }
    throw Object.assign(new Error('Account is not signed in'), {type: 'ACCOUNT_NOT_SIGNED_IN'});
  }

  // * Web A can replace a production slot while its worker still holds the previous user's managers and mirrors.
  const workerUserId = await proxy.invoke('getAccountUserId', {accountNumber});
  if(verifyKey && !await verifyKey()) {
    log.warn('notification key no longer belongs to account', accountNumber);
    return 'stale';
  }
  if(!await AccountController.holds(accountNumber, expectedUserId ?? accountData.userId, expectedUserId ? warnMismatch : undefined)) {
    if(expectedUserId) return 'stale';
    throw Object.assign(new Error('Account slot changed before switching'), {type: 'ACCOUNT_SLOT_CHANGED'});
  }
  if(String(workerUserId) !== String(accountData.userId)) {
    proxy.invokeVoid('terminate', undefined);
    proxy.closeMTProtoWorker();
    appNavigationController.reload(createAppURLForAccount(accountNumber));
    return 'reload';
  }

  beforeSwitch?.();
  setCurrentAccount(accountNumber);
  void proxy.dispatchUserAuth(true, accountData);
  // * the session of the account switched to, which begins here
  // oxlint-disable-next-line tweb/managers-before-await -- the new account's session, begun just above
  const managers = bindManagersToSession(rootScope.managers);
  proxy.updateTabState('accountNumber', accountNumber);
  // * the service worker streams media for the account of the tab, and the tab's url would not tell it
  proxy.serviceMessagePort?.invokeVoid('tabAccount', {accountNumber, userId: accountData.userId});
  resetAccountMirrors(proxy);

  const [state] = await Promise.all([
    managers.appStateManager.getState(),
    proxy.invoke('mirrorAll', {accountNumber})
  ]);

  proxy.mirrors.state = state;
  replaceAppStateSilent(state);

  // * an account this tab has not shown yet can lack even itself, and the screens read it at once
  if(!proxy.mirrors.peers[rootScope.myId]) {
    await managers.appUsersManager.getApiUsers([{_: 'inputUserSelf'}]);
  }

  rootScope.premium = await managers.rootScope.getPremium();
  return 'switched';
}

if(import.meta.hot) import.meta.hot.accept();
