import {describe, expect, it, vi} from 'vitest';
import {AppMessagesManager} from '@appManagers/appMessagesManager';
import {Authorizer} from '@lib/mtproto/authorizer';
import {isPrivateUsernameRateLimitError} from '@/pages/privateUsernameAuth';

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

    const error = await authorizer.auth(2).then(() => undefined as {type?: string}, (reason: {type?: string}) => reason);
    expect(sendReqPQ).toHaveBeenCalledTimes(3);
    expect(isPrivateUsernameRateLimitError(error?.type)).toBe(true);
  });
});
