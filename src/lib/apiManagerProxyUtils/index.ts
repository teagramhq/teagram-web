import type {ActiveAccountNumber} from '@lib/accounts/types';
import type {BroadcastEvents} from '@lib/rootScope';
import {createAppURLForAccount} from '@lib/accounts/createAppURLForAccount';
import {isPrivateUsernameV1InviteFragment} from '@/pages/privateUsernameInvite';
import toggleStorages from '@helpers/toggleStorages';
import webPushApiManager from '@lib/webPushApiManager';
import pause from '@helpers/schedulers/pause';
import Modes from '@config/modes';

export {createCacheStorageThreadedControls, type CacheStorageThreadedControls} from './createCacheStorageThreadedControls';
export {default as getNewActiveChannelMirrorChatId} from './newActiveChannelMirror';
export {default as reconcilePeerMirrorBatch} from './peerMirrorBatch';
export {dispatchPeerMirrorBatchChatUpdates} from './peerMirrorBatch';
export {applyPeerMirrorBatch} from './peerMirrorBatch';
export {
  default as reconcileObjectURLMirrorValue,
  deleteObjectURLMirrorValue,
  reconcileObjectURLMirrorSnapshot
} from './reconcileObjectURLMirrorValue';

type LoggingOutPayload = BroadcastEvents['logging_out'];

type LoggingOutCleanupActions = {
  log: {error: (message: string, error: unknown) => void},
  setAuthorized: () => Promise<unknown> | void,
  terminate: () => unknown,
  unregister: () => Promise<unknown> | undefined
};

export function getLoggingOutEventKey(payload: LoggingOutPayload) {
  return payload.eventId ? `event:${payload.eventId}` : `payload:${JSON.stringify([
    payload.accountNumber ?? null,
    payload.migrateTo ?? null,
    Object.entries(payload.moves ?? {}).sort(([a], [b]) => Number(a) - Number(b))
  ])}`;
}

export function runLoggingOutCleanup(actions: LoggingOutCleanupActions) {
  const runCleanup = (action: () => unknown) => Promise.resolve().then(action).catch((error) => {
    actions.log.error('sign-out cleanup failed', error);
  });
  return Promise.all([
    runCleanup(() => toggleStorages(false, true)),
    Promise.race([runCleanup(() => actions.setAuthorized()), pause(3000)]),
    runCleanup(() => webPushApiManager.unsubscribe()),
    runCleanup(() => actions.terminate()),
    runCleanup(() => actions.unregister())
  ]);
}

export function createLoggedOutURL(
  currentAccount: ActiveAccountNumber,
  destination: ActiveAccountNumber | undefined,
  shouldClear: boolean,
  keepHash: boolean,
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
  return url;
}
