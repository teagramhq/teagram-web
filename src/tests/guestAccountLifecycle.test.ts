import {afterEach, describe, expect, it, vi} from 'vitest';
import {createGuestAccountLifecycle, generateGuestCredentials} from '@lib/guestAccountLifecycle';
import type {GuestAccountLifecycleDependencies, GuestCredentialPair, GuestServerIdentity} from '@lib/guestAccountLifecycle';
import type {GuestCredentialRecords} from '@lib/guestAccountTypes';

const USER = {_: 'user', id: 42} as any;
const SENT_CODE = {_: 'auth.sentCode', phone_code_hash: 'code-hash'};
const SIGN_UP_REQUIRED = {_: 'auth.authorizationSignUpRequired'};
const IDENTITY: GuestServerIdentity = {serverId: `custom-${'a'.repeat(64)}`, keyFingerprint: 'b'.repeat(64)};

function makeDependencies(overrides: Partial<GuestAccountLifecycleDependencies> = {}) {
  let records: GuestCredentialRecords = [];
  let accountUserId: number | undefined;
  let currentIdentity = IDENTITY;
  let currentAccountNumber: 1 | 2 | 3 | 4 = 1;
  let generated = 0;
  const invokeApi = vi.fn(async(method: string, _params?: any) => {
    if(method === 'auth.sendCode') return SENT_CODE;
    if(method === 'auth.signIn') return SIGN_UP_REQUIRED;
    if(method === 'auth.signUp') return {_: 'auth.authorization', user: USER};
    throw new Error(`Unexpected API method ${method}`);
  });
  const generateCredentials = vi.fn((): GuestCredentialPair => {
    const suffix = String.fromCharCode(97 + generated++ % 26);
    return {username: `guest_${'a'.repeat(15)}${suffix}`, password: 'P'.repeat(43)};
  });
  const setUser = vi.fn(async(user: any) => { accountUserId = Number(user.id); });
  const signInWithPassword = vi.fn(async() => USER);
  const clearInvalidatedAccount = vi.fn(async(accountNumber: number, userId?: number) => {
    records = records.filter((record) => !(record.accountNumber === accountNumber &&
      (userId === undefined || record.accountUserId === userId)));
  });
  const dependencies: GuestAccountLifecycleDependencies = {
    getServerIdentity: () => currentIdentity,
    isServerIdentityCurrent: (identity) => identity.serverId === currentIdentity.serverId &&
      identity.keyFingerprint === currentIdentity.keyFingerprint,
    getCurrentAccountNumber: () => currentAccountNumber,
    getAccountUserId: async() => accountUserId,
    readCredentials: async() => records,
    writeCredentials: async(value) => { records = value.map((record) => ({...record})); },
    withServerLock: async(_name, callback) => callback(),
    generateCredentials,
    invokeApi,
    setUser,
    clearInvalidatedAccount,
    updatePasswordSettings: async() => true,
    verifyPassword: async() => true,
    signInWithPassword,
    subscribeInvalidation: () => () => {},
    ...overrides
  };

  return {
    dependencies,
    invokeApi,
    generateCredentials,
    clearInvalidatedAccount,
    get records() { return records; },
    set records(value: GuestCredentialRecords) { records = value; },
    get accountUserId() { return accountUserId; },
    set accountUserId(value: number | undefined) { accountUserId = value; },
    get currentIdentity() { return currentIdentity; },
    set currentIdentity(value: GuestServerIdentity) { currentIdentity = value; },
    get currentAccountNumber() { return currentAccountNumber; },
    set currentAccountNumber(value: 1 | 2 | 3 | 4) { currentAccountNumber = value; }
  };
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return {promise, resolve};
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('guest account lifecycle', () => {
  it('generates a lowercase username with 80 random bits and a 32-byte password', () => {
    const getRandomValues = vi.fn((bytes: Uint8Array) => {
      bytes.fill(0xff);
      return bytes;
    });
    vi.stubGlobal('crypto', {getRandomValues});

    const credentials = generateGuestCredentials();

    expect(credentials.username).toMatch(/^guest_[a-z2-7]{16}$/);
    expect(credentials.username.toLowerCase()).toBe(credentials.username);
    expect(credentials.password).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(getRandomValues.mock.calls.map(([bytes]) => bytes.length)).toEqual([10, 32]);
  });

  it('persists the provisional secret before sign-up and commits only after password setup', async() => {
    const state = makeDependencies();
    const events: string[] = [];
    const write = state.dependencies.writeCredentials;
    const writeSpy = vi.fn(write);
    state.dependencies.writeCredentials = writeSpy;
    state.invokeApi.mockImplementation(async(method) => {
      if(method === 'auth.sendCode') return SENT_CODE;
      if(method === 'auth.signIn') return SIGN_UP_REQUIRED;
      if(method === 'auth.signUp') {
        events.push('sign-up');
        expect(state.records[0]?.status).toBe('provisional');
        return {_: 'auth.authorization', user: USER};
      }
      throw new Error(`Unexpected API method ${method}`);
    });
    state.dependencies.updatePasswordSettings = async() => {
      events.push('password');
      expect(state.records[0]?.status).toBe('provisional');
      expect(state.records[0]?.accountUserId).toBe(42);
      return true;
    };
    state.dependencies.setUser = vi.fn(async(user: any) => {
      events.push('set-user');
      state.accountUserId = Number(user.id);
    });

    const lifecycle = createGuestAccountLifecycle(state.dependencies);
    const result = await lifecycle.create();
    expect(result).toMatchObject({kind: 'authorized', username: state.records[0].username});

    expect(writeSpy).toHaveBeenCalledTimes(3);
    expect(state.dependencies.setUser).toHaveBeenCalledWith(USER, true);
    expect(events).toEqual(['sign-up', 'password', 'set-user']);
    expect(state.records).toHaveLength(1);
    expect(state.records[0]).toMatchObject({status: 'committed', accountUserId: 42, serverId: IDENTITY.serverId, keyFingerprint: IDENTITY.keyFingerprint});
  });

  it('removes provisional credentials when terms are declined', async() => {
    const state = makeDependencies({requestTermsAcceptance: async() => false});
    state.invokeApi.mockImplementation(async(method) => {
      if(method === 'auth.sendCode') return SENT_CODE;
      if(method === 'auth.signIn') return {
        _: 'auth.authorizationSignUpRequired',
        terms_of_service: {_: 'help.termsOfService', text: 'Terms for this server.'}
      };
      throw new Error(`Unexpected API method ${method}`);
    });

    await expect(createGuestAccountLifecycle(state.dependencies).create()).resolves.toEqual({kind: 'termsDeclined'});

    expect(state.records).toHaveLength(0);
    expect(state.invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode', 'auth.signIn']);
  });

  it('removes provisional credentials when the terms dialog fails', async() => {
    const state = makeDependencies({requestTermsAcceptance: async() => { throw new Error('Terms dialog failed to load'); }});
    state.invokeApi.mockImplementation(async(method) => {
      if(method === 'auth.sendCode') return SENT_CODE;
      if(method === 'auth.signIn') return {
        _: 'auth.authorizationSignUpRequired',
        terms_of_service: {_: 'help.termsOfService', text: 'Terms for this server.'}
      };
      throw new Error(`Unexpected API method ${method}`);
    });

    await expect(createGuestAccountLifecycle(state.dependencies).create()).resolves.toEqual({kind: 'error'});

    expect(state.records).toHaveLength(0);
    expect(state.invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode', 'auth.signIn']);
  });

  it('stores the current demo wipe generation with a new guest credential', async() => {
    const state = makeDependencies();
    state.currentIdentity = {...IDENTITY, wipeGeneration: 'week-42'} as GuestServerIdentity;

    await expect(createGuestAccountLifecycle(state.dependencies).create()).resolves.toMatchObject({kind: 'authorized'});

    expect(state.records).toHaveLength(1);
    expect(state.records[0].wipeGeneration).toBe('week-42');
  });

  it('resumes a timed out password setup with the same secret and reconciles PASSWORD_HASH_INVALID by SRP', async() => {
    const state = makeDependencies();
    state.dependencies.updatePasswordSettings = vi.fn()
    .mockRejectedValueOnce({type: 'NETWORK_ERROR'})
    .mockRejectedValueOnce({type: 'PASSWORD_HASH_INVALID'});
    state.dependencies.verifyPassword = vi.fn().mockResolvedValue(true);
    const lifecycle = createGuestAccountLifecycle(state.dependencies);

    await expect(lifecycle.create()).resolves.toMatchObject({kind: 'setupPending'});
    const saved = {...state.records[0]};
    await expect(lifecycle.create()).resolves.toEqual({kind: 'resumed', username: saved.username, userId: 42});

    expect(state.invokeApi.mock.calls.filter(([method]) => method === 'auth.signUp')).toHaveLength(1);
    expect(state.dependencies.updatePasswordSettings).toHaveBeenNthCalledWith(1, saved.password);
    expect(state.dependencies.updatePasswordSettings).toHaveBeenNthCalledWith(2, saved.password);
    expect(state.dependencies.verifyPassword).toHaveBeenCalledWith(saved.password);
    expect(state.records[0]).toMatchObject({username: saved.username, password: saved.password, status: 'committed'});
  });

  it('reports a lost creating key as unrecoverable without starting a replacement guest', async() => {
    const state = makeDependencies();
    state.dependencies.updatePasswordSettings = async() => { throw {type: 'NETWORK_ERROR'}; };
    const lifecycle = createGuestAccountLifecycle(state.dependencies);
    await lifecycle.create();
    state.accountUserId = undefined;
    state.invokeApi.mockImplementation(async(method) => {
      if(method === 'auth.sendCode') return SENT_CODE;
      if(method === 'auth.signIn') throw {type: 'INTERNAL'};
      if(method === 'auth.signUp') throw new Error('must not create a replacement');
      throw new Error(`Unexpected API method ${method}`);
    });

    await expect(lifecycle.create()).resolves.toEqual({kind: 'unrecoverable', username: state.records[0].username});
    expect(state.records).toHaveLength(1);
    expect(state.invokeApi.mock.calls.filter(([method]) => method === 'auth.signUp')).toHaveLength(1);
  });

  it('does not return a committed guest when the active account slot belongs to another user', async() => {
    const state = makeDependencies();
    state.accountUserId = 99;
    state.records = [{
      version: 1,
      serverId: IDENTITY.serverId,
      keyFingerprint: IDENTITY.keyFingerprint,
      username: `guest_${'a'.repeat(16)}`,
      password: 'P'.repeat(43),
      status: 'committed',
      accountUserId: 42,
      accountNumber: 1
    }];

    await expect(createGuestAccountLifecycle(state.dependencies).create()).resolves.toEqual({kind: 'accountInUse'});

    expect(state.invokeApi).not.toHaveBeenCalled();
    expect(state.generateCredentials).not.toHaveBeenCalled();
  });

  it('keeps the same provisional username when the sign-up response itself times out', async() => {
    const state = makeDependencies();
    state.invokeApi.mockImplementationOnce(async(method) => {
      if(method === 'auth.sendCode') return SENT_CODE;
      throw new Error(`Unexpected API method ${method}`);
    });
    state.invokeApi.mockImplementationOnce(async(method) => {
      if(method === 'auth.signIn') return SIGN_UP_REQUIRED;
      throw new Error(`Unexpected API method ${method}`);
    });
    state.invokeApi.mockImplementationOnce(async() => { throw {type: 'NETWORK_ERROR'}; });
    const lifecycle = createGuestAccountLifecycle(state.dependencies);

    await expect(lifecycle.create()).resolves.toMatchObject({kind: 'error', errorType: 'NETWORK_ERROR'});
    const saved = {...state.records[0]};
    state.invokeApi.mockImplementation(async(method) => {
      if(method === 'auth.sendCode') return SENT_CODE;
      if(method === 'auth.signIn') throw {type: 'INTERNAL'};
      throw new Error('must not create a second account');
    });

    await expect(lifecycle.create()).resolves.toEqual({kind: 'unrecoverable', username: saved.username});
    expect(state.records[0]).toMatchObject({username: saved.username, password: saved.password, status: 'provisional'});
    expect(state.generateCredentials).toHaveBeenCalledOnce();
  });

  it('retries only username collisions up to three times with a fresh Turnstile token per sign-up', async() => {
    const state = makeDependencies();
    const challengeTokens: string[] = [];
    const requestTurnstile = vi.fn(async(_siteKey: string, _action: string, submit: (token: string) => Promise<unknown>) => {
      const token = `token-${challengeTokens.length + 1}`;
      challengeTokens.push(token);
      return submit(token);
    });
    state.dependencies.requestTurnstile = requestTurnstile as any;
    state.dependencies.turnstileSiteKey = 'demo-site-key';
    state.invokeApi.mockImplementation(async(method, params) => {
      if(method === 'auth.sendCode') return SENT_CODE;
      if(method === 'auth.signIn') return SIGN_UP_REQUIRED;
      if(method === 'invokeWithReCaptcha') throw {type: 'USERNAME_OCCUPIED'};
      throw new Error(`Unexpected API method ${method}`);
    });
    const lifecycle = createGuestAccountLifecycle(state.dependencies);

    await expect(lifecycle.create()).resolves.toEqual({kind: 'collisionsExhausted'});

    const signUpCalls = state.invokeApi.mock.calls.filter(([method]) => method === 'invokeWithReCaptcha');
    expect(challengeTokens).toEqual(['token-1', 'token-2', 'token-3']);
    expect(signUpCalls.map(([, params]) => params.token)).toEqual(challengeTokens);
    expect(signUpCalls.map(([, params]) => params.query.phone_number)).toHaveLength(3);
    expect(new Set(signUpCalls.map(([, params]) => params.query.phone_number)).size).toBe(3);
    expect(state.records).toHaveLength(0);
  });

  it('treats SESSION_PASSWORD_NEEDED at sign-in as a collision and never adopts that account', async() => {
    const state = makeDependencies();
    state.invokeApi.mockImplementation(async(method) => {
      if(method === 'auth.sendCode') return SENT_CODE;
      if(method === 'auth.signIn') throw {type: 'SESSION_PASSWORD_NEEDED'};
      throw new Error('must not sign up or adopt a colliding account');
    });

    await expect(createGuestAccountLifecycle(state.dependencies).create()).resolves.toEqual({kind: 'collisionsExhausted'});
    expect(state.generateCredentials).toHaveBeenCalledTimes(3);
    expect(state.dependencies.signInWithPassword).not.toHaveBeenCalled();
    expect(state.invokeApi.mock.calls.map(([method]) => method)).toEqual([
      'auth.sendCode', 'auth.signIn',
      'auth.sendCode', 'auth.signIn',
      'auth.sendCode', 'auth.signIn'
    ]);
  });

  it.each(['INTERNAL', 'FLOOD_WAIT_60', 'NETWORK_ERROR'])('stops without retrying after %s', async(type) => {
    const state = makeDependencies();
    state.invokeApi.mockImplementation(async(method) => {
      if(method === 'auth.sendCode') return SENT_CODE;
      if(method === 'auth.signIn') throw {type};
      throw new Error('must not retry');
    });

    await expect(createGuestAccountLifecycle(state.dependencies).create()).resolves.toEqual({kind: 'error', errorType: type});
    expect(state.generateCredentials).toHaveBeenCalledTimes(1);
    expect(state.invokeApi.mock.calls.filter(([method]) => method === 'auth.signIn')).toHaveLength(1);
  });

  it('cancels when the selected server key changes during sign-up', async() => {
    const state = makeDependencies();
    state.invokeApi.mockImplementation(async(method) => {
      if(method === 'auth.sendCode') return SENT_CODE;
      if(method === 'auth.signIn') return SIGN_UP_REQUIRED;
      if(method === 'auth.signUp') {
        state.currentIdentity = {...IDENTITY, keyFingerprint: 'c'.repeat(64)};
        return {_: 'auth.authorization', user: USER};
      }
      throw new Error(`Unexpected API method ${method}`);
    });

    await expect(createGuestAccountLifecycle(state.dependencies).create()).resolves.toEqual({kind: 'cancelled'});
    expect(state.records[0]).toMatchObject({status: 'provisional'});
    expect(state.records[0].accountUserId).toBeUndefined();
  });

  it('reports a changed server after authorization instead of silently cancelling', async() => {
    const state = makeDependencies();
    const setUser = vi.fn(async(user: any) => {
      state.accountUserId = Number(user.id);
      state.currentIdentity = {...IDENTITY, keyFingerprint: 'c'.repeat(64)};
    });
    state.dependencies.setUser = setUser;

    await expect(createGuestAccountLifecycle(state.dependencies).create()).resolves.toEqual({
      kind: 'error',
      errorType: 'GUEST_CONTEXT_CHANGED'
    });
    expect(setUser).toHaveBeenCalledOnce();
  });

  it('cancels when the account slot changes while sign-up is pending', async() => {
    const state = makeDependencies();
    state.invokeApi.mockImplementation(async(method) => {
      if(method === 'auth.sendCode') return SENT_CODE;
      if(method === 'auth.signIn') return SIGN_UP_REQUIRED;
      if(method === 'auth.signUp') {
        state.currentAccountNumber = 2;
        return {_: 'auth.authorization', user: USER};
      }
      throw new Error(`Unexpected API method ${method}`);
    });

    await expect(createGuestAccountLifecycle(state.dependencies).create()).resolves.toEqual({kind: 'cancelled'});
    expect(state.records[0]).toMatchObject({status: 'provisional'});
    expect(state.records[0].accountUserId).toBeUndefined();
  });

  it('does not authorize the account slot after it changes during the authorization record write', async() => {
    const state = makeDependencies();
    const delayedWrite = createDeferred<void>();
    const writeReached = createDeferred<void>();
    const writeCredentials = state.dependencies.writeCredentials;
    let writeCount = 0;
    state.dependencies.writeCredentials = async(records) => {
      if(++writeCount === 2) {
        writeReached.resolve(undefined);
        await delayedWrite.promise;
      }
      await writeCredentials(records);
    };
    const lifecycle = createGuestAccountLifecycle(state.dependencies);
    const creating = lifecycle.create();

    await writeReached.promise;
    state.currentAccountNumber = 2;
    delayedWrite.resolve(undefined);

    await expect(creating).resolves.toEqual({kind: 'cancelled'});
    expect(state.dependencies.setUser).not.toHaveBeenCalled();
  });

  it('cancels when another tab forgets the guest while password setup is pending', async() => {
    const state = makeDependencies();
    let invalidate = () => {};
    state.dependencies.subscribeInvalidation = (_serverId, callback) => {
      invalidate = callback;
      return () => {};
    };
    state.dependencies.updatePasswordSettings = async() => {
      invalidate();
      return true;
    };

    await expect(createGuestAccountLifecycle(state.dependencies).create()).resolves.toEqual({kind: 'cancelled'});
    expect(state.records[0]).toMatchObject({status: 'provisional', accountUserId: 42});
    expect(state.records[0].status).not.toBe('committed');
  });

  it('reauthenticates a returning guest through SRP without creating or adopting another account', async() => {
    const state = makeDependencies();
    state.currentIdentity = {...IDENTITY, wipeGeneration: 'week-42'} as GuestServerIdentity;
    state.accountUserId = 42;
    state.records = [{
      version: 1,
      serverId: IDENTITY.serverId,
      keyFingerprint: IDENTITY.keyFingerprint,
      username: `guest_${'a'.repeat(16)}`,
      password: 'P'.repeat(43),
      status: 'committed',
      wipeGeneration: 'week-42',
      accountUserId: 42,
      accountNumber: 1
    }];
    state.dependencies.signInWithPassword = vi.fn().mockResolvedValue(USER);
    state.invokeApi.mockImplementation(async(method) => {
      if(method === 'auth.sendCode') return SENT_CODE;
      if(method === 'auth.signIn') throw {type: 'SESSION_PASSWORD_NEEDED'};
      throw new Error(`Unexpected API method ${method}`);
    });

    await expect(createGuestAccountLifecycle(state.dependencies).reauthenticate()).resolves.toMatchObject({kind: 'authorized', user: USER});
    expect(state.dependencies.signInWithPassword).toHaveBeenCalledWith('P'.repeat(43));
    expect(state.invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode', 'auth.signIn']);
    expect(state.records[0].status).toBe('committed');
  });

  it('does not authorize a switched account slot after reauthentication record persistence', async() => {
    const state = makeDependencies();
    state.accountUserId = 42;
    state.records = [{
      version: 1,
      serverId: IDENTITY.serverId,
      keyFingerprint: IDENTITY.keyFingerprint,
      username: `guest_${'a'.repeat(16)}`,
      password: 'P'.repeat(43),
      status: 'committed',
      accountUserId: 42,
      accountNumber: 1
    }];
    const delayedWrite = createDeferred<void>();
    const writeReached = createDeferred<void>();
    const writeCredentials = state.dependencies.writeCredentials;
    state.dependencies.writeCredentials = async(records) => {
      writeReached.resolve(undefined);
      await delayedWrite.promise;
      await writeCredentials(records);
    };
    state.dependencies.signInWithPassword = vi.fn().mockResolvedValue(USER);
    state.invokeApi.mockImplementation(async(method) => {
      if(method === 'auth.sendCode') return SENT_CODE;
      if(method === 'auth.signIn') throw {type: 'SESSION_PASSWORD_NEEDED'};
      throw new Error(`Unexpected API method ${method}`);
    });
    const reauthenticating = createGuestAccountLifecycle(state.dependencies).reauthenticate();

    await writeReached.promise;
    state.currentAccountNumber = 2;
    delayedWrite.resolve(undefined);

    await expect(reauthenticating).resolves.toEqual({kind: 'cancelled'});
    expect(state.dependencies.setUser).not.toHaveBeenCalled();
  });

  it('adds the verified wipe generation to a legacy guest credential after reauthentication', async() => {
    const state = makeDependencies();
    state.currentIdentity = {...IDENTITY, wipeGeneration: 'week-42'} as GuestServerIdentity;
    state.accountUserId = 42;
    state.records = [{
      version: 1,
      serverId: IDENTITY.serverId,
      keyFingerprint: IDENTITY.keyFingerprint,
      username: `guest_${'a'.repeat(16)}`,
      password: 'P'.repeat(43),
      status: 'committed',
      accountUserId: 42,
      accountNumber: 1
    }];
    state.dependencies.signInWithPassword = vi.fn().mockResolvedValue(USER);
    state.invokeApi.mockImplementation(async(method) => {
      if(method === 'auth.sendCode') return SENT_CODE;
      if(method === 'auth.signIn') throw {type: 'SESSION_PASSWORD_NEEDED'};
      throw new Error(`Unexpected API method ${method}`);
    });

    await expect(createGuestAccountLifecycle(state.dependencies).reauthenticate()).resolves.toMatchObject({kind: 'authorized', user: USER});

    expect(state.records[0].wipeGeneration).toBe('week-42');
  });

  it('discards a saved guest before authentication when the server wipe generation changed', async() => {
    const state = makeDependencies();
    state.currentIdentity = {...IDENTITY, wipeGeneration: 'week-43'} as GuestServerIdentity;
    state.accountUserId = 42;
    state.records = [{
      version: 1,
      serverId: IDENTITY.serverId,
      keyFingerprint: IDENTITY.keyFingerprint,
      username: `guest_${'a'.repeat(16)}`,
      password: 'P'.repeat(43),
      status: 'committed',
      wipeGeneration: 'week-42',
      accountUserId: 42,
      accountNumber: 1
    }];

    await expect(createGuestAccountLifecycle(state.dependencies).reauthenticate()).resolves.toEqual({kind: 'wiped'});

    expect(state.invokeApi).not.toHaveBeenCalled();
    expect(state.records).toHaveLength(0);
    expect(state.clearInvalidatedAccount).toHaveBeenCalledWith(1, 42, 42);
  });

  it.each([
    ['current generation absent', undefined, 'week-42'],
    ['stored generation absent', 'week-42', undefined]
  ])('does not discard credentials when the %s', async(_case, currentGeneration, storedGeneration) => {
    const state = makeDependencies();
    state.currentIdentity = {...IDENTITY, wipeGeneration: currentGeneration} as GuestServerIdentity;
    state.records = [{
      version: 1,
      serverId: IDENTITY.serverId,
      keyFingerprint: IDENTITY.keyFingerprint,
      username: `guest_${'a'.repeat(16)}`,
      password: 'P'.repeat(43),
      status: 'committed',
      ...(storedGeneration ? {wipeGeneration: storedGeneration} : {}),
      accountNumber: 1
    }];
    state.invokeApi.mockRejectedValueOnce({type: 'NETWORK_ERROR'});

    await expect(createGuestAccountLifecycle(state.dependencies).reauthenticate()).resolves.toEqual({kind: 'error', errorType: 'NETWORK_ERROR'});

    expect(state.records).toHaveLength(1);
    expect(state.clearInvalidatedAccount).not.toHaveBeenCalled();
  });

  it('does not treat a missing username after a wipe as permission to attach or replace its cache', async() => {
    const state = makeDependencies();
    state.records = [{
      version: 1,
      serverId: IDENTITY.serverId,
      keyFingerprint: IDENTITY.keyFingerprint,
      username: `guest_${'a'.repeat(16)}`,
      password: 'P'.repeat(43),
      status: 'committed',
      accountUserId: 42,
      accountNumber: 1
    }];
    state.invokeApi.mockImplementation(async(method) => {
      if(method === 'auth.sendCode') return SENT_CODE;
      if(method === 'auth.signIn') return SIGN_UP_REQUIRED;
      throw new Error('must not create an account');
    });

    const invalidatedRecord = state.records[0];
    await expect(createGuestAccountLifecycle(state.dependencies).reauthenticate()).resolves.toEqual({kind: 'unrecoverable', username: invalidatedRecord.username});
    expect(state.records).toHaveLength(0);
    expect(invalidatedRecord.password).toBe('');
    expect(state.clearInvalidatedAccount).toHaveBeenCalledWith(1, 42, undefined);
    expect(state.dependencies.setUser).not.toHaveBeenCalled();
    expect(state.invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode', 'auth.signIn']);
  });

  it('does not attach a saved guest record to a different user after username reuse', async() => {
    const state = makeDependencies();
    state.records = [{
      version: 1,
      serverId: IDENTITY.serverId,
      keyFingerprint: IDENTITY.keyFingerprint,
      username: `guest_${'a'.repeat(16)}`,
      password: 'P'.repeat(43),
      status: 'committed',
      accountUserId: 42,
      accountNumber: 1
    }];
    state.dependencies.signInWithPassword = vi.fn().mockResolvedValue({...USER, id: 99});
    state.invokeApi.mockImplementation(async(method) => {
      if(method === 'auth.sendCode') return SENT_CODE;
      if(method === 'auth.signIn') throw {type: 'SESSION_PASSWORD_NEEDED'};
      throw new Error(`Unexpected API method ${method}`);
    });

    const invalidatedRecord = state.records[0];
    await expect(createGuestAccountLifecycle(state.dependencies).reauthenticate()).resolves.toEqual({
      kind: 'unrecoverable',
      username: invalidatedRecord.username
    });
    expect(state.dependencies.setUser).not.toHaveBeenCalled();
    expect(state.records).toHaveLength(0);
    expect(invalidatedRecord.password).toBe('');
    expect(state.clearInvalidatedAccount).toHaveBeenCalledWith(1, 42, undefined);
  });

  it('clears credentials after SRP confirms the saved password is invalid', async() => {
    const state = makeDependencies();
    state.records = [{
      version: 1,
      serverId: IDENTITY.serverId,
      keyFingerprint: IDENTITY.keyFingerprint,
      username: `guest_${'a'.repeat(16)}`,
      password: 'P'.repeat(43),
      status: 'committed',
      accountUserId: 42,
      accountNumber: 1
    }];
    state.invokeApi.mockImplementation(async(method) => {
      if(method === 'auth.sendCode') return SENT_CODE;
      if(method === 'auth.signIn') throw {type: 'SESSION_PASSWORD_NEEDED'};
      throw new Error(`Unexpected API method ${method}`);
    });
    state.dependencies.signInWithPassword = vi.fn(async() => { throw {type: 'PASSWORD_HASH_INVALID'}; });
    const invalidatedRecord = state.records[0];

    await expect(createGuestAccountLifecycle(state.dependencies).reauthenticate()).resolves.toEqual({
      kind: 'unrecoverable',
      username: invalidatedRecord.username
    });

    expect(state.records).toHaveLength(0);
    expect(invalidatedRecord.password).toBe('');
    expect(state.clearInvalidatedAccount).toHaveBeenCalledWith(1, 42, undefined);
  });

  it('preserves saved credentials when password verification fails in transport', async() => {
    const state = makeDependencies();
    state.records = [{
      version: 1,
      serverId: IDENTITY.serverId,
      keyFingerprint: IDENTITY.keyFingerprint,
      username: `guest_${'a'.repeat(16)}`,
      password: 'P'.repeat(43),
      status: 'committed',
      accountUserId: 42,
      accountNumber: 1
    }];
    state.invokeApi.mockImplementation(async(method) => {
      if(method === 'auth.sendCode') return SENT_CODE;
      if(method === 'auth.signIn') throw {type: 'SESSION_PASSWORD_NEEDED'};
      throw new Error(`Unexpected API method ${method}`);
    });
    state.dependencies.signInWithPassword = vi.fn(async() => { throw {type: 'NETWORK_ERROR'}; });
    const savedRecord = {...state.records[0]};

    await expect(createGuestAccountLifecycle(state.dependencies).reauthenticate()).resolves.toEqual({kind: 'error', errorType: 'NETWORK_ERROR'});

    expect(state.records[0]).toEqual(savedRecord);
    expect(state.clearInvalidatedAccount).not.toHaveBeenCalled();
  });

  it('stops reauthentication when the pinned server key changes before password verification', async() => {
    const state = makeDependencies();
    state.records = [{
      version: 1,
      serverId: IDENTITY.serverId,
      keyFingerprint: IDENTITY.keyFingerprint,
      username: `guest_${'a'.repeat(16)}`,
      password: 'P'.repeat(43),
      status: 'committed',
      accountUserId: 42,
      accountNumber: 1
    }];
    state.invokeApi.mockImplementation(async(method) => {
      if(method === 'auth.sendCode') {
        state.currentIdentity = {...IDENTITY, keyFingerprint: 'c'.repeat(64)};
        return SENT_CODE;
      }
      throw new Error('must not verify a password against a changed key');
    });

    await expect(createGuestAccountLifecycle(state.dependencies).reauthenticate()).resolves.toEqual({kind: 'cancelled'});
    expect(state.dependencies.signInWithPassword).not.toHaveBeenCalled();
    expect(state.records[0].status).toBe('committed');
  });

  it('forgets the stored guest secret, revokes the session and notifies other tabs', async() => {
    const state = makeDependencies();
    state.accountUserId = 42;
    state.records = [{
      version: 1,
      serverId: IDENTITY.serverId,
      keyFingerprint: IDENTITY.keyFingerprint,
      username: `guest_${'a'.repeat(16)}`,
      password: 'P'.repeat(43),
      status: 'committed',
      accountUserId: 42,
      accountNumber: 1
    }];
    const logOut = vi.fn(async() => {
      state.records = [];
    });
    const notifyInvalidation = vi.fn();
    state.dependencies.logOut = logOut;
    state.dependencies.notifyInvalidation = notifyInvalidation;
    const writeCredentials = vi.spyOn(state.dependencies, 'writeCredentials');

    await expect(createGuestAccountLifecycle(state.dependencies).forget()).resolves.toEqual({kind: 'forgotten'});

    expect(state.records).toHaveLength(0);
    expect(logOut).toHaveBeenCalledWith(1);
    expect(writeCredentials).not.toHaveBeenCalled();
    expect(notifyInvalidation).toHaveBeenCalledWith(IDENTITY.serverId);
  });

  it('revokes the guest session from its shifted account slot', async() => {
    const state = makeDependencies();
    state.accountUserId = 42;
    state.currentAccountNumber = 2;
    state.records = [{
      version: 1,
      serverId: IDENTITY.serverId,
      keyFingerprint: IDENTITY.keyFingerprint,
      username: `guest_${'a'.repeat(16)}`,
      password: 'P'.repeat(43),
      status: 'committed',
      accountUserId: 42,
      accountNumber: 1
    }];
    const logOut = vi.fn(async() => {
      state.records = [];
    });
    state.dependencies.logOut = logOut;

    await expect(createGuestAccountLifecycle(state.dependencies).forget()).resolves.toEqual({kind: 'forgotten'});

    expect(logOut).toHaveBeenCalledWith(2);
    expect(state.records).toHaveLength(0);
  });

  it('lets the locked logout cleanup finish removing guest credentials if the tab switches during its write', async() => {
    const state = makeDependencies();
    state.accountUserId = 42;
    const guestA: GuestCredentialRecords[number] = {
      version: 1,
      serverId: IDENTITY.serverId,
      keyFingerprint: IDENTITY.keyFingerprint,
      username: `guest_${'a'.repeat(16)}`,
      password: 'P'.repeat(43),
      status: 'committed',
      accountUserId: 42,
      accountNumber: 1
    };
    state.records = [{...guestA}];
    const flush = createDeferred<void>();
    const originalWrite = state.dependencies.writeCredentials;
    const writeCredentials = vi.fn(async(records: GuestCredentialRecords) => {
      await originalWrite(records);
      await flush.promise;
    });
    state.dependencies.writeCredentials = writeCredentials;
    const logOut = vi.fn(async(accountNumber: 1 | 2 | 3 | 4) => {
      if(state.currentAccountNumber !== accountNumber) throw new Error('logout target is no longer selected');
      await state.dependencies.writeCredentials(state.records.filter((record) => record.accountUserId !== 42));
    });
    state.dependencies.logOut = logOut;

    const pending = createGuestAccountLifecycle(state.dependencies).forget({accountNumber: 1, accountUserId: 42});
    await vi.waitFor(() => expect(writeCredentials).toHaveBeenCalledOnce());
    state.currentAccountNumber = 2;
    flush.resolve();

    await expect(pending).resolves.toEqual({kind: 'forgotten'});
    expect(logOut).toHaveBeenCalledWith(1);
    expect(state.records).toEqual([]);
  });

  it('does not forget another guest when the tab switched accounts while the sign-out waited', async() => {
    const state = makeDependencies();
    state.accountUserId = 43;
    state.currentAccountNumber = 2;
    state.records = [
      {version: 1, serverId: IDENTITY.serverId, keyFingerprint: IDENTITY.keyFingerprint, username: `guest_${'a'.repeat(16)}`,
        password: 'P'.repeat(43), status: 'committed', accountUserId: 42, accountNumber: 1},
      {version: 1, serverId: IDENTITY.serverId, keyFingerprint: IDENTITY.keyFingerprint, username: `guest_${'b'.repeat(16)}`,
        password: 'Q'.repeat(43), status: 'committed', accountUserId: 43, accountNumber: 2}
    ];
    const logOut = vi.fn().mockResolvedValue(undefined);
    state.dependencies.logOut = logOut;

    await expect(createGuestAccountLifecycle(state.dependencies).forget({accountNumber: 1, accountUserId: 42}))
      .resolves.toEqual({kind: 'cancelled'});

    expect(logOut).not.toHaveBeenCalled();
    expect(state.records.map((record) => record.accountUserId)).toEqual([42, 43]);
    expect(state.records[1].password).toBe('Q'.repeat(43));
  });

  it('keeps guest A when the tab left A and came back to it while the confirmed sign-out waited for the lock', async() => {
    const state = makeDependencies();
    state.accountUserId = 42;
    state.currentAccountNumber = 1;
    const guestA: GuestCredentialRecords[number] = {version: 1, serverId: IDENTITY.serverId, keyFingerprint: IDENTITY.keyFingerprint,
      username: `guest_${'a'.repeat(16)}`, password: 'P'.repeat(43), status: 'committed', accountUserId: 42, accountNumber: 1};
    state.records = [{...guestA}];
    const logOut = vi.fn().mockResolvedValue(undefined);
    state.dependencies.logOut = logOut;
    const lock = createDeferred<void>();
    state.dependencies.withServerLock = async(_name, callback) => {
      await lock.promise;
      return callback();
    };
    // * the session A was confirmed in: the tab switches to B, which ends it, and back to A before the lock is free
    const session = {ended: false};
    const pending = createGuestAccountLifecycle(state.dependencies).forget({
      accountNumber: 1,
      accountUserId: 42,
      isLeaving: () => session.ended
    });
    session.ended = true;
    lock.resolve();

    await expect(pending).resolves.toEqual({kind: 'cancelled'});
    expect(logOut).not.toHaveBeenCalled();
    expect(state.records).toEqual([guestA]);
  });

  it('keeps a guest that a sign-out shifted into another slot out of the slot the sign-out left empty', async() => {
    const state = makeDependencies();
    // * slot 1 holds guest A, slot 2 guest B; signing out of slot 1 shifts B into slot 1 and leaves slot 2 empty
    let slots: Partial<Record<1 | 2 | 3 | 4, number>> = {1: 42, 2: 43};
    state.dependencies.getAccountUserId = async(accountNumber) => slots[accountNumber];
    state.records = [
      {version: 1, serverId: IDENTITY.serverId, keyFingerprint: IDENTITY.keyFingerprint, username: `guest_${'a'.repeat(16)}`,
        password: 'P'.repeat(43), status: 'committed', accountUserId: 42, accountNumber: 1},
      {version: 1, serverId: IDENTITY.serverId, keyFingerprint: IDENTITY.keyFingerprint, username: `guest_${'b'.repeat(16)}`,
        password: 'Q'.repeat(43), status: 'committed', accountUserId: 43, accountNumber: 2}
    ];
    state.dependencies.logOut = vi.fn(async(accountNumber: 1 | 2 | 3 | 4) => {
      slots = accountNumber === 1 ? {1: 43} : slots;
      state.records = state.records.filter((record) => record.accountUserId !== 42);
    });
    const lifecycle = createGuestAccountLifecycle(state.dependencies);

    state.currentAccountNumber = 1;
    await expect(lifecycle.forget()).resolves.toEqual({kind: 'forgotten'});
    expect(state.records.map((record) => record.accountUserId)).toEqual([43]);

    state.currentAccountNumber = 2;
    await expect(lifecycle.reauthenticate()).resolves.toEqual({kind: 'noGuest'});
    await expect(lifecycle.create()).resolves.toEqual({kind: 'accountInUse'});
    expect(state.invokeApi).not.toHaveBeenCalled();
    expect(state.generateCredentials).not.toHaveBeenCalled();
    expect(state.records).toHaveLength(1);
  });

  it('reports an account in use, not an existing guest, when the server\'s only guest is signed in on another slot', async() => {
    const state = makeDependencies();
    state.currentAccountNumber = 2;
    state.dependencies.getAccountUserId = async(accountNumber) => (accountNumber === 1 ? 42 : undefined);
    state.records = [{
      version: 1,
      serverId: IDENTITY.serverId,
      keyFingerprint: IDENTITY.keyFingerprint,
      username: `guest_${'a'.repeat(16)}`,
      password: 'P'.repeat(43),
      status: 'committed',
      accountUserId: 42,
      accountNumber: 1
    }];

    await expect(createGuestAccountLifecycle(state.dependencies).create()).resolves.toEqual({kind: 'accountInUse'});
    expect(state.invokeApi).not.toHaveBeenCalled();
    expect(state.generateCredentials).not.toHaveBeenCalled();
  });
});
