import {afterEach, describe, expect, it, vi} from 'vitest';

import '@helpers/peerIdPolyfill';
import {ApiManager} from '@appManagers/apiManager';
import AppStateManager from '@appManagers/appStateManager';
import {AppStoragesManager} from '@appManagers/appStoragesManager';
import createManagers from '@appManagers/createManagers';
import {STATE_INIT} from '@config/state';
import {setEnvironment} from '@environment/utils';
import MTProtoMessagePort from '@lib/mainWorker/mainMessagePort';
import {RootScope} from '@lib/rootScope';

describe('manager startup account ownership', () => {
  afterEach(() => vi.restoreAllMocks());

  it('aborts startup when the restored account slot changes before its write', async() => {
    new MTProtoMessagePort<false>(false);
    setEnvironment({IS_CALL_SUPPORTED: false} as any);
    const error = Object.assign(new Error('account slot changed'), {type: 'GUEST_ACCOUNT_SLOT_CHANGED'});
    vi.spyOn(ApiManager.prototype, 'setUserAuth').mockImplementation(function(this: ApiManager, userAuth) {
      this.rootScope.dispatchEvent('user_auth', {date: 0, id: userAuth as PeerId, dcID: 2});
      return Promise.reject(error);
    });
    const dispatchEventSingle = vi.spyOn(RootScope.prototype, 'dispatchEventSingle');
    const stateManager = new AppStateManager(1);
    (stateManager as any).state = JSON.parse(JSON.stringify(STATE_INIT));
    stateManager.resetStoragesPromise.resolve({
      storages: new Map(),
      callback: async() => {}
    });
    const appStoragesManager = new AppStoragesManager(1, stateManager.resetStoragesPromise);
    await appStoragesManager.loadStorages();

    const startup = createManagers(appStoragesManager, stateManager, 1, 42 as UserId);

    const outcome = await startup.then(() => 'resolved', (startupError) => `rejected:${startupError.type}`);
    expect(outcome).toBe('rejected:GUEST_ACCOUNT_SLOT_CHANGED');
    expect((dispatchEventSingle.mock.calls as any[]).some(([event]) => event === 'managers_ready')).toBe(false);
  });

  it('aborts startup when restored account authorization fails', async() => {
    new MTProtoMessagePort<false>(false);
    setEnvironment({IS_CALL_SUPPORTED: false} as any);
    const error = new Error('authorization failed');
    vi.spyOn(ApiManager.prototype, 'setUserAuth').mockImplementation(function(this: ApiManager, userAuth) {
      this.rootScope.dispatchEvent('user_auth', {date: 0, id: userAuth as PeerId, dcID: 2});
      return Promise.reject(error);
    });
    const dispatchEventSingle = vi.spyOn(RootScope.prototype, 'dispatchEventSingle');
    const stateManager = new AppStateManager(1);
    (stateManager as any).state = JSON.parse(JSON.stringify(STATE_INIT));
    stateManager.resetStoragesPromise.resolve({
      storages: new Map(),
      callback: async() => {}
    });
    const appStoragesManager = new AppStoragesManager(1, stateManager.resetStoragesPromise);
    await appStoragesManager.loadStorages();

    const startup = createManagers(appStoragesManager, stateManager, 1, 42 as UserId);

    expect(await startup.then(() => false, (startupError) => startupError === error)).toBe(true);
    expect((dispatchEventSingle.mock.calls as any[]).some(([event]) => event === 'managers_ready')).toBe(false);
  });
});
