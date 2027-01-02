import {describe, expect, it, vi} from 'vitest';
import '@helpers/peerIdPolyfill';
import '@lib/crypto/crypto.worker';
import {ApiManager} from '@appManagers/apiManager';
import {AppMessagesManager} from '@appManagers/appMessagesManager';
import AccountController from '@lib/accounts/accountController';
import {Authorizer} from '@lib/mtproto/authorizer';
import {isPrivateUsernameRateLimitError} from '@/pages/privateUsernameAuth';
import sessionStorage from '@lib/sessionStorage';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';

vi.mock('@config/mtprotoTarget', async(importOriginal) => ({
  ...await importOriginal<typeof import('@config/mtprotoTarget')>(),
  isPrivateMtprotoTarget: () => true
}));

// Every manager method answers with nothing, so `after()` can run without the worker.
function anything(overrides: Record<string, unknown> = {}): any {
  return new Proxy(function() {} as any, {
    get: (_target, key) => key in overrides ? overrides[key as string] : key === 'then' ? undefined : anything(),
    apply: () => anything()
  });
}

describe('an account slot that holds no account', () => {
  it('asks the server for nothing until a user signs in to it', async() => {
    const listeners: Record<string, Array<() => void>> = {};
    const getAppConfig = vi.fn(() => Promise.resolve({}));
    const manager = new AppMessagesManager();
    manager.setManagersAndAccountNumber({
      apiManager: anything({getAppConfig}),
      rootScope: anything({
        addEventListener: (name: string, listener: () => void) => (listeners[name] ||= []).push(listener)
      }),
      appStateManager: anything({getState: () => new Promise(() => {})}),
      apiUpdatesManager: anything(),
      appChatsManager: anything(),
      appPeersManager: anything(),
      appPollsManager: anything(),
      appWebPagesManager: anything(),
      dialogsStorage: anything(),
      monoforumDialogsStorage: anything(),
      threadsStorage: anything()
    } as any, 2);

    (manager as any).after();
    expect(getAppConfig).not.toHaveBeenCalled();

    listeners.user_auth?.forEach((listener) => listener());
    expect(getAppConfig).toHaveBeenCalledOnce();
  });
});

describe('a key exchange the server refuses at its limit', () => {
  it('is tried three times and reported as the rate limit', async() => {
    const authorizer = new (Authorizer as any)() as Authorizer;
    // how the plain request reports the server's `-429` transport error
    const sendReqPQ = vi.fn(() => Promise.reject({code: 406, type: 'NETWORK_BAD_RESPONSE', originalError: -429}));
    Object.assign(authorizer as any, {
      sendReqPQ,
      dcConfigurator: {chooseServer: () => ({})},
      getTransportType: () => {}
    });

    const error = await authorizer.auth(2).then(() => undefined as {type?: string}, (reason: {type?: string}) => reason);
    expect(sendReqPQ).toHaveBeenCalledTimes(3);
    expect(isPrivateUsernameRateLimitError(error?.type)).toBe(true);
  });

  it('is reported as the rate limit when a later try only finds the connection closing', async() => {
    const authorizer = new (Authorizer as any)() as Authorizer;
    const sendReqPQ = vi.fn()
    .mockRejectedValueOnce({code: 406, type: 'NETWORK_BAD_RESPONSE', originalError: -429})
    .mockRejectedValue(new Error('[MT] connection closed'));
    Object.assign(authorizer as any, {
      sendReqPQ,
      dcConfigurator: {chooseServer: () => ({})},
      getTransportType: () => {}
    });
    const logged = vi.spyOn((authorizer as any).log, 'error').mockImplementation(() => {});

    const error = await authorizer.auth(2).then(() => undefined as {type?: string}, (reason: {type?: string}) => reason);
    expect(sendReqPQ).toHaveBeenCalledTimes(3);
    expect(isPrivateUsernameRateLimitError(error?.type)).toBe(true);
    // what each try failed with stays readable
    const causes = logged.mock.calls.map((args) => args[args.length - 1]);
    expect(causes).toEqual([
      expect.objectContaining({originalError: -429}),
      new Error('[MT] connection closed'),
      new Error('[MT] connection closed')
    ]);
    // and the refusal is what the limit is reported with
    expect(error).toMatchObject({originalError: {originalError: -429}});
  });
});

describe('a key exchange that failed', () => {
  async function failing(myId: number) {
    const authorizer = new (Authorizer as any)() as Authorizer;
    const sendReqPQ = vi.fn(() => Promise.reject({code: 406, type: 'NETWORK_BAD_RESPONSE', originalError: -429}));
    Object.assign(authorizer as any, {
      sendReqPQ,
      dcConfigurator: {chooseServer: () => ({})},
      getTransportType: () => {}
    });
    const log = Object.assign(vi.fn(), {error: vi.fn()});
    const manager = Object.create(ApiManager.prototype) as ApiManager;
    Object.assign(manager, {
      accountNumber: 1,
      baseDcId: 2,
      authorizer,
      cachedNetworkers: {},
      gettingNetworkers: {},
      timeManager: {},
      rootScope: {myId},
      log
    });
    vi.spyOn(manager as any, 'getTransportType').mockReturnValue('websocket');
    vi.spyOn(manager as any, 'chooseServer').mockReturnValue({});
    vi.spyOn(manager as any, 'readAccountData').mockResolvedValue({});
    vi.spyOn(AccountController, 'get').mockResolvedValue({} as any);
    vi.spyOn(sessionStorage, 'get').mockResolvedValue(0 as any);
    // an account write would otherwise open the database, which logs once this file is done
    vi.spyOn(DeferredIsUsingPasscode, 'isUsingPasscode').mockResolvedValue(false);
    const ask = (method: string) => (manager.invokeApi as any)(method, {}, {ignoreErrors: true}).catch(() => {});
    return {manager, sendReqPQ, ask, log};
  }

  it('is started again by a press only while signed out, whatever else is asked of the server', async() => {
    const {manager, sendReqPQ, ask} = await failing(0);

    await ask('help.getConfig');
    expect(sendReqPQ).toHaveBeenCalledTimes(3);

    await ask('help.getConfig');
    // sent by the page itself, to restore a returning guest
    await ask('auth.checkPassword');
    expect(sendReqPQ).toHaveBeenCalledTimes(3);

    manager.allowKeyExchange();
    await ask('auth.sendCode');
    expect(sendReqPQ).toHaveBeenCalledTimes(6);
  });

  it('says why nothing is asked again', async() => {
    const {ask, log} = await failing(0);

    await ask('help.getConfig');

    expect(log.error).toHaveBeenCalledWith('key exchange failed, only a press starts another', 2,
      expect.objectContaining({type: 'AUTH_KEY_RATE_LIMIT'}));
  });

  it('is not what a failure before the exchange is remembered as', async() => {
    const {manager, sendReqPQ, ask} = await failing(0);
    vi.mocked((manager as any).readAccountData).mockRejectedValueOnce(new Error('storage is busy'));

    await ask('help.getConfig');
    expect(sendReqPQ).not.toHaveBeenCalled();
    await ask('help.getConfig');

    expect(sendReqPQ).toHaveBeenCalledTimes(3);
  });

  it('is not remembered for a signed-in account', async() => {
    const {sendReqPQ, ask} = await failing(1);

    await ask('help.getConfig');
    await ask('help.getConfig');

    expect(sendReqPQ).toHaveBeenCalledTimes(6);
  });
});
