import {describe, expect, it, vi} from 'vitest';
import type {HelpTermsOfService} from '@layer';

import {authenticatePrivateUsername, isPrivateUsername, isPrivateUsernameCredentialError, parsePrivateUsernameInviteSecret} from '@/pages/privateUsernameAuth';
import {TURNSTILE_QA_BYPASS_LOCAL_STORAGE_KEY} from '@/pages/turnstileSignup';
import {
  capturePrivateUsernameInviteSecretFromFragment,
  restorePrivateUsernameInviteSecretForRetry,
  storePrivateUsernameInviteSecretForAccountSwitch,
  takePrivateUsernameV1InviteFragment,
  takePrivateUsernameInviteSecretFromFragment
} from '@/pages/privateUsernameInvite';
import {
  decodeV1InviteSecret,
  resolvePrivateUsernameV1InviteSecret,
  restorePrivateUsernameV1InviteSecretForRetry,
  takePrivateUsernameV1InviteSecretFromFragment
} from '@/lib/fragmentLink';
import {encodeFragmentLink} from '@/tests/helpers/fragmentLink';

const takeV1InviteSecret = () => {
  const fragment = takePrivateUsernameV1InviteFragment();
  if(fragment) resolvePrivateUsernameV1InviteSecret(fragment);
  return takePrivateUsernameV1InviteSecretFromFragment();
};

const USERNAME = 'Alice_123';
const SENT_CODE = {
  _: 'auth.sentCode',
  phone_code_hash: 'mock-code-hash',
  type: {_ : 'auth.sentCodeTypeApp', length: 5},
  timeout: 60
};

