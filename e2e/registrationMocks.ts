import type {Page, TestInfo} from '@playwright/test';

export const TEST_TURNSTILE_SITE_KEY = '1x00000000000000000000AA';

export async function seedPriorAccountUserId(page: Page, userId: number) {
  await page.addInitScript((staleUserId) => {
    const originalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      originalSetItem.call(this, key, value);
      if(key === 'teagram.active-server-id.v1' && /^custom-[0-9a-f]{64}$/.test(value) &&
        !this.getItem('__seeded-prior-account-user-id')) {
        originalSetItem.call(this, `teagram-${value}:account1`, JSON.stringify({userId: staleUserId}));
        originalSetItem.call(this, '__seeded-prior-account-user-id', 'true');
      }
    };
  }, userId);
}

export async function setupRegistrationMocks(
  page: Page,
  testInfo: TestInfo,
  mode: 'open' | 'invite',
  requireTurnstile = false,
  failFirstTurnstileScript = false,
  requireSignInTurnstile = false,
  requirePasswordTurnstile = false,
  termsText?: string,
  overrides: {
    includeUsernamePolicy?: boolean,
    signUpError?: string,
    displayNameMaxLength?: number,
    takenUsername?: string,
    delayAuthResponse?: boolean,
    appConfigDelayMs?: number,
    deferAppConfig?: boolean,
    reservedUsername?: string,
    userInvitesEnabled?: boolean,
    inviteLink?: string,
    signInAsExistingUser?: boolean,
    registrationMode?: 'open' | 'invite' | 'closed',
    initialInvites?: any[],
    inviteQuota?: number,
    inviteWeeklyCount?: number,
    inviteNextAvailableAt?: number,
    listInvitesError?: string,
    inviteListDelay?: number,
    createInviteError?: string,
    createInviteDelay?: number,
    revokeInviteError?: string,
    failSignedInInviteLookup?: boolean,
    passwordNeeded?: boolean,
    checkError?: string,
    sendCodeError?: string,
    allowedRequestOrigins?: string[],
    allowedWebSocketEndpoints?: string[]
  } = {}
) {
  const appOrigin = new URL(testInfo.project.use.baseURL as string).origin;
  let turnstileScriptAttempts = 0;

  await page.context().route('**/*', async(route) => {
    const url = new URL(route.request().url());
    if(url.origin === appOrigin || overrides.allowedRequestOrigins?.includes(url.origin)) {
      await route.continue();
    } else if((requireTurnstile || requireSignInTurnstile || requirePasswordTurnstile) && url.hostname === 'challenges.cloudflare.com') {
      turnstileScriptAttempts++;
      await new Promise((resolve) => setTimeout(resolve, 500));
      if(failFirstTurnstileScript && turnstileScriptAttempts === 1) {
        await route.abort();
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: `
          let turnstileTokenCount = 0;
          window.turnstile = {
            render(container, callbacks) {
              window.__turnstileCallbacks = callbacks;
              const complete = document.createElement('button');
              complete.type = 'button';
              complete.textContent = 'Complete security check';
              complete.onclick = () => callbacks.callback(turnstileTokenCount++ ? 'synthetic-turnstile-token' : 'rejected-turnstile-token');
              const expire = document.createElement('button');
              expire.type = 'button';
              expire.textContent = 'Expire security check';
              expire.onclick = () => callbacks['expired-callback']();
              const close = document.createElement('button');
              close.type = 'button';
              close.textContent = 'Close security check';
              close.onclick = () => callbacks['error-callback']();
              container.append(complete, expire, close);
              return 'test-widget';
            },
            reset() {},
            remove() {}
          };
        `
      });
    } else {
      await route.abort();
    }
  });
  await page.context().routeWebSocket(/.*/, (socket) => {
    const url = new URL(socket.url());
    const origin = url.protocol === 'ws:' ? `http://${url.host}` : `https://${url.host}`;
    if((origin === appOrigin && url.pathname === '/') || overrides.allowedWebSocketEndpoints?.includes(url.href)) {
      socket.connectToServer();
    } else {
      socket.close();
    }
  });
  await page.context().addInitScript((options) => {
    Object.defineProperty(window, 'apiManagerProxy', {
      configurable: true,
      set(proxy: any) {
        delete (window as any).apiManagerProxy;
        (window as any).apiManagerProxy = proxy;
        const invoke = proxy.invoke.bind(proxy);
        const hasSomeonePremium = proxy.hasSomeonePremium?.bind(proxy);
        if(options.failSignedInInviteLookup && hasSomeonePremium) {
          proxy.hasSomeonePremium = () => new URL(location.href).searchParams.has('fail-invite-lookup') ?
            Promise.reject(new Error('Invite capacity lookup failed')) :
            hasSomeonePremium();
        }
        const calls: Array<{method: string, params?: Record<string, unknown>}> =
          ((window as any).__registrationCalls = []);
        (window as any).__registrationMockOptions = options;
        const user = {_ : 'user', id: 4242, first_name: 'CI Registration'};
        let createdInvite: any;

        proxy.invoke = (type: string, payload: any, ...args: any[]) => {
          if(type === 'manager' && payload?.name === 'appAccountManager') {
            calls.push({method: `appAccountManager.${payload.method}`, params: payload.args?.[0]});
            if(payload.method === 'createUserInvite') {
              if(options.createInviteError) return Promise.reject({type: options.createInviteError});
              createdInvite = {
                _: 'teagram.userInvite',
                id: '9001',
                state: 'pending',
                created_at: Math.floor(Date.now() / 1000),
                expires_at: Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60
              };
              (window as any).__inviteLinkForTest = options.inviteLink;
              const response = {
                _: 'teagram.userInviteLink',
                id: createdInvite.id,
                link: options.inviteLink,
                expires_at: createdInvite.expires_at
              };
              return options.createInviteDelay ? new Promise((resolve) => window.setTimeout(() => resolve(response), options.createInviteDelay)) : Promise.resolve(response);
            }
            if(payload.method === 'listUserInvites') {
              if(options.listInvitesError) return Promise.reject({type: options.listInvitesError});
              const response = {
                _: 'teagram.userInvites',
                invites: options.initialInvites || (createdInvite ? [createdInvite] : []),
                quota: options.inviteQuota ?? 2,
                weekly_count: options.inviteWeeklyCount ?? (createdInvite ? 1 : 0),
                next_available_at: options.inviteNextAvailableAt,
                flags: 0
              };
              return options.inviteListDelay ? new Promise((resolve) => window.setTimeout(() => resolve(response), options.inviteListDelay)) : Promise.resolve(response);
            }
            if(payload.method === 'revokeUserInvite') {
              if(options.revokeInviteError) return Promise.reject({type: options.revokeInviteError});
              if(createdInvite && String(payload.args?.[0]) === String(createdInvite.id)) createdInvite.state = 'revoked';
              return Promise.resolve(true);
            }
          }

          if(type === 'manager' && payload?.name === 'apiManager') {
            if(payload.method === 'getAppConfig') {
              const config = {
                registration_mode: options.registrationMode,
                ...(options.userInvitesEnabled ? {user_invites_enabled: true, user_invite_quota: 2} : {}),
                ...(options.includeUsernamePolicy === false ? {} : {
                  username_min_length: 2,
                  username_max_length: 32,
                  username_pattern: '^[a-zA-Z][a-zA-Z0-9_]{1,31}$'
                }),
                display_name_max_length: options.displayNameMaxLength ?? 64,
                ...(options.requireSignInTurnstile || options.requirePasswordTurnstile ? {turnstile: {site_key: options.turnstileSiteKey}} : {})
              };
              calls.push({method: 'help.getAppConfig', params: config});
              if(options.userInvitesEnabled) {
                Promise.resolve(invoke('manager', {
                  name: 'appStateManager',
                  method: 'pushToState',
                  args: ['appConfig', config]
                })).catch(() => {});
              }
              if(options.deferAppConfig) {
                return new Promise((resolve) => {
                  (window as any).__resolveAppConfigForTest = () => {
                    delete (window as any).__resolveAppConfigForTest;
                    resolve(config);
                  };
                });
              }
              return options.appConfigDelayMs ?
                new Promise((resolve) => window.setTimeout(() => resolve(config), options.appConfigDelayMs)) :
                Promise.resolve(config);
            }

            if(payload.method === 'invokeApi') {
              const [method, params] = payload.args;
              calls.push({method, params});
              switch(method) {
                case 'teagram.createUserInvite': {
                  if(options.createInviteError) return Promise.reject({type: options.createInviteError});
                  createdInvite = {
                    _: 'teagram.userInvite',
                    id: '9001',
                    state: 'pending',
                    created_at: Math.floor(Date.now() / 1000),
                    expires_at: Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60
                  };
                  (window as any).__inviteLinkForTest = options.inviteLink;
                  const response = {
                    _: 'teagram.userInviteLink',
                    id: createdInvite.id,
                    link: options.inviteLink,
                    expires_at: createdInvite.expires_at
                  };
                  return options.createInviteDelay ? new Promise((resolve) => window.setTimeout(() => resolve(response), options.createInviteDelay)) : Promise.resolve(response);
                }
                case 'teagram.listUserInvites':
                  if(options.listInvitesError) return Promise.reject({type: options.listInvitesError});
                  {
                  const response = {
                    _: 'teagram.userInvites',
                    invites: options.initialInvites || (createdInvite ? [createdInvite] : []),
                    quota: options.inviteQuota ?? 2,
                    weekly_count: options.inviteWeeklyCount ?? (createdInvite ? 1 : 0),
                    next_available_at: options.inviteNextAvailableAt,
                    flags: 0
                  };
                  return options.inviteListDelay ? new Promise((resolve) => window.setTimeout(() => resolve(response), options.inviteListDelay)) : Promise.resolve(response);
                  }
                case 'teagram.revokeUserInvite':
                  if(options.revokeInviteError) return Promise.reject({type: options.revokeInviteError});
                  if(createdInvite && String(params?.id) === String(createdInvite.id)) createdInvite.state = 'revoked';
                  return Promise.resolve(true);
                case 'auth.sendCode':
                  if(options.sendCodeError) return Promise.reject({type: options.sendCodeError});
                  if(options.delayAuthResponse) {
                    return new Promise((resolve) => window.setTimeout(() => resolve({
                      _: 'auth.sentCode',
                      phone_code_hash: 'mock-registration-code-hash',
                      type: {_ : 'auth.sentCodeTypeApp', length: 5},
                      timeout: 60
                    }), 400));
                  }
                  if(options.requireSignInTurnstile) {
                    return Promise.reject({type: `RECAPTCHA_CHECK_signin__${options.turnstileSiteKey}`});
                  }
                  return Promise.resolve({
                    _: 'auth.sentCode',
                    phone_code_hash: 'mock-registration-code-hash',
                    type: {_ : 'auth.sentCodeTypeApp', length: 5},
                    timeout: 60
                  });
                case 'auth.signIn':
                  if(options.signInAsExistingUser && new URL(location.href).searchParams.get('account') !== '2') return Promise.resolve({_ : 'auth.authorization', user});
                  if(options.requireSignInTurnstile) return Promise.resolve({_ : 'auth.authorization', user});
                  if(options.requirePasswordTurnstile || options.passwordNeeded) return Promise.reject({type: 'SESSION_PASSWORD_NEEDED'});
                  return Promise.resolve({_ : 'auth.authorizationSignUpRequired', terms_of_service: options.termsText ? {
                    _: 'help.termsOfService',
                    id: {_ : 'dataJSON', data: '{"terms":"registration"}'},
                    text: options.termsText,
                    entities: [],
                    pFlags: {popup: true}
                  } : {}});
                case 'auth.checkPassword':
                  if(options.requirePasswordTurnstile) return Promise.reject({type: `RECAPTCHA_CHECK_signin__${options.turnstileSiteKey}`});
                  if(options.checkError) return Promise.reject({type: options.checkError});
                  return Promise.reject({type: 'PASSWORD_HASH_INVALID'});
                case 'auth.signUp':
                  if(options.signUpError) return Promise.reject({type: options.signUpError});
                  if(options.requireTurnstile) {
                    return Promise.reject({type: `RECAPTCHA_CHECK_signup__${options.turnstileSiteKey}`});
                  }
                  if(options.reservedUsername === params?.phone_number) return Promise.reject({type: 'USERNAME_INVALID'});
                  if(options.takenUsername === params?.phone_number) return Promise.reject({type: 'USERNAME_OCCUPIED'});
                  return Promise.resolve({_ : 'auth.authorization', user});
                case 'help.getNearestDc':
                  return Promise.resolve({_ : 'nearestDc', country: 'US', this_dc: 1, nearest_dc: 1});
                case 'invokeWithReCaptcha':
                  if(params?.query?._ === 'auth.checkPassword') {
                    if(params.token === 'rejected-turnstile-token') {
                      return Promise.reject({type: `RECAPTCHA_CHECK_signin__${options.turnstileSiteKey}`});
                    }
                    return Promise.resolve({_ : 'auth.authorization', user});
                  }
                  if(params?.query?._ === 'auth.sendCode') {
                    if(params.token === 'rejected-turnstile-token') {
                      return Promise.reject({type: `RECAPTCHA_CHECK_signin__${options.turnstileSiteKey}`});
                    }
                    return Promise.resolve({
                      _: 'auth.sentCode',
                      phone_code_hash: 'mock-registration-code-hash',
                      type: {_ : 'auth.sentCodeTypeApp', length: 5},
                      timeout: 60
                    });
                  }
                  if(calls.filter((call) => call.method === 'invokeWithReCaptcha').length === 1) {
                    return new Promise((_resolve, reject) => {
                      window.setTimeout(() => reject({type: `RECAPTCHA_CHECK_signup__${options.turnstileSiteKey}`}), 800);
                    });
                  }
                  return Promise.resolve({_ : 'auth.authorization', user});
              }
            }

            if(payload.method === 'setUser') {
              calls.push({method: 'apiManager.setUser'});
              return invoke(type, payload, ...args);
            }
          }

          if(type === 'manager' && payload?.name === 'passwordManager' && payload.method === 'updateSettings') {
            calls.push({method: 'account.updatePasswordSettings', params: payload.args[0]});
            return Promise.resolve(true);
          }

          if(type === 'manager' && payload?.name === 'passwordManager' && payload.method === 'getState') {
            return Promise.resolve({hint: ''});
          }

          if(type === 'manager' && payload?.name === 'passwordManager' && payload.method === 'getInputCheckPassword') {
            return Promise.resolve({_ : 'inputCheckPasswordSRP', srp_id: '1', A: new Uint8Array([1]), M1: new Uint8Array([2])});
          }

          return invoke(type, payload, ...args);
        };
      }
    });
  }, {registrationMode: mode, requireTurnstile, requireSignInTurnstile, requirePasswordTurnstile, termsText, turnstileSiteKey: TEST_TURNSTILE_SITE_KEY, ...overrides});
}

export async function captureState(page: Page, testInfo: TestInfo, name: string) {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({path, fullPage: true, animations: 'disabled', scale: 'css'});
  await testInfo.attach(name, {path, contentType: 'image/png'});
}
