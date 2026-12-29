import {createSignal, JSX, onCleanup, onMount, Show} from 'solid-js';

import Button from '@components/buttonTsx';
import PasswordInputField from '@components/passwordInputField';
import PasswordMonkey from '@components/monkeys/password';
import MediaHeader from '@components/mediaHeader';
import {toastNew} from '@components/toast';
import {getActiveServerHost} from '@config/serverContext';
import anchorCallback from '@helpers/dom/anchorCallback';
import cancelEvent from '@helpers/dom/cancelEvent';
import focusWhenSettled from '@helpers/dom/focusWhenSettled';
import htmlToSpan from '@helpers/dom/htmlToSpan';
import replaceContent from '@helpers/dom/replaceContent';
import mediaSizes from '@helpers/mediaSizes';
import {AccountPassword} from '@layer';
import {LangPackKey, i18n} from '@lib/langPack';
import {logger} from '@lib/logger';
import wrapEmojiText from '@lib/richTextProcessor/wrapEmojiText';
import {loadFragmentLinks} from '@helpers/loadFragmentLinks';

import AuthCard from '@/pages/AuthCard';
import {CardSpec, useAuthFlow} from '@/pages/authFlow';
import showPasswordRecoveryUnavailable from '@/pages/showPasswordRecoveryUnavailable';
import TurnstileChallenge, {useTurnstileChallenge} from '@/pages/TurnstileChallenge';
import {invokeTurnstileProtected} from '@/pages/turnstileSignup';
import {RefusedServerLinkLine, useRefusedServerLink} from '@/pages/refusedServerLinkLine';
import {takePrivateUsernameV1InviteForPassword} from '@/pages/privateUsernameInvitePasswordHandoff';
import {
  clearPrivateUsernameLogin,
  isPrivateUsernameCredentialError,
  isPrivateUsernameLogin
} from '@/pages/privateUsernameLoginState';
import styles from '@/pages/authFlow.module.scss';

if(import.meta.hot) import.meta.hot.accept();

type Spec = Extract<CardSpec, {name: 'password'}>;

const TEST = false;
const log = logger('PrivatePasswordCard');

/**
 * The button label for a failed password check. Only a wrong password reads as
 * "INCORRECT PASSWORD"; a rate limit or any other failure gets its own text.
 */
function passwordErrorKey(err: any): LangPackKey {
  const type = typeof err?.type === 'string' ? err.type : '';
  if(type === 'PASSWORD_HASH_INVALID') return 'PASSWORD_HASH_INVALID';
  if(type.startsWith('FLOOD_WAIT_')) return 'PasscodeLock.TooManyAttempts';
  return 'Error.AnError';
}

/**
 * Card variant of `pagePassword`. Single password input over a `PasswordMonkey`
 * animation, with a "forgot password" link that leads to `emailRecover` or
 * explains when recovery isn't available on the server.
 */
