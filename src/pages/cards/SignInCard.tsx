import {createSignal, JSX, onCleanup, onMount, Show} from 'solid-js';

import Button from '@components/buttonTsx';
import CountryInputField from '@components/countryInputField';
import LanguageChangeButton from '@components/languageChangeButton';
import PasskeyLoginButton from '@components/passkeyLoginButton';
import MediaHeader from '@components/mediaHeader';
import TelInputField from '@components/telInputField';
import App from '@config/app';
import {getServerSelectionAction} from '@config/serverSelection';
import type {ServerSelectionState} from '@config/serverSelection';
import IS_TOUCH_SUPPORTED from '@environment/touchSupport';
import cancelEvent from '@helpers/dom/cancelEvent';
import focusWhenSettled from '@helpers/dom/focusWhenSettled';
import placeCaretAtEnd from '@helpers/dom/placeCaretAtEnd';
import replaceContent from '@helpers/dom/replaceContent';
import formatDuration from '@helpers/formatDuration';
import {HelpCountry, HelpCountryCode} from '@layer';
import {getFloodWaitTime} from '@appManagers/utils/getFloodWaitTime';
import I18n, {i18n} from '@lib/langPack';
import lottieLoader from '@lib/lottie/lottieLoader';
import AccountController from '@lib/accounts/accountController';
import commonStateStorage from '@lib/commonStateStorage';
import {wrapFormattedDuration} from '@components/wrappers/wrapDuration';
import {TrueDcId} from '@types';

import AuthCard from '@/pages/AuthCard';
import AuthCardError from '@/pages/AuthCardError';
import {CardSpec, useAuthFlow} from '@/pages/authFlow';
import ServerSelectionField from '@/pages/ServerSelectionField';
import TurnstileChallenge, {useTurnstileChallenge} from '@/pages/TurnstileChallenge';
import {invokeTurnstileProtected} from '@/pages/turnstileSignup';
import {continueLogin} from '@/pages/continueLogin';
import styles from '@/pages/authFlow.module.scss';
import {preloadTrackingMonkey} from '@components/monkeys/tracking';

if(import.meta.hot) import.meta.hot.accept();

type Spec = Extract<CardSpec, {name: 'signIn'}>;

/**
 * Card variant of `pageSignIn`. Country picker + tel input → `auth.sendCode` →
 * branches to authCode (default), pageIm (rare authorization-on-send case),
 * password (passkey path). Also exposes a QR-login button and the passkey
 * button. On mount kicks off `tryAgain()` — a DC pre-warming cascade — that's
 * cancelled on unmount via a local `cancelled` flag.
 */
