import type {AuthCheckPassword, AuthSendCode, AuthSignIn, AuthSignUp, HelpTermsOfService, InvokeWithReCaptcha, User} from '@layer';
import App from '@config/app';
import type {MTAppConfig} from '@/appConfig';
import {getActiveServerHost, getRuntimeServerId} from '@config/serverContext';
import {opensHostlessInvite} from '@config/serverHost';
import {isPrivateUsernameCredentialError} from '@/pages/privateUsernameLoginState';
import {getTurnstileSiteKey, invokeSignUpWithTurnstile, invokeTurnstileProtected} from '@/pages/turnstileSignup';
import type {RequestTurnstileChallenge, TurnstileAction} from '@/pages/turnstileSignup';
import {isUsernameValid} from '@lib/richTextProcessor/validators';
import {isV1PrivateUsernameInvite, parsePrivateUsernameInvite, parsePrivateUsernameInviteSecret} from '@/pages/privateUsernameInviteParse';
import type {InviteSecret} from '@lib/fragmentLink';

export {isPrivateUsernameCredentialError} from '@/pages/privateUsernameLoginState';
export {
  isV1PrivateUsernameInvite,
  parsePrivateUsernameInvite,
  parsePrivateUsernameInviteFragment,
  parsePrivateUsernameInviteSecret
} from '@/pages/privateUsernameInviteParse';

export type PrivateUsernameAuthResult =
  | {kind: 'invalidInput'}
  | {kind: 'invalidCredentials'}
  | {kind: 'usernameTaken'}
  | {kind: 'invalidUsername'}
  | {kind: 'invalidDisplayName'}
  | {kind: 'invalidInvite'}
  | {kind: 'inviteHostMismatch', host: string}
  | {kind: 'registrationClosed'}
  | {kind: 'termsDeclined'}
  | {kind: 'termsAcceptanceError', errorType?: string}
  | {kind: 'passwordSetupError', user: User, errorType?: string}
  | {kind: 'password'}
  | {kind: 'authorized', user: User}
  | {kind: 'cancelled'}
  | {kind: 'error', errorType?: string, authKeyRecoveryFailed?: true};

export type PrivateUsernameRegistrationMode = 'closed' | 'invite' | 'open';

type PrivateUsernameRegistrationOptions = {
  displayName: string,
  password: string,
  inviteSecret?: string,
  inviteHost?: string,
  updatePasswordSettings: (password: string) => Promise<unknown>,
  requestTermsAcceptance?: (terms: HelpTermsOfService) => Promise<boolean>,
  onAuthorization?: (user: User, isNewAccount: boolean) => Promise<void>,
  checkPassword?: (password: string) => Promise<User | false | undefined>
};

export type PrivateUsernameRegistration =
  | (PrivateUsernameRegistrationOptions & {mode: 'invite', inviteSource: 'legacy' | 'v1'})
  | (PrivateUsernameRegistrationOptions & {mode: 'closed' | 'open'});

export type PrivateUsernameRegistrationError = 'usernameTaken' | 'invalidUsername' | 'invalidDisplayName' | 'invalidInvite' | 'registrationClosed' | 'error';

type PrivateAuthSignIn = Omit<AuthSignIn, 'phone_code'> & {phone_code: InviteSecret | ''};

type InvokeAuthApi = (
  method: 'auth.sendCode' | 'auth.signIn' | 'auth.checkPassword' | 'auth.signUp' | 'invokeWithReCaptcha',
  params: AuthSendCode | PrivateAuthSignIn | AuthCheckPassword | AuthSignUp | InvokeWithReCaptcha,
  options?: {ignoreErrors?: true, authKeyRecovery?: true}
) => Promise<unknown>;

export type RecoverPrivateUsernameAuthKey = (error: unknown, shouldRecover: boolean) => Promise<boolean>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function getErrorType(error: unknown): unknown {
  return isRecord(error) ? error.type : undefined;
}

/** A rate limit the sign-in card may name. Only these two types pass through on the sign-in path. */
export function isPrivateUsernameRateLimitError(errorType: unknown): boolean {
  return errorType === 'AUTH_KEY_RATE_LIMIT' || (typeof errorType === 'string' && /^FLOOD_WAIT_[1-9]\d*$/.test(errorType));
}