export default function PasswordCard(_props: {spec: Spec}) {
  const {managers, navigate, toIm} = useAuthFlow();
  const v1Invite = takePrivateUsernameV1InviteForPassword();
  const v1InviteSecret = v1Invite?.secret;
  const turnstile = useTurnstileChallenge();

  let monkey: PasswordMonkey | undefined;
  const monkeyContainer = document.createElement('div');
  const monkeySize = mediaSizes.isMobile ? 100 : 130;

  let getStateInterval: number | undefined;
  let state: AccountPassword;
  let resetLoading = false;
  let privateCredentialErrorLabel: HTMLDivElement | undefined;

  /* ---------- state ---------- */

  const [submitting, setSubmitting] = createSignal(false);
  const [nextKey, setNextKey] = createSignal<LangPackKey>('Login.Next');
  const [refusedLink, setRefusedLink] = useRefusedServerLink();

  /* ---------- input ---------- */

  const passwordInputField = new PasswordInputField({
    label: 'LoginPassword',
    name: 'password'
  });
  const passwordInput = passwordInputField.input as HTMLInputElement;

  /* ---------- forgot link ---------- */

  const resetLink = i18n('ForgotPassword', [
    anchorCallback(() => {
      setRefusedLink(undefined);
      if(resetLoading) return;
      resetLoading = true;

      managers.passwordManager.requestRecovery().then((res) => {
        navigate({name: 'emailRecover', payload: {email_pattern: res.email_pattern}});
      }).catch(async(err: ApiError) => {
        if(err.type === 'PASSWORD_RECOVERY_NA') {
          await showPasswordRecoveryUnavailable();
          return;
        }

        toastNew({langPackKey: 'Error.AnError'});
      }).finally(() => {
        resetLoading = false;
      });
    })
  ]);
  resetLink.classList.add(styles.forgotLink);

  /* ---------- state polling (session relevance) ---------- */

  function getState() {
    if(!getStateInterval) {
      getStateInterval = window.setInterval(getState, 10e3);
    }

    return !TEST && managers.passwordManager.getState().then((_state) => {
      state = _state;

      if(state.hint) {
        replaceContent(passwordInputField.label, htmlToSpan(wrapEmojiText(state.hint)));
      } else {
        passwordInputField.setLabel();
      }
    });
  }

  /* ---------- submit ---------- */

  function onSubmit(e?: Event) {
    if(e) cancelEvent(e);

    privateCredentialErrorLabel?.remove();
    setRefusedLink(undefined);

    if(!passwordInput.value.length) {
      passwordInput.classList.add('error');
      return;
    }

    setSubmitting(true);
    passwordInput.disabled = true;
    setNextKey('PleaseWait');

    const value = passwordInput.value;
    passwordInputField.setValueSilently('' + Math.random()); // prevent saving suggestion
    passwordInputField.setValueSilently(value);

    const check = async() => {
      await managers.apiManager.allowKeyExchange();
      return invokeTurnstileProtected<any>(
        (method, params) => managers.apiManager.invokeApi(method as any, params as any),
        'auth.checkPassword',
        () => managers.passwordManager.getInputCheckPassword(value, state).then((password) => ({password})),
        'signin',
        turnstile.request
      );
    };
    check()
    .then(async(response) => {
      switch(response._) {
        case 'auth.authorization':
          if(getStateInterval) {
            clearInterval(getStateInterval);
            getStateInterval = undefined;
          }
          await managers.apiManager.setUser(response.user);
          await toIm();
          monkey?.remove();
          if(v1InviteSecret) {
            try {
              const fragmentLinks = await loadFragmentLinks();
              if(v1Invite?.host) await fragmentLinks.handleSignedInInviteLink(v1InviteSecret, 'v1', v1Invite.host);
              else await fragmentLinks.handleSignedInInviteLink(v1InviteSecret, 'v1');
            } catch(error) {
              log.error('resuming v1 invite after password authorization failed', error);
              let restored = false;
              try {
                const fragmentLinks = await loadFragmentLinks();
                restored = v1Invite?.host ?
                  fragmentLinks.restorePrivateUsernameV1InviteSecretForRetry(v1InviteSecret, v1Invite.host) :
                  fragmentLinks.restorePrivateUsernameV1InviteSecretForRetry(v1InviteSecret);
              } catch(restoreError) {
                log.error('preserving v1 invite after password authorization failed', restoreError);
              }
              toastNew({langPackKey: restored ? 'Teagram.Invite.Retry' : 'Teagram.Invite.RetryUnavailable'});
            }
          }
          break;
        default:
          setSubmitting(false);
          passwordInput.disabled = false;
          setNextKey(response._ as LangPackKey);
          break;
      }
    }).catch((err: any) => {
      setSubmitting(false);
      passwordInput.disabled = false;
      passwordInputField.input.classList.add('error');

      if(isPrivateUsernameLogin() && isPrivateUsernameCredentialError(err)) {
        if(!privateCredentialErrorLabel) {
          privateCredentialErrorLabel = document.createElement('div');
          privateCredentialErrorLabel.classList.add(styles.errorLabel);
          privateCredentialErrorLabel.setAttribute('role', 'alert');
          privateCredentialErrorLabel.textContent = 'invalid username or password';
        }
        passwordInputField.container.after(privateCredentialErrorLabel);
        setNextKey('Login.Next');
      } else {
        setNextKey(passwordErrorKey(err));
      }
      passwordInput.select();

      getState();
    });
  }

  // a line about a link goes with the next edit or action
  passwordInput.addEventListener('input', () => setRefusedLink(undefined));

  passwordInput.addEventListener('keypress', function(this, e) {
    this.classList.remove('error');
    privateCredentialErrorLabel?.remove();
    setNextKey('Login.Next');

    if(e.key === 'Enter') {
      return onSubmit();
    }
  });

  /* ---------- lifecycle ---------- */

  let cancelFocus: (() => void) | undefined;
  onMount(() => {
    managers.appStateManager.pushToState('authState', {_: 'authStatePassword'});
    monkey = new PasswordMonkey(passwordInputField, monkeySize);
    monkeyContainer.append(monkey.container);
    monkey.load();

    getState();

    cancelFocus = focusWhenSettled(passwordInput);
  });

  onCleanup(() => {
    clearPrivateUsernameLogin();
    turnstile.cancel();
    cancelFocus?.();
    monkey?.remove();
    if(getStateInterval) {
      clearInterval(getStateInterval);
      getStateInterval = undefined;
    }
  });

  return (
    <AuthCard
      class={styles.pagePassword}
      header={
        <MediaHeader>
          <MediaHeader.Sticker element={monkeyContainer} size={monkeySize}/>
          <MediaHeader.Title>{i18n('Login.Password.Title')}</MediaHeader.Title>
          <MediaHeader.Subtitle>{i18n('Login.Password.Subtitle')}</MediaHeader.Subtitle>
        </MediaHeader>
      }
    >
      {passwordInputField.container}
      <Show when={turnstile.challenge()} keyed>
        {(challenge) => <TurnstileChallenge {...challenge}/>}
      </Show>
      <RefusedServerLinkLine link={refusedLink()} host={getActiveServerHost()}/>
      {resetLink}
      <Button
        class="btn-primary btn-color-primary"
        disabled={submitting()}
        onClick={onSubmit}
      >
        {i18n(nextKey())}
        {submitting() && (
          <svg xmlns="http://www.w3.org/2000/svg" class="preloader-circular" viewBox="25 25 50 50">
            <circle class="preloader-path" cx="50" cy="50" r="20" fill="none" stroke-miterlimit="10"/>
          </svg>
        )}
      </Button>
    </AuthCard>
  );
}