export default function SignInCard(_props: {spec: Spec}) {
  const {accountNumber, managers, navigate, toIm} = useAuthFlow();
  const turnstile = useTurnstileChallenge();
  const serverSelectionAction = getServerSelectionAction();
  const [serverSelectionState, setServerSelectionState] = createSignal<ServerSelectionState | undefined>(serverSelectionAction?.getState());
  const serverSelectionPending = () => !!serverSelectionAction &&
    (serverSelectionState()?.phase !== 'connected' || !!serverSelectionState()?.changing);

  let cancelled = false;

  /* ---------- state ---------- */

  const [submitting, setSubmitting] = createSignal(false);
  const [hasValidInput, setHasValidInput] = createSignal(false);
  const [nextContent, setNextContent] = createSignal<JSX.Element>(i18n('Login.Next'));
  // a whole sentence with a duration: too long for the field's floating label, so it gets a line under it
  const [floodError, setFloodError] = createSignal<JSX.Element>();

  /* ---------- inputs ---------- */

  let lastCountrySelected: HelpCountry | undefined;
  let lastCountryCodeSelected: HelpCountryCode | undefined;
  // True while we're mirroring a phone-driven country detection into the country
  // selector. In that case the phone field is the source of truth and must NOT be
  // reset to the bare '+code' (that would wipe a just-typed/pasted national number).
  let overriding = false;

  const countryInputField = new CountryInputField({
    onCountryChange: (country, code) => {
      lastCountrySelected = country;
      lastCountryCodeSelected = code;

      if(!code || overriding) return;

      telInputField.value = telInputField.lastValue = '+' + code.country_code;
      setTimeout(() => {
        telEl.focus();
        placeCaretAtEnd(telEl, true);
      }, 0);
    }
  });

  const telInputField = new TelInputField({
    onInput: (formatted) => {
      lottieLoader.loadLottieWorkers();

      const {country, code} = formatted || {};
      const countryName = country ? country.name || country.default_name : '';
      if(countryName !== countryInputField.value && (
        !lastCountrySelected ||
          !country ||
          !code || (
          lastCountrySelected !== country &&
            lastCountryCodeSelected.country_code !== code.country_code
        )
      )) {
        overriding = true;
        countryInputField.override(country, code, countryName);
        overriding = false;
      }

      setHasValidInput(!!(country || (telInputField.value.length - 1) > 1));
      setFloodError();
    }
  });

  const telEl = telInputField.input;
  function syncServerSelectionFields(state = serverSelectionAction?.getState()) {
    if(state) setServerSelectionState(state);
    const disabled = !!serverSelectionAction &&
      (state?.phase !== 'connected' || !!state.changing);
    [countryInputField.input, telEl].forEach((field) => {
      const input = field as HTMLInputElement;
      input.disabled = disabled;
      if(disabled) {
        input.setAttribute('aria-disabled', 'true');
        input.tabIndex = -1;
        input.setAttribute('aria-describedby', 'server-selection-subtitle');
      } else {
        input.removeAttribute('aria-disabled');
        input.removeAttribute('tabindex');
        input.removeAttribute('aria-describedby');
      }
      const fieldContainer = input === countryInputField.input ? countryInputField.container : telInputField.container;
      fieldContainer.classList.toggle(styles.serverSelectionDisabledField, disabled);
    });
  }

  const unsubscribeServerSelection = serverSelectionAction?.subscribe(syncServerSelectionFields);
  syncServerSelectionFields();
  if(unsubscribeServerSelection) onCleanup(unsubscribeServerSelection);

  telEl.setAttribute('role', 'textbox');
  telEl.setAttribute('aria-multiline', 'false');
  telEl.addEventListener('keypress', (e) => {
    if(!serverSelectionPending() && hasValidInput() && !submitting() && e.key === 'Enter') {
      return onSubmit();
    }
  });

  /* ---------- submit ---------- */

  function onSubmit(e?: Event) {
    if(e) cancelEvent(e);

    setSubmitting(true);
    setFloodError();
    setNextContent(
      <>
        {i18n('PleaseWait')}
        <svg xmlns="http://www.w3.org/2000/svg" class="preloader-circular" viewBox="25 25 50 50">
          <circle class="preloader-path" cx="50" cy="50" r="20" fill="none" stroke-miterlimit="10"/>
        </svg>
      </>
    );

    const phone_number = telInputField.value;
    // * the code card's sticker is fetched alongside the code itself, not when that card mounts: by
    // * then the card is already open, and the monkey turns up in it a moment later
    preloadTrackingMonkey().catch(() => {});
    invokeTurnstileProtected(
      (method, params) => managers.apiManager.invokeApi(method as any, params as any),
      'auth.sendCode',
      {
      phone_number,
      api_id: App.id,
      api_hash: App.hash,
      settings: {
        _: 'codeSettings',
        pFlags: {}
      }
      },
      'signin',
      turnstile.request
    ).then((code) => {
      // the very first send has no previous `phone_code_hash` to sign up with
      return continueLogin(code, {managers, navigate, toIm, phone_number});
    }).catch((err: ApiError) => {
      setSubmitting(false);

      switch(err.type) {
        case 'PHONE_NUMBER_INVALID':
          telInputField.setError();
          replaceContent(telInputField.label, i18n('Login.PhoneLabelInvalid'));
          telEl.classList.add('error');
          setNextContent(i18n('Login.Next'));
          break;
        default: {
          console.error('auth.sendCode error:', err);
          const floodWait = getFloodWaitTime(err);
          if(floodWait.hasWaitTime) {
            telInputField.setError();
            setFloodError(i18n('Login.Code.TooManyAttempts', [wrapFormattedDuration(formatDuration(floodWait.waitTime))]));
            setNextContent(i18n('Login.Next'));
          } else {
            setNextContent(err.type);
          }
          break;
        }
      }
    });
  }

  /* ---------- DC pre-warm cascade ---------- */

  function tryAgain() {
    managers.apiManager.invokeApi('help.getNearestDc').then((nearestDcResult) => {
      if(cancelled) return nearestDcResult;

      const langPack = commonStateStorage.getFromCache('langPack');
      if(langPack && !langPack.countries?.hash) {
        I18n.getLangPackAndApply(langPack.lang_code).then(() => {
          if(!cancelled) telInputField.simulateInputEvent();
        });
      }

      const dcs = new Set([1, 2, 3, 4, 5]);
      const done: number[] = [nearestDcResult.this_dc];

      let promise: Promise<any>;
      if(nearestDcResult.nearest_dc !== nearestDcResult.this_dc) {
        promise = managers.apiManager.getNetworkerVoid(nearestDcResult.nearest_dc).then(() => {
          done.push(nearestDcResult.nearest_dc);
        });
      }

      (promise || Promise.resolve()).then(() => {
        if(cancelled) return;

        done.forEach((dcId) => dcs.delete(dcId));

        const _dcs = [...dcs];
        const g = async(): Promise<void> => {
          if(cancelled) return;
          const dcId = _dcs.shift();
          if(!dcId) return;

          const accountData = await AccountController.get(accountNumber);
          const key = accountData[`dc${dcId as TrueDcId}_auth_key`];

          if(key) return g();

          // ! если одновременно запросить все нетворкеры, не будет проходить запрос на код
          setTimeout(() => {
            if(cancelled) return;
            managers.apiManager.getNetworkerVoid(dcId).finally(g);
          }, 3000);
        };

        g();
      });

      return nearestDcResult;
    }).then((nearestDcResult) => {
      if(cancelled) return;
      if(!countryInputField.value.length && !telInputField.value.length) {
        countryInputField.selectCountryByIso2(nearestDcResult.country);
      }
    });
  }

  /* ---------- lifecycle ---------- */

  let cancelFocus: (() => void) | undefined;
  onMount(() => {
    managers.appStateManager.pushToState('authState', {_: 'authStateSignIn'});
    if(!IS_TOUCH_SUPPORTED) {
      cancelFocus = focusWhenSettled(
        serverSelectionPending() ? document.querySelector<HTMLInputElement>('#server-address') : telEl,
        () => !cancelled
      );
    }

    if(!serverSelectionPending()) tryAgain();
  });

  onCleanup(() => {
    cancelled = true;
    turnstile.cancel();
    cancelFocus?.();
  });

  /* ---------- render ---------- */

  return (
    <AuthCard
      class={styles.pageSignIn}
      hideActiveServer={!!serverSelectionAction}
      header={
        <MediaHeader>
          <MediaHeader.Sticker
            class={styles.logoContainer}
            size={120}
            element={
              <img class={styles.logo} src="/assets/img/logo.svg" alt="" aria-hidden="true"/>
            }
          />
          <MediaHeader.Title tag="h1">{i18n('Login.Title')}</MediaHeader.Title>
          <MediaHeader.Subtitle class="secondary" id={serverSelectionAction ? 'server-selection-subtitle' : undefined}>
            {serverSelectionPending() ? i18n('Teagram.Server.Subtitle') : i18n('Login.StartText')}
          </MediaHeader.Subtitle>
        </MediaHeader>
      }
      inputWrapper={false}
    >
      <div class="input-wrapper">
        <ServerSelectionField>
          {countryInputField.container}
          {/* one grid cell with its error line, so that the line takes no gap of the wrapper while empty */}
          <div class={styles.fieldWithError}>
            {telInputField.container}
            <AuthCardError content={floodError()} describes={telEl} />
          </div>
          <Show when={!serverSelectionPending()}>
            <Show when={turnstile.challenge()} keyed>
              {(challenge) => <TurnstileChallenge {...challenge}/>}
            </Show>
            <Button
              class="btn-primary btn-color-primary"
              disabled={!hasValidInput() || submitting()}
              onClick={onSubmit}
            >
              {nextContent()}
            </Button>
            {accountNumber === 1 && <LanguageChangeButton />}
          </Show>
        </ServerSelectionField>
      </div>
      <Show when={!serverSelectionPending()}>
        <Button
          class="btn-primary btn-secondary btn-primary-transparent primary"
          disabled={submitting()}
          onClick={() => navigate({name: 'signQR'})}
          text="Login.QR.Login"
        />
        <PasskeyLoginButton disabled={submitting()} />
      </Show>
    </AuthCard>
  );
}