function getAuthErrorResult(error: unknown, includeType: boolean, authKeyRecoveryFailed = false): PrivateUsernameAuthResult {
  if(authKeyRecoveryFailed) return {kind: 'error', authKeyRecoveryFailed: true};
  const errorType = getErrorType(error);
  const shouldIncludeType = includeType || errorType === 'AUTH_KEY_UNKNOWN' || isPrivateUsernameRateLimitError(errorType);
  return shouldIncludeType && typeof errorType === 'string' ? {kind: 'error', errorType} : {kind: 'error'};
}

function wasCancelled(error: unknown, isCancelled: () => boolean) {
  return isCancelled() || (isRecord(error) && (error.type === 'GUEST_CANCELLED' || error.name === 'AbortError' ||
    error.message === 'Turnstile challenge cancelled'));
}

export function isPrivateUsername(username: string, appConfig?: Partial<MTAppConfig>): boolean {
  return isUsernameValid(username, appConfig);
}

export function getPrivateUsernameRegistrationError(error: unknown): PrivateUsernameRegistrationError {
  switch(getErrorType(error)) {
    case 'USERNAME_OCCUPIED':
      return 'usernameTaken';
    case 'USERNAME_INVALID':
      return 'invalidUsername';
    case 'FIRSTNAME_INVALID':
    case 'LASTNAME_INVALID':
      return 'invalidDisplayName';
    case 'INVITE_HASH_INVALID':
      return 'invalidInvite';
    case 'INPUT_REQUEST_INVALID':
      return 'registrationClosed';
    default:
      return 'error';
  }
}