describe('private username sign-in', () => {
  it('normalizes invite codes and invite links to a 64-character secret', async() => {
    const secret = 'a'.repeat(64);

    expect(await parsePrivateUsernameInviteSecret(secret)).toBe(secret);
    expect(await parsePrivateUsernameInviteSecret(secret.toUpperCase())).toBe(secret);
    expect(await parsePrivateUsernameInviteSecret(`https://teagram.example/#${secret}`)).toBe(secret);
    expect(await parsePrivateUsernameInviteSecret(`https://teagram.example/?invite=${secret}`)).toBeUndefined();
    expect(await parsePrivateUsernameInviteSecret('not-an-invite')).toBeUndefined();
  });

  it('asks for no human check and sends nothing for a press taken back while the invite is read', async() => {
    const invokeApi = vi.fn();
    const requestTurnstile = vi.fn();

    const result = await authenticatePrivateUsername(
      USERNAME,
      invokeApi,
      () => true,
      {
        mode: 'invite',
        inviteSource: 'legacy',
        displayName: 'Alice Example',
        password: 'StrongPassword123',
        inviteSecret: 'a'.repeat(64),
        requestTermsAcceptance: vi.fn(),
        updatePasswordSettings: vi.fn()
      },
      requestTurnstile,
      'test-site-key'
    );

    expect(result).toEqual({kind: 'cancelled'});
    expect(requestTurnstile).not.toHaveBeenCalled();
    expect(invokeApi).not.toHaveBeenCalled();
  });

  it('strips a valid invite fragment before handing it to the auth card', () => {
    const secret = 'b'.repeat(64);
    window.history.replaceState(window.history.state, '', `/?keep=1#${secret}`);

    capturePrivateUsernameInviteSecretFromFragment();

    expect(window.location.search).toBe('?keep=1');
    expect(window.location.hash).toBe('');
    expect(takePrivateUsernameInviteSecretFromFragment()).toBe(secret);
    expect(takePrivateUsernameInviteSecretFromFragment()).toBeUndefined();
  });

  it('clears a v1 invite fragment before handing its secret to the signup flow', () => {
    const secret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    window.sessionStorage.removeItem('teagram-invite-secret');
    window.history.replaceState(window.history.state, '', '/?keep=1#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f');

    capturePrivateUsernameInviteSecretFromFragment();

    expect(window.location.search).toBe('?keep=1');
    expect(window.location.hash).toBe('');
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();
    expect(takeV1InviteSecret()).toBe(secret);
    expect(takePrivateUsernameInviteSecretFromFragment()).toBeUndefined();
  });

  it('clears hosted v1 invite fragments without exposing their secrets to this server', () => {
    window.history.replaceState(window.history.state, '', '/?keep=1#~ZQsL89lf9Nd0cL6ssf__________________________________________');

    capturePrivateUsernameInviteSecretFromFragment();

    expect(window.location.search).toBe('?keep=1');
    expect(window.location.hash).toBe('');
    expect(takeV1InviteSecret()).toBeUndefined();
  });

  it('keeps a v1 retry secret in memory without reading browser storage', () => {
    const secret = decodeV1InviteSecret('#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f')!;
    const sessionStorage = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get() {
        throw new DOMException('Storage unavailable', 'SecurityError');
      }
    });

    try {
      expect(restorePrivateUsernameV1InviteSecretForRetry(secret)).toBe(true);
      expect(takePrivateUsernameV1InviteSecretFromFragment()).toBe(secret);
    } finally {
      if(sessionStorage) Object.defineProperty(window, 'sessionStorage', sessionStorage);
      else delete (window as any).sessionStorage;
    }
  });

  it('clears an older pending secret when a fresh fragment arrives', () => {
    const secret = 'e'.repeat(64);
    window.sessionStorage.setItem('teagram-invite-secret', 'f'.repeat(64));
    window.history.replaceState(window.history.state, '', `/?keep=1#${secret}`);

    capturePrivateUsernameInviteSecretFromFragment();

    expect(takePrivateUsernameInviteSecretFromFragment()).toBe(secret);
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();
  });

  it('passes an invite across an account switch through session storage once', () => {
    const secret = 'c'.repeat(64);

    expect(storePrivateUsernameInviteSecretForAccountSwitch(secret.toUpperCase())).toBe(true);
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBe(secret);
    expect(takePrivateUsernameInviteSecretFromFragment()).toBe(secret);
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();
    expect(takePrivateUsernameInviteSecretFromFragment()).toBeUndefined();
  });

  it.each([
    ['another server', 'web.teagram.io', 'example.org'],
    ['the other name of Teagram\'s server', 'web.teagram.io', 'server.teagram.io']
  ])('drops a stored invite on %s', (_name, from, to) => {
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_HOST__', from);
    storePrivateUsernameInviteSecretForAccountSwitch('c'.repeat(64));

    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_HOST__', to);

    expect(takePrivateUsernameInviteSecretFromFragment()).toBeUndefined();
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_HOST__', from);
    expect(takePrivateUsernameInviteSecretFromFragment()).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it('hands a stored invite to the server it was stored on, and drops one stored with no server', () => {
    const secret = 'c'.repeat(64);
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_HOST__', 'web.teagram.io');
    storePrivateUsernameInviteSecretForAccountSwitch(secret);
    expect(takePrivateUsernameInviteSecretFromFragment()).toBe(secret);

    // as an earlier release stored it
    window.sessionStorage.setItem('teagram-invite-secret', secret);

    expect(takePrivateUsernameInviteSecretFromFragment()).toBeUndefined();
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('requires session storage to hand an invite across an account switch', () => {
    const secret = 'd'.repeat(64);
    const sessionStorage = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get() {
        throw new DOMException('Storage unavailable', 'SecurityError');
      }
    });

    try {
      expect(storePrivateUsernameInviteSecretForAccountSwitch(secret)).toBe(false);
      expect(takePrivateUsernameInviteSecretFromFragment()).toBeUndefined();
    } finally {
      if(sessionStorage) Object.defineProperty(window, 'sessionStorage', sessionStorage);
      else delete (window as any).sessionStorage;
    }
  });

  it('keeps a failed account-switch invite in session storage without restoring the fragment', () => {
    const secret = 'a'.repeat(64);
    window.history.replaceState(window.history.state, '', '/invite?keep=1');

    expect(restorePrivateUsernameInviteSecretForRetry(secret.toUpperCase())).toBe(true);
    expect(window.location.search).toBe('?keep=1');
    expect(window.location.hash).toBe('');
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBe(secret);
    expect(takePrivateUsernameInviteSecretFromFragment()).toBe(secret);
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();
  });

  it('keeps an in-memory retry secret and leaves the URL clean when session storage is unavailable', () => {
    const secret = 'b'.repeat(64);
    const sessionStorage = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
    window.history.replaceState(window.history.state, '', '/invite?keep=1');
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get() {
        throw new DOMException('Storage unavailable', 'SecurityError');
      }
    });

    try {
      expect(restorePrivateUsernameInviteSecretForRetry(secret)).toBe(false);
      expect(window.location.hash).toBe('');
      expect(takePrivateUsernameInviteSecretFromFragment()).toBe(secret);
    } finally {
      if(sessionStorage) Object.defineProperty(window, 'sessionStorage', sessionStorage);
      else delete (window as any).sessionStorage;
    }
  });

  it('applies the username limits and pattern supplied by appConfig', () => {
    const appConfig = {
      username_min_length: 2,
      username_max_length: 4,
      username_pattern: '^[a-z][a-z0-9_]{1,3}$'
    };

    expect(isPrivateUsername('ab', appConfig)).toBe(true);
    expect(isPrivateUsername('a_1b', appConfig)).toBe(true);
    expect(isPrivateUsername('a', appConfig)).toBe(false);
    expect(isPrivateUsername('abcde', appConfig)).toBe(false);
    expect(isPrivateUsername('1a', appConfig)).toBe(false);
    expect(isPrivateUsername('a-b', appConfig)).toBe(false);
  });

  it('allows a non-empty username when an older server omits username rules', () => {
    expect(isPrivateUsername('a')).toBe(true);
    expect(isPrivateUsername('A'.repeat(40))).toBe(true);
    expect(isPrivateUsername('')).toBe(false);
  });

  it('rejects malformed input before making an authentication RPC', async() => {
    const invokeApi = vi.fn();

    await expect(authenticatePrivateUsername('', invokeApi)).resolves.toEqual({kind: 'invalidInput'});
    expect(invokeApi).not.toHaveBeenCalled();
  });

  it('rejects a malformed invite secret before making an authentication RPC', async() => {
    const invokeApi = vi.fn();

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
      mode: 'invite',
      inviteSource: 'legacy',
      inviteSecret: await parsePrivateUsernameInviteSecret('not-an-invite'),
      displayName: 'Alice Example',
      password: 'StrongPassword123',
      updatePasswordSettings: vi.fn()
    })).resolves.toEqual({kind: 'invalidInput'});

    expect(invokeApi).not.toHaveBeenCalled();
  });

  it('uses the empty-code username flow and requests the existing password card', async() => {
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockRejectedValueOnce({type: 'SESSION_PASSWORD_NEEDED'});

    await expect(authenticatePrivateUsername(USERNAME, invokeApi)).resolves.toEqual({kind: 'password'});

    expect(invokeApi).toHaveBeenNthCalledWith(1, 'auth.sendCode', expect.objectContaining({
      phone_number: USERNAME,
      settings: {_ : 'codeSettings', pFlags: {}}
    }));
    expect(invokeApi).toHaveBeenNthCalledWith(2, 'auth.signIn', {
      phone_number: USERNAME,
      phone_code_hash: 'mock-code-hash',
      phone_code: ''
    }, {ignoreErrors: true});
    expect(invokeApi).toHaveBeenCalledTimes(2);
  });

  it('returns authorization without carrying the identifier into the result', async() => {
    const user = {_: 'user', id: 42};
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorization', user});

    await expect(authenticatePrivateUsername(USERNAME, invokeApi)).resolves.toEqual({kind: 'authorized', user});
  });

  it('keeps closed registration as a generic credential failure without a registration RPC', async() => {
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}});

    await expect(authenticatePrivateUsername(USERNAME, invokeApi)).resolves.toEqual({kind: 'invalidCredentials'});
    expect(invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode', 'auth.signIn']);
  });

  it('creates an account and sets its password when registration is open', async() => {
    const user = {_: 'user', id: 42};
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockResolvedValueOnce({_: 'auth.authorization', user});
    const updatePasswordSettings = vi.fn().mockResolvedValue(true);

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
      mode: 'open',
      displayName: 'Alice Example',
      password: 'StrongPassword123',
      updatePasswordSettings
    })).resolves.toEqual({kind: 'authorized', user});

    expect(invokeApi.mock.calls.map(([method]) => method)).toEqual([
      'auth.sendCode',
      'auth.signIn',
      'auth.signUp'
    ]);
    expect(invokeApi).toHaveBeenNthCalledWith(2, 'auth.signIn', {
      phone_number: USERNAME,
      phone_code_hash: 'mock-code-hash',
      phone_code: ''
    }, {ignoreErrors: true});
    expect(invokeApi).toHaveBeenNthCalledWith(3, 'auth.signUp', {
      phone_number: USERNAME,
      phone_code_hash: 'mock-code-hash',
      first_name: 'Alice Example',
      last_name: ''
    });
    expect(updatePasswordSettings).toHaveBeenCalledWith('StrongPassword123');
  });

  it('uses one signup challenge for sendCode and signUp when registration has a site key', async() => {
    const user = {_: 'user', id: 42};
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockResolvedValueOnce({_: 'auth.authorization', user});
    const requestTurnstile = vi.fn((_siteKey, action, submit) => {
      expect(action).toBe('signup');
      return submit('signup-token');
    });

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
      mode: 'open',
      displayName: 'Alice Example',
      password: 'StrongPassword123',
      updatePasswordSettings: vi.fn().mockResolvedValue(true)
    }, requestTurnstile, 'signup-site-key')).resolves.toEqual({kind: 'authorized', user});

    expect(invokeApi.mock.calls.map(([method]) => method)).toEqual([
      'invokeWithReCaptcha',
      'auth.signIn',
      'auth.signUp'
    ]);
    expect(invokeApi).toHaveBeenNthCalledWith(1, 'invokeWithReCaptcha', {
      token: 'signup-token',
      query: expect.objectContaining({_: 'auth.sendCode', phone_number: USERNAME})
    });
    expect(invokeApi).toHaveBeenNthCalledWith(3, 'auth.signUp', {
      phone_number: USERNAME,
      phone_code_hash: 'mock-code-hash',
      first_name: 'Alice Example',
      last_name: ''
    });
    expect(requestTurnstile).toHaveBeenCalledOnce();
  });

  it('waits for server terms acceptance before creating an account', async() => {
    const user = {_: 'user', id: 42};
    const termsOfService: HelpTermsOfService = {
      _: 'help.termsOfService',
      id: {_ : 'dataJSON', data: '{"terms":"guest"}'},
      text: 'Read these terms first.',
      entities: [],
      pFlags: {popup: true}
    };
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: termsOfService})
    .mockResolvedValueOnce({_: 'auth.authorization', user});
    const requestTermsAcceptance = vi.fn().mockResolvedValue(true);

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
      mode: 'open',
      displayName: 'Alice Example',
      password: 'StrongPassword123',
      updatePasswordSettings: vi.fn().mockResolvedValue(true),
      requestTermsAcceptance
    })).resolves.toEqual({kind: 'authorized', user});

    expect(requestTermsAcceptance).toHaveBeenCalledWith(termsOfService);
    expect(invokeApi.mock.calls.map(([method]) => method)).toEqual([
      'auth.sendCode',
      'auth.signIn',
      'auth.signUp'
    ]);
  });

  it('does not create an account when the server terms are declined', async() => {
    const termsOfService: HelpTermsOfService = {
      _: 'help.termsOfService',
      id: {_ : 'dataJSON', data: '{"terms":"guest"}'},
      text: 'Read these terms first.',
      entities: [],
      pFlags: {popup: true}
    };
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: termsOfService});
    const requestTermsAcceptance = vi.fn().mockResolvedValue(false);

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
      mode: 'open',
      displayName: 'Alice Example',
      password: 'StrongPassword123',
      updatePasswordSettings: vi.fn().mockResolvedValue(true),
      requestTermsAcceptance
    })).resolves.toEqual({kind: 'termsDeclined'});

    expect(invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode', 'auth.signIn']);
  });

  it('distinguishes a terms dialog failure from a visitor declining terms', async() => {
    const termsOfService: HelpTermsOfService = {
      _: 'help.termsOfService',
      id: {_ : 'dataJSON', data: '{"terms":"guest"}'},
      text: 'Read these terms first.',
      entities: [],
      pFlags: {popup: true}
    };
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: termsOfService});
    const requestTermsAcceptance = vi.fn().mockRejectedValue(new Error('Terms dialog failed to load'));

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
      mode: 'open',
      displayName: 'Alice Example',
      password: 'StrongPassword123',
      updatePasswordSettings: vi.fn().mockResolvedValue(true),
      requestTermsAcceptance
    })).resolves.toEqual({kind: 'termsAcceptanceError'});

    expect(invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode', 'auth.signIn']);
  });

  it('persists the creating authorization before attempting password setup', async() => {
    const user = {_: 'user', id: 42};
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockResolvedValueOnce({_: 'auth.authorization', user});
    const calls: string[] = [];
    const onAuthorization = vi.fn(async() => { calls.push('authorization'); });

    await authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
      mode: 'open',
      displayName: 'Alice Example',
      password: 'StrongPassword123',
      updatePasswordSettings: async() => {
        calls.push('password');
        return true;
      },
      onAuthorization
    } as any);

    expect(calls).toEqual(['authorization', 'password']);
    expect(onAuthorization).toHaveBeenCalledWith(user, true);
  });

  it('can verify a saved password after sign-in requires one', async() => {
    const user = {_: 'user', id: 42};
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockRejectedValueOnce({type: 'SESSION_PASSWORD_NEEDED'});
    const checkPassword = vi.fn().mockResolvedValue(user);
    const onAuthorization = vi.fn();

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
      mode: 'closed',
      displayName: '',
      password: 'saved-password',
      updatePasswordSettings: vi.fn(),
      checkPassword,
      onAuthorization
    } as any)).resolves.toEqual({kind: 'authorized', user});

    expect(checkPassword).toHaveBeenCalledWith('saved-password');
    expect(onAuthorization).toHaveBeenCalledWith(user, false);
    expect(invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode', 'auth.signIn']);
  });

  it('uses one signup challenge for invite-mode auth.sendCode and signUp', async() => {
    const inviteSecret = (await parsePrivateUsernameInviteSecret('a'.repeat(64)))!;
    const user = {_: 'user', id: 42};
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockResolvedValueOnce({_: 'auth.authorization', user});
    const requestTurnstile = vi.fn((_siteKey, _action, submit) => submit('signup-token'));

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
      mode: 'invite',
      inviteSource: 'legacy',
      inviteSecret,
      displayName: 'Alice Example',
      password: 'StrongPassword123',
      updatePasswordSettings: vi.fn().mockResolvedValue(true)
    }, requestTurnstile, 'signup-site-key')).resolves.toEqual({kind: 'authorized', user});

    expect(requestTurnstile).toHaveBeenCalledOnce();
    expect(requestTurnstile).toHaveBeenCalledWith('signup-site-key', 'signup', expect.any(Function));
    expect(invokeApi).toHaveBeenNthCalledWith(1, 'invokeWithReCaptcha', {
      token: 'signup-token',
      query: expect.objectContaining({_: 'auth.sendCode', phone_number: USERNAME})
    });
    expect(invokeApi).toHaveBeenNthCalledWith(2, 'auth.signIn', {
      phone_number: USERNAME,
      phone_code_hash: 'mock-code-hash',
      phone_code: inviteSecret
    }, {ignoreErrors: true});
    expect(invokeApi).toHaveBeenNthCalledWith(3, 'auth.signUp', {
      phone_number: USERNAME,
      phone_code_hash: 'mock-code-hash',
      first_name: 'Alice Example',
      last_name: ''
    });
  });

  it('uses signin challenge for closed-mode saved-password sign-in', async() => {
    const user = {_: 'user', id: 42};
    const invokeApi = vi.fn()
    .mockRejectedValueOnce({type: 'RECAPTCHA_CHECK_signin__signin-site-key'})
    .mockResolvedValueOnce(SENT_CODE)
    .mockRejectedValueOnce({type: 'SESSION_PASSWORD_NEEDED'});
    const checkPassword = vi.fn().mockResolvedValue(user);
    const requestTurnstile = vi.fn((_siteKey, _action, submit) => submit('signin-token'));

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
      mode: 'closed',
      displayName: '',
      password: 'saved-password',
      updatePasswordSettings: vi.fn(),
      checkPassword
    }, requestTurnstile, 'signup-site-key')).resolves.toEqual({kind: 'authorized', user});

    expect(requestTurnstile).toHaveBeenCalledOnce();
    expect(requestTurnstile).toHaveBeenCalledWith('signin-site-key', 'signin', expect.any(Function));
    expect(invokeApi).toHaveBeenNthCalledWith(2, 'invokeWithReCaptcha', {
      token: 'signin-token',
      query: expect.objectContaining({_: 'auth.sendCode', phone_number: USERNAME})
    });
    expect(checkPassword).toHaveBeenCalledWith('saved-password');
    expect(invokeApi.mock.calls.map(([method]) => method)).toEqual([
      'auth.sendCode',
      'invokeWithReCaptcha',
      'auth.signIn'
    ]);
  });

  it('retries signup-bound open sign-in with signin before checking a saved password', async() => {
    const user = {_: 'user', id: 42};
    const signinCode = {...SENT_CODE, phone_code_hash: 'signin-code-hash'};
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockRejectedValueOnce({type: 'RECAPTCHA_CHECK_signin__signin-site-key'})
    .mockRejectedValueOnce({type: 'RECAPTCHA_CHECK_signin__signin-site-key'})
    .mockResolvedValueOnce(signinCode)
    .mockRejectedValueOnce({type: 'SESSION_PASSWORD_NEEDED'});
    const checkPassword = vi.fn().mockResolvedValue(user);
    const onAuthorization = vi.fn();
    const requestTurnstile = vi.fn((_siteKey, action, submit) => submit(`${action}-token`));

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
      mode: 'open',
      displayName: 'Guest',
      password: 'saved-password',
      updatePasswordSettings: vi.fn(),
      checkPassword,
      onAuthorization
    }, requestTurnstile, 'signup-site-key')).resolves.toEqual({kind: 'authorized', user});

    expect(requestTurnstile).toHaveBeenCalledTimes(2);
    expect(requestTurnstile).toHaveBeenNthCalledWith(1, 'signup-site-key', 'signup', expect.any(Function));
    expect(requestTurnstile).toHaveBeenNthCalledWith(2, 'signin-site-key', 'signin', expect.any(Function));
    expect(invokeApi.mock.calls.map(([method]) => method)).toEqual([
      'invokeWithReCaptcha',
      'auth.signIn',
      'auth.sendCode',
      'invokeWithReCaptcha',
      'auth.signIn'
    ]);
    expect(invokeApi).toHaveBeenNthCalledWith(4, 'invokeWithReCaptcha', {
      token: 'signin-token',
      query: expect.objectContaining({_: 'auth.sendCode', phone_number: USERNAME})
    });
    expect(invokeApi).toHaveBeenNthCalledWith(5, 'auth.signIn', {
      phone_number: USERNAME,
      phone_code_hash: 'signin-code-hash',
      phone_code: ''
    }, {ignoreErrors: true});
    expect(checkPassword).toHaveBeenCalledOnce();
    expect(checkPassword).toHaveBeenCalledWith('saved-password');
    expect(onAuthorization).toHaveBeenCalledWith(user, false);
  });

  it('handles the server signin challenge on open sendCode before resuming saved-password auth', async() => {
    const user = {_: 'user', id: 42};
    const signinCode = {...SENT_CODE, phone_code_hash: 'signin-code-hash'};
    const invokeApi = vi.fn()
    .mockRejectedValueOnce({type: 'RECAPTCHA_CHECK_signin__server-signin-site-key'})
    .mockResolvedValueOnce(SENT_CODE)
    .mockRejectedValueOnce({type: 'RECAPTCHA_CHECK_signin__signin-site-key'})
    .mockRejectedValueOnce({type: 'RECAPTCHA_CHECK_signin__signin-site-key'})
    .mockResolvedValueOnce(signinCode)
    .mockRejectedValueOnce({type: 'SESSION_PASSWORD_NEEDED'});
    const checkPassword = vi.fn().mockResolvedValue(user);
    const requestTurnstile = vi.fn((_siteKey, action, submit) => submit(`${action}-token`));

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
      mode: 'open',
      displayName: 'Guest',
      password: 'saved-password',
      updatePasswordSettings: vi.fn(),
      checkPassword
    }, requestTurnstile)).resolves.toEqual({kind: 'authorized', user});

    expect(requestTurnstile).toHaveBeenCalledTimes(2);
    expect(requestTurnstile).toHaveBeenNthCalledWith(1, 'server-signin-site-key', 'signup', expect.any(Function));
    expect(requestTurnstile).toHaveBeenNthCalledWith(2, 'signin-site-key', 'signin', expect.any(Function));
    expect(invokeApi.mock.calls.map(([method]) => method)).toEqual([
      'auth.sendCode',
      'invokeWithReCaptcha',
      'auth.signIn',
      'auth.sendCode',
      'invokeWithReCaptcha',
      'auth.signIn'
    ]);
    expect(invokeApi).toHaveBeenNthCalledWith(2, 'invokeWithReCaptcha', {
      token: 'signup-token',
      query: expect.objectContaining({_: 'auth.sendCode', phone_number: USERNAME})
    });
    expect(invokeApi).toHaveBeenNthCalledWith(5, 'invokeWithReCaptcha', {
      token: 'signin-token',
      query: expect.objectContaining({_: 'auth.sendCode', phone_number: USERNAME})
    });
    expect(invokeApi).toHaveBeenNthCalledWith(6, 'auth.signIn', expect.objectContaining({
      phone_code_hash: 'signin-code-hash'
    }), {ignoreErrors: true});
    expect(checkPassword).toHaveBeenCalledWith('saved-password');
  });

  it('maps a taken open-registration username after the signin-challenge retry', async() => {
    const signinCode = {...SENT_CODE, phone_code_hash: 'signin-code-hash'};
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockRejectedValueOnce({type: 'RECAPTCHA_CHECK_signin__signin-site-key'})
    .mockRejectedValueOnce({type: 'RECAPTCHA_CHECK_signin__signin-site-key'})
    .mockResolvedValueOnce(signinCode)
    .mockRejectedValueOnce({type: 'USERNAME_OCCUPIED'});
    const requestTurnstile = vi.fn((_siteKey, action, submit) => submit(`${action}-token`));

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
      mode: 'open',
      displayName: 'Alice Example',
      password: 'StrongPassword123',
      updatePasswordSettings: vi.fn()
    }, requestTurnstile, 'signup-site-key')).resolves.toEqual({kind: 'usernameTaken'});

    expect(requestTurnstile).toHaveBeenCalledTimes(2);
    expect(requestTurnstile).toHaveBeenNthCalledWith(1, 'signup-site-key', 'signup', expect.any(Function));
    expect(requestTurnstile).toHaveBeenNthCalledWith(2, 'signin-site-key', 'signin', expect.any(Function));
    expect(invokeApi.mock.calls.map(([method]) => method)).toEqual([
      'invokeWithReCaptcha',
      'auth.signIn',
      'auth.sendCode',
      'invokeWithReCaptcha',
      'auth.signIn'
    ]);
    expect(invokeApi).toHaveBeenNthCalledWith(5, 'auth.signIn', expect.objectContaining({
      phone_code_hash: 'signin-code-hash'
    }), {ignoreErrors: true});
  });

  it('requests one extra signup challenge when a code-bound signUp is rejected', async() => {
    const user = {_: 'user', id: 42};
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockRejectedValueOnce({type: 'RECAPTCHA_CHECK_signup__signup-site-key'})
    .mockResolvedValueOnce({_: 'auth.authorization', user});
    const requestTurnstile = vi.fn((_siteKey, _action, submit) => submit('signup-token'));

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
      mode: 'open',
      displayName: 'Alice Example',
      password: 'StrongPassword123',
      updatePasswordSettings: vi.fn().mockResolvedValue(true)
    }, requestTurnstile, 'signup-site-key')).resolves.toEqual({kind: 'authorized', user});

    expect(requestTurnstile).toHaveBeenCalledTimes(2);
    expect(requestTurnstile).toHaveBeenNthCalledWith(1, 'signup-site-key', 'signup', expect.any(Function));
    expect(requestTurnstile).toHaveBeenNthCalledWith(2, 'signup-site-key', 'signup', expect.any(Function));
    expect(invokeApi).toHaveBeenNthCalledWith(3, 'auth.signUp', expect.any(Object));
    expect(invokeApi).toHaveBeenNthCalledWith(4, 'invokeWithReCaptcha', {
      token: 'signup-token',
      query: expect.objectContaining({_: 'auth.signUp', phone_number: USERNAME})
    });
  });

  it('uses the QA bypass for signup sendCode without putting it on signUp', async() => {
    const user = {_: 'user', id: 42};
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockResolvedValueOnce({_: 'auth.authorization', user});
    const requestTurnstile = vi.fn();
    localStorage.setItem(TURNSTILE_QA_BYPASS_LOCAL_STORAGE_KEY, 'qa-bypass-token');

    try {
      await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
        mode: 'open',
        displayName: 'Alice Example',
        password: 'StrongPassword123',
        updatePasswordSettings: vi.fn().mockResolvedValue(true)
      }, requestTurnstile, 'signup-site-key')).resolves.toEqual({kind: 'authorized', user});
    } finally {
      localStorage.removeItem(TURNSTILE_QA_BYPASS_LOCAL_STORAGE_KEY);
    }

    expect(requestTurnstile).not.toHaveBeenCalled();
    expect(invokeApi).toHaveBeenNthCalledWith(1, 'invokeWithReCaptcha', {
      token: 'qa-bypass-token',
      query: expect.objectContaining({_: 'auth.sendCode', phone_number: USERNAME})
    });
    expect(invokeApi).toHaveBeenNthCalledWith(3, 'auth.signUp', {
      phone_number: USERNAME,
      phone_code_hash: 'mock-code-hash',
      first_name: 'Alice Example',
      last_name: ''
    });
  });

  it('retries sign-up with the Turnstile token requested by the server', async() => {
    const user = {_: 'user', id: 42};
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockRejectedValueOnce({type: 'RECAPTCHA_CHECK_signup__test-site-key'})
    .mockResolvedValueOnce({_: 'auth.authorization', user});
    const updatePasswordSettings = vi.fn().mockResolvedValue(true);
    const requestTurnstile = vi.fn((siteKey, action, submit) => {
      expect(siteKey).toBe('test-site-key');
      expect(action).toBe('signup');
      return submit('turnstile-token');
    });

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
      mode: 'open',
      displayName: 'Alice Example',
      password: 'StrongPassword123',
      updatePasswordSettings
    }, requestTurnstile)).resolves.toEqual({kind: 'authorized', user});

    expect(invokeApi).toHaveBeenNthCalledWith(4, 'invokeWithReCaptcha', {
      token: 'turnstile-token',
      query: {
        _: 'auth.signUp',
        phone_number: USERNAME,
        phone_code_hash: 'mock-code-hash',
        first_name: 'Alice Example',
        last_name: ''
      }
    });
    expect(updatePasswordSettings).toHaveBeenCalledWith('StrongPassword123');
  });

  it('surfaces Turnstile cancellation before sending signup auth.sendCode', async() => {
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}});
    const requestTurnstile = vi.fn(async() => { throw new Error('Turnstile challenge cancelled'); });

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
      mode: 'open',
      displayName: 'Alice Example',
      password: 'StrongPassword123',
      updatePasswordSettings: vi.fn()
    }, requestTurnstile, 'site-key')).resolves.toEqual({kind: 'cancelled'});

    expect(invokeApi).not.toHaveBeenCalled();
    expect(requestTurnstile).toHaveBeenCalledOnce();
  });

  it('retries sendCode with a signin Turnstile token', async() => {
    const invokeApi = vi.fn()
    .mockRejectedValueOnce({type: 'RECAPTCHA_CHECK_signin__signin-site-key'})
    .mockResolvedValueOnce(SENT_CODE)
    .mockRejectedValueOnce({type: 'SESSION_PASSWORD_NEEDED'});
    const requestTurnstile = vi.fn((siteKey, action, submit) => {
      expect(siteKey).toBe('signin-site-key');
      expect(action).toBe('signin');
      return submit('signin-token');
    });

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, undefined, requestTurnstile))
    .resolves.toEqual({kind: 'password'});

    expect(invokeApi).toHaveBeenNthCalledWith(1, 'auth.sendCode', expect.any(Object));
    expect(invokeApi).toHaveBeenNthCalledWith(2, 'invokeWithReCaptcha', {
      token: 'signin-token',
      query: expect.objectContaining({_: 'auth.sendCode', phone_number: USERNAME})
    });
    expect(invokeApi).toHaveBeenNthCalledWith(3, 'auth.signIn', expect.any(Object), {ignoreErrors: true});
  });

  it('does not request a challenge for an auth.sendCode error', async() => {
    const invokeApi = vi.fn().mockRejectedValue({type: 'RECAPTCHA_CHECK_signup__test-site-key'});
    const requestTurnstile = vi.fn();

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, undefined, requestTurnstile))
    .resolves.toEqual({kind: 'error'});

    expect(requestTurnstile).not.toHaveBeenCalled();
    expect(invokeApi).toHaveBeenCalledOnce();
    expect(invokeApi.mock.calls[0][0]).toBe('auth.sendCode');
  });

  it.each([
    [{code: -404, type: 'AUTH_KEY_UNKNOWN'}, 'AUTH_KEY_UNKNOWN'],
    [{code: -429, type: 'AUTH_KEY_RATE_LIMIT'}, 'AUTH_KEY_RATE_LIMIT']
  ])('returns a retryable classified error for %s without replaying auth.sendCode', async(error, errorType) => {
    const invokeApi = vi.fn().mockRejectedValue(error);

    await expect(authenticatePrivateUsername(USERNAME, invokeApi)).resolves.toEqual({kind: 'error', errorType});
    expect(invokeApi).toHaveBeenCalledOnce();
    expect(invokeApi.mock.calls[0][0]).toBe('auth.sendCode');
  });

  it.each([
    [{code: 420, type: 'FLOOD_WAIT_600'}, 'FLOOD_WAIT_600'],
    [{code: 420, type: 'FLOOD_WAIT_1'}, 'FLOOD_WAIT_1']
  ])('passes a flood wait through on the sign-in path for %s, from auth.sendCode', async(error, errorType) => {
    const invokeApi = vi.fn().mockRejectedValue(error);

    await expect(authenticatePrivateUsername(USERNAME, invokeApi)).resolves.toEqual({kind: 'error', errorType});
    expect(invokeApi).toHaveBeenCalledOnce();
  });

  it('passes a flood wait through on the sign-in path from auth.signIn', async() => {
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockRejectedValueOnce({code: 420, type: 'FLOOD_WAIT_60'});

    await expect(authenticatePrivateUsername(USERNAME, invokeApi)).resolves.toEqual({kind: 'error', errorType: 'FLOOD_WAIT_60'});
  });

  it.each([
    {code: 420, type: 'FLOOD_WAIT_0'},
    {code: 420, type: 'FLOOD_WAIT_'},
    {code: 400, type: 'PHONE_NUMBER_FLOOD'},
    {code: 500, type: 'MTPROTO_TRANSPORT_ERROR'}
  ])('does not pass $type through on the sign-in path', async(error) => {
    const invokeApi = vi.fn().mockRejectedValue(error);

    await expect(authenticatePrivateUsername(USERNAME, invokeApi)).resolves.toEqual({kind: 'error'});
  });

  it('rekeys once after AUTH_KEY_UNKNOWN and retries only the rejected sign-in call', async() => {
    const unknownKey = {code: -404, type: 'AUTH_KEY_UNKNOWN', authKeyRecoveryId: 17};
    const invokeApi = vi.fn()
    .mockRejectedValueOnce(unknownKey)
    .mockResolvedValueOnce(SENT_CODE)
    .mockRejectedValueOnce({type: 'SESSION_PASSWORD_NEEDED'});
    const recoverAuthKey = vi.fn().mockResolvedValue(true);

    await expect(authenticatePrivateUsername(
      USERNAME,
      invokeApi,
      undefined,
      undefined,
      undefined,
      undefined,
      recoverAuthKey
    )).resolves.toEqual({kind: 'password'});

    expect(invokeApi.mock.calls.map(([method]) => method)).toEqual([
      'auth.sendCode',
      'auth.sendCode',
      'auth.signIn'
    ]);
    expect(recoverAuthKey).toHaveBeenCalledOnce();
    expect(recoverAuthKey).toHaveBeenCalledWith(unknownKey, true);
  });

  it('does not rekey or replay after AUTH_KEY_UNKNOWN on the replacement key', async() => {
    const firstUnknownKey = {code: -404, type: 'AUTH_KEY_UNKNOWN', authKeyRecoveryId: 17};
    const secondUnknownKey = {code: -404, type: 'AUTH_KEY_UNKNOWN', authKeyRecoveryId: 18};
    const invokeApi = vi.fn()
    .mockRejectedValueOnce(firstUnknownKey)
    .mockRejectedValueOnce(secondUnknownKey);
    const recoverAuthKey = vi.fn().mockResolvedValue(true);

    await expect(authenticatePrivateUsername(
      USERNAME,
      invokeApi,
      undefined,
      undefined,
      undefined,
      undefined,
      recoverAuthKey
    )).resolves.toEqual({kind: 'error', errorType: 'AUTH_KEY_UNKNOWN'});

    expect(invokeApi).toHaveBeenCalledTimes(2);
    expect(invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode', 'auth.sendCode']);
    expect(recoverAuthKey.mock.calls).toEqual([
      [firstUnknownKey, true],
      [secondUnknownKey, false]
    ]);
  });

  it('does not rekey an auth key rate-limit response', async() => {
    const invokeApi = vi.fn().mockRejectedValue({code: -429, type: 'AUTH_KEY_RATE_LIMIT'});
    const recoverAuthKey = vi.fn();

    await expect(authenticatePrivateUsername(
      USERNAME,
      invokeApi,
      undefined,
      undefined,
      undefined,
      undefined,
      recoverAuthKey
    )).resolves.toEqual({kind: 'error', errorType: 'AUTH_KEY_RATE_LIMIT'});

    expect(invokeApi).toHaveBeenCalledOnce();
    expect(recoverAuthKey).not.toHaveBeenCalled();
  });

  it('sends the invite secret in sign-in phone_code before creating an invited account', async() => {
    const user = {_: 'user', id: 43};
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockResolvedValueOnce({_: 'auth.authorization', user});
    const updatePasswordSettings = vi.fn().mockResolvedValue(true);

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
      mode: 'invite',
      inviteSource: 'legacy',
      inviteSecret: await parsePrivateUsernameInviteSecret('a'.repeat(64)),
      displayName: 'Alice Example',
      password: 'StrongPassword123',
      updatePasswordSettings
    })).resolves.toEqual({kind: 'authorized', user});

    expect(invokeApi).toHaveBeenNthCalledWith(2, 'auth.signIn', {
      phone_number: USERNAME,
      phone_code_hash: 'mock-code-hash',
      phone_code: 'a'.repeat(64)
    }, {ignoreErrors: true});
    expect(invokeApi.mock.calls.map(([method]) => method)).toEqual([
      'auth.sendCode',
      'auth.signIn',
      'auth.signUp'
    ]);
  });

  it('rejects a v1 invite before invoking auth APIs for a custom server', async() => {
    const runtime = globalThis as typeof globalThis & {__TEAGRAM_ACTIVE_SERVER_ID__?: string};
    const previousServerId = runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
    runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = `custom-${'a'.repeat(64)}`;
    const invokeApi = vi.fn().mockResolvedValue(SENT_CODE);

    try {
      await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
        mode: 'invite',
        inviteSecret: await parsePrivateUsernameInviteSecret('a'.repeat(64)),
        inviteSource: 'v1',
        displayName: 'Alice Example',
        password: 'StrongPassword123',
        updatePasswordSettings: vi.fn()
      })).resolves.toEqual({kind: 'invalidInvite'});

      expect(invokeApi).not.toHaveBeenCalled();
    } finally {
      if(previousServerId === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = previousServerId;
    }
  });

  it('sends a v1 invite only to the custom server named by the code', async() => {
    const runtime = globalThis as typeof globalThis & {
      __TEAGRAM_ACTIVE_SERVER_ID__?: string,
      __TEAGRAM_ACTIVE_SERVER_HOST__?: string
    };
    const previousServerId = runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
    const previousServerHost = runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
    runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = `custom-${'a'.repeat(64)}`;
    runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = 'chat.example';
    const secret = 'a'.repeat(64);
    const user = {_: 'user', id: 45};
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockResolvedValueOnce({_: 'auth.authorization', user});

    try {
      await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
        mode: 'invite',
        inviteSource: 'v1',
        inviteSecret: await parsePrivateUsernameInviteSecret(secret),
        inviteHost: 'chat.example',
        displayName: 'Alice Example',
        password: 'StrongPassword123',
        updatePasswordSettings: vi.fn()
      })).resolves.toEqual({kind: 'authorized', user});

      expect(invokeApi).toHaveBeenNthCalledWith(2, 'auth.signIn', {
        phone_number: USERNAME,
        phone_code_hash: 'mock-code-hash',
        phone_code: secret
      }, {ignoreErrors: true});
      expect(JSON.stringify(invokeApi.mock.calls[0])).not.toContain(secret);
    } finally {
      if(previousServerId === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = previousServerId;
      if(previousServerHost === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = previousServerHost;
    }
  });

  it('rejects a v1 invite that names another custom host before invoking auth APIs', async() => {
    const runtime = globalThis as typeof globalThis & {
      __TEAGRAM_ACTIVE_SERVER_ID__?: string,
      __TEAGRAM_ACTIVE_SERVER_HOST__?: string
    };
    const previousServerId = runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
    const previousServerHost = runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
    runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = `custom-${'a'.repeat(64)}`;
    runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = 'chat.example';
    const invokeApi = vi.fn();

    try {
      await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
        mode: 'invite',
        inviteSource: 'v1',
        inviteSecret: await parsePrivateUsernameInviteSecret('a'.repeat(64)),
        inviteHost: 'other.example',
        displayName: 'Alice Example',
        password: 'StrongPassword123',
        updatePasswordSettings: vi.fn()
      })).resolves.toEqual({kind: 'inviteHostMismatch', host: 'other.example'});

      expect(invokeApi).not.toHaveBeenCalled();
    } finally {
      if(previousServerId === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = previousServerId;
      if(previousServerHost === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = previousServerHost;
    }
  });

  it('does not trust a captured host when the submitted v1 fragment is hostless', async() => {
    const runtime = globalThis as typeof globalThis & {
      __TEAGRAM_ACTIVE_SERVER_ID__?: string,
      __TEAGRAM_ACTIVE_SERVER_HOST__?: string
    };
    const previousServerId = runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
    const previousServerHost = runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
    runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = `custom-${'a'.repeat(64)}`;
    runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = 'chat.example';
    const inviteSecret = encodeFragmentLink({type: 5, secret: new Uint8Array(32)});
    const invokeApi = vi.fn();

    try {
      await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
        mode: 'invite',
        inviteSource: 'v1',
        inviteSecret,
        inviteHost: 'chat.example',
        displayName: 'Alice Example',
        password: 'StrongPassword123',
        updatePasswordSettings: vi.fn()
      })).resolves.toEqual({kind: 'invalidInvite'});

      expect(invokeApi).not.toHaveBeenCalled();
    } finally {
      if(previousServerId === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = previousServerId;
      if(previousServerHost === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = previousServerHost;
    }
  });

  it('does not authorize an account when the server rejects the password verifier', async() => {
    const user = {_: 'user', id: 44};
    const invokeApi = vi.fn()
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockResolvedValueOnce({_: 'auth.authorization', user});
    const updatePasswordSettings = vi.fn().mockRejectedValue({type: 'NEW_PASSWORD_BAD'});

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, undefined, {
      mode: 'open',
      displayName: 'Alice Example',
      password: 'weak',
      updatePasswordSettings
    })).resolves.toEqual({kind: 'passwordSetupError', user, errorType: 'NEW_PASSWORD_BAD'});
  });

  it.each(['PHONE_NUMBER_INVALID', 'INPUT_REQUEST_INVALID', 'PASSWORD_HASH_INVALID'])(
    'turns %s into the generic credential failure', async(type) => {
      const invokeApi = vi.fn()
      .mockResolvedValueOnce(SENT_CODE)
      .mockRejectedValueOnce({type});

      await expect(authenticatePrivateUsername(USERNAME, invokeApi)).resolves.toEqual({kind: 'invalidCredentials'});
      expect(invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode', 'auth.signIn']);
    }
  );

  it('stops on a network failure without retrying or switching authentication flow', async() => {
    const invokeApi = vi.fn().mockRejectedValue(new Error('offline'));
    const consoleError = vi.spyOn(console, 'error');

    await expect(authenticatePrivateUsername(USERNAME, invokeApi)).resolves.toEqual({kind: 'error'});
    expect(invokeApi).toHaveBeenCalledOnce();
    expect(invokeApi.mock.calls[0][0]).toBe('auth.sendCode');
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('does not send sign-in after the card is cancelled while send-code is pending', async() => {
    let cancelled = false;
    const invokeApi = vi.fn((..._args: any[]) => {
      cancelled = true;
      return Promise.resolve(SENT_CODE);
    });

    await expect(authenticatePrivateUsername(USERNAME, invokeApi, () => cancelled)).resolves.toEqual({kind: 'cancelled'});
    expect(invokeApi).toHaveBeenCalledOnce();
    expect(invokeApi.mock.calls[0][0]).toBe('auth.sendCode');
  });

  it('recognizes password hash failures for the username flow error state', () => {
    expect(isPrivateUsernameCredentialError({type: 'PASSWORD_HASH_INVALID'})).toBe(true);
    expect(isPrivateUsernameCredentialError({type: 'SESSION_PASSWORD_NEEDED'})).toBe(false);
    expect(isPrivateUsernameCredentialError({type: 'NETWORK_ERROR'})).toBe(false);
  });
});