export async function authenticatePrivateUsername(
  username: string,
  invokeApi: InvokeAuthApi,
  isCancelled: () => boolean = () => false,
  registration?: PrivateUsernameRegistration,
  requestTurnstile?: RequestTurnstileChallenge,
  turnstileSiteKey?: string,
  recoverAuthKey?: RecoverPrivateUsernameAuthKey,
  appConfig?: MTAppConfig
): Promise<PrivateUsernameAuthResult> {
  if(!isPrivateUsername(username, appConfig)) return {kind: 'invalidInput'};
  if(registration && registration.mode !== 'closed' && !registration.displayName.trim()) return {kind: 'invalidInput'};
  if(registration && registration.mode !== 'closed' && !registration.password) return {kind: 'invalidInput'};
  const parsedInvite = registration?.mode === 'invite' ? await parsePrivateUsernameInvite(registration.inviteSecret || '') : undefined;
  if(registration?.mode === 'invite' && !parsedInvite) return {kind: 'invalidInput'};
  // taken back while the invite was read: no human check is asked for and nothing is sent
  if(isCancelled()) return {kind: 'cancelled'};
  if(registration?.mode === 'invite' && (registration.inviteSource === 'v1' || parsedInvite?.host)) {
    const inviteIsFragment = isV1PrivateUsernameInvite(registration.inviteSecret || '');
    const inviteHost = inviteIsFragment ? parsedInvite?.host : registration.inviteHost || parsedInvite?.host;
    if(inviteHost && inviteHost !== getActiveServerHost()) {
      return {kind: 'inviteHostMismatch', host: inviteHost};
    }
    if(!inviteHost && getRuntimeServerId() !== 'default' && !opensHostlessInvite(inviteHost, getActiveServerHost())) {
      return {kind: 'invalidInvite'};
    }
  }
  const inviteSecret = parsedInvite?.secret;

  let didRecoverAuthKey = false;
  let authKeyRecoveryFailed = false;
  const invokeAuthApi = async(
    method: Parameters<InvokeAuthApi>[0],
    params: Parameters<InvokeAuthApi>[1],
    options?: Parameters<InvokeAuthApi>[2]
  ) => {
    const requestOptions: Parameters<InvokeAuthApi>[2] = recoverAuthKey ? {...options, authKeyRecovery: true as const} : options;
    const invoke = () => requestOptions ? invokeApi(method, params, requestOptions) : invokeApi(method, params);

    try {
      return await invoke();
    } catch(error) {
      if(getErrorType(error) !== 'AUTH_KEY_UNKNOWN' || !recoverAuthKey) throw error;

      const shouldRecover = !didRecoverAuthKey && !wasCancelled(error, isCancelled);
      if(shouldRecover) didRecoverAuthKey = true;
      let recovered: boolean;
      try {
        recovered = await recoverAuthKey(error, shouldRecover);
      } catch(recoveryError) {
        authKeyRecoveryFailed = true;
        throw recoveryError;
      }
      if(!shouldRecover || !recovered || isCancelled()) throw error;

      try {
        return await invoke();
      } catch(retryError) {
        if(getErrorType(retryError) === 'AUTH_KEY_UNKNOWN') {
          try {
            await recoverAuthKey(retryError, false);
          } catch(recoveryError) {
            authKeyRecoveryFailed = true;
            throw recoveryError;
          }
        }
        throw retryError;
      }
    }
  };

  let sentCode: unknown;
  const sendCodeAction: TurnstileAction = registration && registration.mode !== 'closed' ? 'signup' : 'signin';
  const signupActionCanBeChallenged = sendCodeAction === 'signup' && !!requestTurnstile;
  let signupChallengeBoundToCode = signupActionCanBeChallenged && !!turnstileSiteKey;
  const sendCodeParams: AuthSendCode = {
    phone_number: username,
    api_id: App.id,
    api_hash: App.hash,
    settings: {
      _: 'codeSettings',
      pFlags: {}
    }
  };
  const invokeSendCode = (action: TurnstileAction, siteKey?: string) => invokeTurnstileProtected(
    invokeAuthApi,
    'auth.sendCode',
    sendCodeParams,
    action,
    requestTurnstile,
    siteKey,
    action === 'signup' ? ['signup', 'signin'] : undefined
  );
  const invokeSignIn = (phoneCodeHash: string) => invokeAuthApi('auth.signIn', {
    phone_number: username,
    phone_code_hash: phoneCodeHash,
    phone_code: registration?.mode === 'invite' ? inviteSecret : ''
  }, {ignoreErrors: true});
  try {
    sentCode = await invokeSendCode(sendCodeAction, turnstileSiteKey);
  } catch(error) {
    if(wasCancelled(error, isCancelled)) return {kind: 'cancelled'};
    if(authKeyRecoveryFailed) return getAuthErrorResult(error, !!registration, true);
    const errorKind = getPrivateUsernameRegistrationError(error);
    if(errorKind === 'usernameTaken' || errorKind === 'invalidUsername') return {kind: errorKind};
    return isPrivateUsernameCredentialError(error) ? {kind: 'invalidCredentials'} : getAuthErrorResult(error, !!registration, authKeyRecoveryFailed);
  }

  if(isCancelled()) return {kind: 'cancelled'};
  if(!isRecord(sentCode)) return {kind: 'error'};
  if(sentCode._ === 'auth.authorizationSignUpRequired') return {kind: 'invalidCredentials'};
  if(sentCode._ !== 'auth.sentCode' || typeof sentCode.phone_code_hash !== 'string' || !sentCode.phone_code_hash) {
    return {kind: 'error'};
  }

  let phoneCodeHash = sentCode.phone_code_hash;
  let authorization: unknown;
  try {
    authorization = await invokeSignIn(phoneCodeHash);
  } catch(error) {
    let signInError = error;
    let retrySucceeded = false;
    if(!wasCancelled(error, isCancelled) && signupActionCanBeChallenged && getTurnstileSiteKey(error, 'signin')) {
      try {
        const signinSentCode: unknown = await invokeSendCode('signin');
        if(isCancelled()) return {kind: 'cancelled'};
        if(!isRecord(signinSentCode)) return {kind: 'error'};
        if(signinSentCode._ === 'auth.authorizationSignUpRequired') return {kind: 'invalidCredentials'};
        if(signinSentCode._ !== 'auth.sentCode' || typeof signinSentCode.phone_code_hash !== 'string' ||
            !signinSentCode.phone_code_hash) return {kind: 'error'};
        phoneCodeHash = signinSentCode.phone_code_hash;
        signupChallengeBoundToCode = false;
        authorization = await invokeSignIn(phoneCodeHash);
        retrySucceeded = true;
      } catch(retryError) {
        signInError = retryError;
      }
    }
    if(!retrySucceeded) {
      if(wasCancelled(signInError, isCancelled)) return {kind: 'cancelled'};
      if(authKeyRecoveryFailed) return getAuthErrorResult(signInError, !!registration, true);
      const errorKind = getPrivateUsernameRegistrationError(signInError);
      if(errorKind === 'usernameTaken' || errorKind === 'invalidUsername') return {kind: errorKind};
      if(getErrorType(signInError) === 'SESSION_PASSWORD_NEEDED') {
        if(registration?.checkPassword) {
          try {
            const user = await registration.checkPassword(registration.password);
            if(!user) return {kind: 'usernameTaken'};
            if(isCancelled()) return {kind: 'cancelled'};
            await registration.onAuthorization?.(user, false);
            return {kind: 'authorized', user};
          } catch(checkError) {
            if(getErrorType(checkError) === 'GUEST_CONTEXT_CHANGED') return getAuthErrorResult(checkError, true);
            if(wasCancelled(checkError, isCancelled)) return {kind: 'cancelled'};
            return getAuthErrorResult(checkError, true);
          }
        }
        return registration ? {kind: 'usernameTaken'} : {kind: 'password'};
      }
      return isPrivateUsernameCredentialError(signInError) ? {kind: 'invalidCredentials'} : getAuthErrorResult(signInError, !!registration, authKeyRecoveryFailed);
    }
  }

  if(isCancelled()) return {kind: 'cancelled'};
  if(!isRecord(authorization)) return {kind: 'error'};
  if(authorization._ === 'auth.authorizationSignUpRequired') {
    if(!registration || registration.mode === 'closed') return {kind: 'invalidCredentials'};

    const terms = authorization.terms_of_service;
    if(isRecord(terms) && typeof terms.text === 'string' && terms.text.trim()) {
      if(!registration.requestTermsAcceptance) return {kind: 'termsDeclined'};
      let accepted: boolean;
      try {
        accepted = await registration.requestTermsAcceptance(terms as unknown as HelpTermsOfService);
      } catch(error) {
        if(wasCancelled(error, isCancelled)) return {kind: 'cancelled'};
        const errorType = getErrorType(error);
        return typeof errorType === 'string' ? {kind: 'termsAcceptanceError', errorType} : {kind: 'termsAcceptanceError'};
      }
      if(isCancelled()) return {kind: 'cancelled'};
      if(!accepted) return {kind: 'termsDeclined'};
    }

    let signUpResponse: unknown;
    try {
      const params: AuthSignUp = {
        phone_number: username,
        phone_code_hash: phoneCodeHash,
        first_name: registration.displayName.trim(),
        last_name: ''
      };
      signUpResponse = await invokeSignUpWithTurnstile(
        (method, request) => invokeAuthApi(method, request),
        params,
        requestTurnstile,
        signupChallengeBoundToCode ? undefined : turnstileSiteKey
      );
    } catch(error) {
      if(wasCancelled(error, isCancelled)) return {kind: 'cancelled'};
      if(authKeyRecoveryFailed) return getAuthErrorResult(error, true, true);
      const errorKind = getPrivateUsernameRegistrationError(error);
      return errorKind === 'error' ? getAuthErrorResult(error, true) : {kind: errorKind};
    }

    if(!isRecord(signUpResponse) || signUpResponse._ !== 'auth.authorization' || !isRecord(signUpResponse.user)) {
      return {kind: 'error'};
    }

    const user = signUpResponse.user as User;
    try {
      await registration.onAuthorization?.(user, true);
    } catch(error) {
      if(getErrorType(error) === 'GUEST_CONTEXT_CHANGED') return getAuthErrorResult(error, true);
      if(wasCancelled(error, isCancelled)) return {kind: 'cancelled'};
      return getAuthErrorResult(error, true);
    }

    if(isCancelled()) return {kind: 'cancelled'};
    let passwordSettingsSaved: unknown;
    try {
      passwordSettingsSaved = await registration.updatePasswordSettings(registration.password);
    } catch(error) {
      if(wasCancelled(error, isCancelled)) return {kind: 'cancelled'};
      const errorKind = getPrivateUsernameRegistrationError(error);
      const errorType = getErrorType(error);
      return typeof errorType === 'string' ? {kind: 'passwordSetupError', user, errorType} : {kind: 'passwordSetupError', user};
    }

    if(isCancelled()) return {kind: 'cancelled'};
    if(passwordSettingsSaved === false) return {kind: 'passwordSetupError', user};
    return {kind: 'authorized', user};
  }

  if(authorization._ !== 'auth.authorization' || !isRecord(authorization.user)) return {kind: 'error'};
  if(registration) return {kind: 'usernameTaken'};

  return {kind: 'authorized', user: authorization.user as User};
}
