import {createEffect, createSignal, onCleanup, onMount, Show} from 'solid-js';

import Button from '@components/buttonTsx';
import InputField from '@components/inputField';
import LanguageChangeButton from '@components/languageChangeButton';
import MediaHeader from '@components/mediaHeader';
import PasswordInputField from '@components/passwordInputField';
import {toastNew} from '@components/toast';
import {putPreloader} from '@components/putPreloader';
import {wrapFormattedDuration} from '@components/wrappers/wrapDuration';
import {getServerSelectionAction, SERVER_REGISTER_AFTER_SELECTION_KEY, SERVER_RESTORE_FOCUS_KEY} from '@config/serverSelection';
import {isCarriedInput, isUsernameUnread, takeUsernameDraft, takeUsernameToSubmit} from '@helpers/serverUsername';
import {getActiveServerHost, getActiveTurnstileSiteKey, getRuntimeServerId, isActiveGuestSignUpEnabled, isAutoGuestEnabled} from '@config/serverContext';
import {DEFAULT_SERVER_HOST, DEMO_SERVER_HOST} from '@config/serverSelection';
import {opensHostlessInvite} from '@config/serverHost';
import IS_TOUCH_SUPPORTED from '@environment/touchSupport';
import cancelEvent from '@helpers/dom/cancelEvent';
import classNames from '@helpers/string/classNames';
import {loadFragmentLinks} from '@helpers/loadFragmentLinks';
import formatDuration from '@helpers/formatDuration';
import focusWhenSettled from '@helpers/dom/focusWhenSettled';
import type {HelpTermsOfService, User} from '@layer';
import type {MTAppConfig} from '@/appConfig';
import {createCurrentGuestAccountLifecycle} from '@lib/guestAccountLifecycle';
import type {GuestAccountLifecycleResult, GuestAccountManagers} from '@lib/guestAccountLifecycle';
import {i18n} from '@lib/langPack';
import {logger} from '@lib/logger';
import {getCurrentAccount} from '@lib/accounts/getCurrentAccount';
import {clearAutoGuestResetNotice, hasAutoGuestAttempted, hasAutoGuestResetNotice, markAutoGuestAttempted, markAutoGuestResetDetected} from '@lib/autoGuest';

import AuthCard from '@/pages/AuthCard';
import {CardSpec, useAuthFlow} from '@/pages/authFlow';
import ServerSelectionField from '@/pages/ServerSelectionField';
import {createServerFoot} from '@/pages/serverFoot';
import TurnstileChallenge, {useTurnstileChallenge} from '@/pages/TurnstileChallenge';
import {RefusedServerLinkLine, useRefusedServerLink} from '@/pages/refusedServerLinkLine';
import {
  authenticatePrivateUsername,
  getPrivateUsernameRegistrationError,
  isPrivateUsername,
  isPrivateUsernameRateLimitError,
  isV1PrivateUsernameInvite,
  parsePrivateUsernameInvite,
  parsePrivateUsernameInviteFragment,
  parsePrivateUsernameInviteSecret
} from '@/pages/privateUsernameAuth';
import type {PrivateUsernameRegistration, PrivateUsernameRegistrationMode} from '@/pages/privateUsernameAuth';
import {markPrivateUsernameLogin} from '@/pages/privateUsernameLoginState';
import {
  isChatLinkAddress,
  noteSignInPress,
  takePrivateUsernameV1InviteFragment,
  subscribeToPrivateUsernameV1InviteFragment,
  subscribeToRefusedPrivateUsernameInvite,
  takePrivateUsernameInviteSecretFromFragment
} from '@/pages/privateUsernameInvite';
import {storePrivateUsernameV1InviteSecretForPassword} from '@/pages/privateUsernameInvitePasswordHandoff';
import type {InviteSecret} from '@lib/fragmentLink';
import styles from '@/pages/authFlow.module.scss';

if(import.meta.hot) import.meta.hot.accept();

type Spec = Extract<CardSpec, {name: 'signIn'}>;
const log = logger('PrivateSignInCard');
type PrivateUsernameUiError =
  | 'serverSaveFailed'
  | 'credentials'
  | 'network'
  | 'tooManyAttempts'
  | 'usernameTaken'
  | 'invalidUsername'
  | 'invalidDisplayName'
  | 'invalidInvite'
  | 'inviteHostMismatch'
  | 'malformedInvite'
  | 'registrationClosed'
  | 'passwordMismatch'
  | 'passwordSetupNetwork'
  | 'guestFlood'
  | 'guestFloodWait'
  | 'guestRestoreFlood'
  | 'guestRestoreFloodWait'
  | 'guestUnrecoverable'
  | 'guestNetwork'
  | 'guestRestoreNetwork'
  | 'guestContextChanged'
  | 'guestCollision'
  | 'guestAccountInUse'
  | 'guestSetupPending'
  | 'guestChallenge';

export default function PrivateSignInCard(props: {spec: Spec, overApp?: boolean}) {
  const {accountNumber, managers, navigate, toIm} = useAuthFlow();
  let pendingV1InviteFragment = takePrivateUsernameV1InviteFragment();
  const [v1InviteSecretFromLink, setV1InviteSecretFromLink] = createSignal<InviteSecret>();
  const [v1InviteHostFromLink, setV1InviteHostFromLink] = createSignal<string>();
  let legacyInviteSecretFromLink = takePrivateUsernameInviteSecretFromFragment();
  const inviteSecretFromLink = () => v1InviteSecretFromLink() || legacyInviteSecretFromLink;
  const turnstile = useTurnstileChallenge();
  const guestSignUpAvailable = isActiveGuestSignUpEnabled();
  const autoGuest = isAutoGuestEnabled();
  const showDemoGuestNotice = autoGuest && guestSignUpAvailable && getActiveServerHost() === DEMO_SERVER_HOST;
  const server = getServerSelectionAction();
  let termsDialogReturnFocusTarget: HTMLElement | undefined;
  let acceptedTermsId: string | undefined;
  let v1InviteLoadFailed = false;
  let v1InviteLoadPromise = Promise.resolve();
  let v1InviteLoadPending = !!pendingV1InviteFragment;
  let registrationConfigLoaded = false;
  let configuredRegistrationMode: PrivateUsernameRegistrationMode = 'closed';
  let v1InviteDecodeRequest = 0;

  function getEffectiveRegistrationMode() {
    return v1InviteSecretFromLink() && configuredRegistrationMode !== 'closed' ? 'invite' : configuredRegistrationMode;
  }

  async function requestTermsAcceptance(terms: HelpTermsOfService): Promise<boolean> {
    const termsId = terms.id?.data;
    if(termsId && acceptedTermsId === termsId) return true;

    try {
      const {SimpleConfirmationPopup} = await import('@components/popups/simpleConfirmation');
      await SimpleConfirmationPopup.show({
        titleLangKey: 'Teagram.Terms.Title',
        descriptionText: terms.text,
        descriptionEntities: terms.entities,
        button: {langKey: 'Teagram.Terms.Accept'},
        cancelLangKey: 'Decline',
        termsDialog: true,
        focusReturnTarget: termsDialogReturnFocusTarget
      });
      if(termsId) acceptedTermsId = termsId;
      return true;
    } catch(error) {
      if(error !== undefined) throw error;
      return false;
    } finally {
      termsDialogReturnFocusTarget = undefined;
    }
  }

  const guestLifecycle = createCurrentGuestAccountLifecycle(managers as unknown as GuestAccountManagers, {
    accountNumber,
    requestTurnstile: turnstile.request,
    turnstileSiteKey: getActiveTurnstileSiteKey(),
    requestTermsAcceptance
  });
  const usernameField = new InputField({
    labelText: 'Username',
    plainText: true,
    autocomplete: 'off'
  });
  const usernameInput = usernameField.input as HTMLInputElement;
  usernameInput.setAttribute('aria-label', 'Username');
  usernameInput.dataset.privateAuthAppConfigState = 'not-requested';
  usernameInput.dataset.privateAuthRegistrationMode = 'unknown';
  usernameInput.autocapitalize = 'none';
  usernameInput.autocomplete = 'off';
  usernameInput.spellcheck = false;
  const pendingServerLoginUsername = server ? takeUsernameToSubmit(server.host) : '';
  const serverUsernameDraft = server ? takeUsernameDraft(server.host) : '';
  // "Create account" was pressed for the server it is stored with. On another one, say after another tab
  // saved its own before the reload, it is dropped
  let resumeRegistration = false;
  try {
    const pressedFor = window.sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY);
    if(pressedFor !== null) window.sessionStorage.removeItem(SERVER_REGISTER_AFTER_SELECTION_KEY);
    resumeRegistration = !!server && pressedFor === server.host;
  } catch{}
  const resumeServerLogin = !!pendingServerLoginUsername;
  if(pendingServerLoginUsername || serverUsernameDraft) {
    usernameField.setValueSilently(pendingServerLoginUsername || serverUsernameDraft);
  }

  const displayNameField = new InputField({label: 'Teagram.Registration.DisplayName', plainText: true, autocomplete: 'name'});
  const displayNameInput = displayNameField.input as HTMLInputElement;
  displayNameInput.setAttribute('aria-label', i18n('Teagram.Registration.DisplayName').textContent || 'Display name');

  const inviteSecretField = new InputField({
    label: 'Teagram.Registration.InviteSecret',
    maxLength: 2048,
    plainText: true,
    autocomplete: 'off'
  });
  const inviteSecretInput = inviteSecretField.input as HTMLInputElement;
  inviteSecretInput.setAttribute('aria-label', i18n('Teagram.Registration.InviteSecret').textContent || 'Invite link or code');
  inviteSecretInput.autocapitalize = 'none';
  inviteSecretInput.autocomplete = 'off';
  inviteSecretInput.spellcheck = false;

  const passwordField = new PasswordInputField({label: 'Teagram.Registration.Password', plainText: true});
  const passwordInput = passwordField.input as HTMLInputElement;
  passwordInput.setAttribute('aria-label', i18n('Teagram.Registration.Password').textContent || 'Password');
  passwordInput.autocomplete = 'new-password';

  const confirmPasswordField = new PasswordInputField({label: 'Teagram.Registration.ConfirmPassword', plainText: true});
  const confirmPasswordInput = confirmPasswordField.input as HTMLInputElement;
  confirmPasswordInput.setAttribute('aria-label', i18n('Teagram.Registration.ConfirmPassword').textContent || 'Confirm password');
  confirmPasswordInput.autocomplete = 'new-password';

  const [hasValidInput, setHasValidInputSignal] = createSignal(false);
  function setHasValidInput(valid: boolean) {
    usernameInput.dataset.privateAuthHasValidInput = String(valid);
    setHasValidInputSignal(valid);
  }
  setHasValidInput(false);

  const [hasValidRegistrationInput, setHasValidRegistrationInput] = createSignal(false);
  const [usernameIssue, setUsernameIssue] = createSignal<'invalid'>();
  const [displayNameEntered, setDisplayNameEntered] = createSignal(false);
  const [confirmPasswordState, setConfirmPasswordState] = createSignal<'required' | 'match' | 'mismatch'>('required');
  const [inviteSecretEntered, setInviteSecretEntered] = createSignal(false);
  const [inviteSecretFromLinkShown, setInviteSecretFromLinkShown] = createSignal(false);
  const [submitting, setSubmitting] = createSignal(false);
  // "Next" was pressed and a returning guest is still being restored
  const [nameWaiting, setNameWaiting] = createSignal(false);
  const [registrationMode, setRegistrationMode] = createSignal<PrivateUsernameRegistrationMode>('closed');
  const [creatingAccount, setCreatingAccount] = createSignal(false);
  const [guestSubmitting, setGuestSubmitting] = createSignal(false);
  const [restoringGuest, setRestoringGuest] = createSignal(true);
  const [autoGuestPending, setAutoGuestPending] = createSignal(autoGuest && guestSignUpAvailable && !resumeServerLogin && !resumeRegistration && !hasAutoGuestAttempted());
  const [guestFloodWait, setGuestFloodWait] = createSignal<number>();
  const [usernameAppConfig, setUsernameAppConfig] = createSignal<MTAppConfig>();
  const [registrationConfigUnavailable, setRegistrationConfigUnavailable] = createSignal(false);
  const [termsDeclined, setTermsDeclined] = createSignal(false);
  const [turnstileSiteKey, setTurnstileSiteKey] = createSignal<string>();
  const [pendingPasswordUser, setPendingPasswordUser] = createSignal<User>();
  const [error, setError] = createSignal<PrivateUsernameUiError>(isUsernameUnread(true) ? 'serverSaveFailed' : undefined);
  const [inviteHostMismatch, setInviteHostMismatch] = createSignal<string>();
  const [refusedLink, setRefusedLink] = useRefusedServerLink();

  // The other choice, last on the card. A linked server's tab and an account being added, over the app
  // or on its own page, keep theirs.
  const foot = server && !server.locked && !props.overApp && accountNumber === 1 ?
    createServerFoot(() => {
      setRefusedLink(undefined);
      if(!server.change(usernameField.value)) showError('serverSaveFailed');
    }) : undefined;
  foot?.button.append(i18n('Teagram.Server.UseAnother'));
  // "Next" or "Create account" is under way, also while it still waits for the guest restore
  const underWay = () => submitting() || nameWaiting();
  createEffect(() => {
    if(foot) foot.button.disabled = underWay() || guestSubmitting();
  });

  let cancelled = false;
  let activeIdentifier = '';
  let registrationCreateButton: HTMLElement;
  let guestSignUpButton: HTMLElement;
  let cancelFocus: (() => void) | undefined;
  let guestRestorePromise: Promise<boolean> = Promise.resolve(false);
  let guestActionWaiting = false;
  // a press is taking the visitor off this card, which stays as it is until it is gone
  let movingOn = false;
  // takes back what "Next" or "Create account" still waits to send
  let takeBackSubmit: () => void;
  let guestAuthorized = false;

  function getUsernameIssue(username: string): 'invalid' | undefined {
    if(!username || isPrivateUsername(username, usernameAppConfig())) return;
    return 'invalid';
  }

  function updateRegistrationValidity() {
    const isCreatingAccount = creatingAccount();
    const issue = isCreatingAccount ? getUsernameIssue(usernameField.value) : undefined;
    const hasDisplayName = !!displayNameField.value.trim();
    const hasPassword = !!passwordInput.value;
    const hasConfirmation = !!confirmPasswordInput.value;
    const passwordMatches = hasConfirmation && passwordInput.value === confirmPasswordInput.value;
    const confirmState = !hasConfirmation ? 'required' : passwordMatches ? 'match' : 'mismatch';
    const hasInviteSecret = !!inviteSecretField.value.trim();

    setUsernameIssue(issue);
    setDisplayNameEntered(hasDisplayName);
    setConfirmPasswordState(confirmState);
    setInviteSecretEntered(hasInviteSecret);

    if(issue) {
      usernameInput.classList.add('error');
      usernameInput.setAttribute('aria-invalid', 'true');
    } else if(error() !== 'usernameTaken' && error() !== 'invalidUsername') {
      usernameInput.classList.remove('error');
      usernameInput.removeAttribute('aria-invalid');
    }

    if(confirmState === 'mismatch') {
      confirmPasswordInput.classList.add('error');
      confirmPasswordInput.setAttribute('aria-invalid', 'true');
    } else if(error() !== 'passwordMismatch') {
      confirmPasswordInput.classList.remove('error');
      confirmPasswordInput.removeAttribute('aria-invalid');
    }

    setHasValidRegistrationInput(
      isPrivateUsername(usernameField.value, usernameAppConfig()) &&
      hasDisplayName &&
      !displayNameInput.classList.contains('error') &&
      hasPassword &&
      passwordMatches &&
      (registrationMode() !== 'invite' || hasInviteSecret)
    );
  }

  function updateSignInValidity() {
    setHasValidInput(isPrivateUsername(usernameField.value, usernameAppConfig()));
  }
  updateSignInValidity();

  const onInput = (event: Event) => {
    updateSignInValidity();
    setError(undefined);
    setGuestFloodWait(undefined);
    setTermsDeclined(false);
    // a line about a link stays until the visitor edits the name
    if(!isCarriedInput(event)) setRefusedLink(undefined);
    usernameInput.classList.remove('error');
    usernameInput.removeAttribute('aria-invalid');
    updateRegistrationValidity();
  };

  const onRegistrationInput = (event: Event) => {
    setError(undefined);
    setGuestFloodWait(undefined);
    setTermsDeclined(false);
    setRefusedLink(undefined);
    inviteSecretInput.classList.remove('error');
    inviteSecretInput.removeAttribute('aria-invalid');
    if(event.currentTarget === inviteSecretInput) setInviteSecretFromLinkShown(false);
    updateRegistrationValidity();
  };

  usernameInput.addEventListener('input', onInput);
  [displayNameInput, inviteSecretInput, passwordInput, confirmPasswordInput].forEach((input) => {
    input.addEventListener('input', onRegistrationInput);
    input.addEventListener('keydown', (event) => {
      if(event.key === 'Enter') {
        event.preventDefault();
        onSubmit();
      }
    });
  });
  usernameInput.addEventListener('keydown', (event) => {
    if(event.key === 'Enter') {
      event.preventDefault();
      onSubmit();
    }
  });

  // "Please wait…" keeps the button's full colour behind a spinner; `onSubmit` ignores more presses
  function waitingLabel() {
    const spinner = document.createElement('span');
    putPreloader(spinner);
    const icon = spinner.firstElementChild;
    // the circle alone: the template's line breaks would read as part of the label
    icon.replaceChildren(icon.firstElementChild);
    icon.setAttribute('aria-hidden', 'true');
    return [icon, 'Please wait…'];
  }

  function lockAccountFields() {
    usernameInput.disabled = true;
    displayNameInput.disabled = true;
    inviteSecretInput.disabled = true;
  }

  function showError(errorKind: PrivateUsernameUiError, host?: string) {
    setError(errorKind);
    setInviteHostMismatch(errorKind === 'inviteHostMismatch' ? host : undefined);
    if(errorKind === 'credentials' || errorKind === 'usernameTaken' || errorKind === 'invalidUsername') {
      usernameInput.classList.add('error');
      usernameInput.setAttribute('aria-invalid', 'true');
    }
    if(errorKind === 'passwordMismatch') {
      confirmPasswordInput.classList.add('error');
      confirmPasswordInput.setAttribute('aria-invalid', 'true');
    }
    if(errorKind === 'malformedInvite' || errorKind === 'invalidInvite' || errorKind === 'inviteHostMismatch') {
      inviteSecretInput.classList.add('error');
      inviteSecretInput.setAttribute('aria-invalid', 'true');
      inviteSecretInput.focus();
      if(errorKind === 'invalidInvite') inviteSecretInput.select();
    }
  }

  function usernameStatusText() {
    switch(error()) {
      case 'usernameTaken':
        return i18n('Teagram.Registration.UsernameTaken');
      case 'invalidUsername':
        return i18n('Teagram.Registration.InvalidUsername');
    }

    switch(usernameIssue()) {
      case 'invalid':
        return i18n('Teagram.Registration.InvalidUsername');
      default:
        return '';
    }
  }

  function confirmPasswordStatusText() {
    if(error() === 'passwordMismatch') return i18n('Teagram.Registration.PasswordMismatch');
    switch(confirmPasswordState()) {
      case 'match':
        return i18n('Teagram.Registration.PasswordMatch');
      case 'mismatch':
        return i18n('Teagram.Registration.PasswordMismatch');
      default:
        return i18n('Teagram.Registration.ConfirmPasswordRequired');
    }
  }

  function isUsernameStatusError() {
    return !!usernameIssue() || ['usernameTaken', 'invalidUsername'].includes(error() || '');
  }

  function isConfirmPasswordStatusError() {
    return confirmPasswordState() === 'mismatch' || error() === 'passwordMismatch';
  }

  function isInlineRegistrationError() {
    return ['usernameTaken', 'invalidUsername', 'passwordMismatch', 'malformedInvite', 'invalidInvite', 'inviteHostMismatch'].includes(error() || '');
  }

  async function finishPendingPasswordSetup(): Promise<void> {
    if(!pendingPasswordUser()) return;
    if(passwordInput.value !== confirmPasswordInput.value) {
      showError('passwordMismatch');
      return;
    }

    const user = pendingPasswordUser();
    try {
      const saved = await managers.passwordManager.updateSettings({newPassword: passwordInput.value});
      if(saved === false) {
        showError('passwordSetupNetwork');
        return;
      }
      if(cancelled) return;
      await managers.apiManager.setUser(user, true);
      await toIm();
      movingOn = true;
      setPendingPasswordUser(undefined);
    } catch(error) {
      if(cancelled) return;

      try {
        const passwordState = await managers.passwordManager.getState();
        if(passwordState.current_algo) {
          await managers.apiManager.setUser(user, true);
          await toIm();
          movingOn = true;
          setPendingPasswordUser(undefined);
          return;
        }
      } catch{
        showError('passwordSetupNetwork');
        return;
      }

      showError('passwordSetupNetwork');
    }
  }

  // until every invite opened so far is read
  async function settleInviteReads() {
    let read: Promise<void>;
    while(read !== v1InviteLoadPromise) await (read = v1InviteLoadPromise);
  }

  // "Next" or "Create account" holds the card until it is over, also while nothing is sent yet
  async function onSubmit(event?: Event): Promise<void> {
    if(event) cancelEvent(event);
    if(cancelled || underWay() || guestSubmitting() || guestActionWaiting) return;
    setTermsDeclined(false);
    setRefusedLink(undefined);
    noteSignInPress();
    let takenBack = false;
    const release = () => {
      takeBackSubmit = undefined;
      usernameInput.readOnly = false;
      setNameWaiting(false);
    };
    takeBackSubmit = () => {
      takenBack = true;
      guestActionWaiting = false;
      release();
      if(!submitting()) return;
      activeIdentifier = '';
      setSubmitting(false);
      updateSignInValidity();
      turnstile.cancel();
    };
    usernameInput.readOnly = true;
    setNameWaiting(true);
    try {
      // the name "Next" was pressed with is the one sent: it stays on the card meanwhile
      await sendPress(usernameField.value, () => takenBack);
    } finally {
      // a press that was taken back has left the card to what came after it. One that leads off the
      // card leaves it as it is: it is on screen until the next one is there
      if(!takenBack && !cancelled && !movingOn) release();
    }
  }

  // `takenBack` once a newer link has taken the press back, which then does nothing more
  async function sendPress(username: string, takenBack: () => boolean): Promise<void> {
    guestActionWaiting = true;
    await guestRestorePromise;
    // a press that was taken back may have a newer one waiting here by now
    if(takenBack()) return;
    guestActionWaiting = false;
    if(cancelled || guestAuthorized || submitting() || guestSubmitting()) return;

    if(pendingV1InviteFragment) {
      if(v1InviteLoadFailed) v1InviteLoadPromise = loadV1InviteFragment(pendingV1InviteFragment);
      await settleInviteReads();
      if(takenBack()) return;
      if(v1InviteLoadFailed) {
        showError('network');
        return;
      }
    }
    // an invite opened from here on is newer than this press
    const readAtPress = v1InviteLoadPromise;

    const isCreatingAccount = creatingAccount();
    // as the card stood at the press: an invite being read closes registration for a moment
    const mode = registrationMode();
    const appConfig = usernameAppConfig();
    if(!isPrivateUsername(username, appConfig)) return;

    let registrationInviteSecret: Awaited<ReturnType<typeof parsePrivateUsernameInviteSecret>>;
    let registrationInviteHost: string | undefined;
    let registrationInviteSource: 'legacy' | 'v1' = 'legacy';
    if(isCreatingAccount) {
      if(!displayNameField.value.trim() || displayNameInput.classList.contains('error')) {
        showError('invalidDisplayName');
        return;
      }
      if(!passwordInput.value) return;
      if(passwordInput.value !== confirmPasswordInput.value) {
        showError('passwordMismatch');
        return;
      }
      if(mode === 'invite') {
        if(!inviteSecretField.value.trim()) return;
        try {
          const parsedInvite = await parsePrivateUsernameInvite(inviteSecretField.value);
          registrationInviteSecret = parsedInvite?.secret;
          registrationInviteHost = parsedInvite?.host;
        } catch(error) {
          log.error('parsing private username invite failed', error);
          if(!takenBack()) showError('network');
          return;
        }
        if(takenBack()) return;
        if(!registrationInviteSecret) {
          showError('malformedInvite');
          return;
        }
        const pastedV1Fragment = isV1PrivateUsernameInvite(inviteSecretField.value);
        if(pastedV1Fragment || registrationInviteSecret === v1InviteSecretFromLink()) {
          registrationInviteSource = 'v1';
          if(!pastedV1Fragment) registrationInviteHost = v1InviteHostFromLink();
          if(registrationInviteHost && registrationInviteHost !== getActiveServerHost()) {
            showError('inviteHostMismatch', registrationInviteHost);
            return;
          }
          if(!registrationInviteHost && getRuntimeServerId() !== 'default' &&
            !opensHostlessInvite(registrationInviteHost, getActiveServerHost())) {
            showError('invalidInvite');
            return;
          }
        }
      }
    }

    const registration: PrivateUsernameRegistration | undefined = !isCreatingAccount ? undefined : mode === 'invite' ? {
      mode,
      inviteSource: registrationInviteSource,
      displayName: displayNameField.value,
      password: passwordInput.value,
      inviteSecret: inviteSecretField.value.trim(),
      inviteHost: registrationInviteHost,
      requestTermsAcceptance,
      updatePasswordSettings: (password: string) => managers.passwordManager.updateSettings({newPassword: password})
    } : {
      mode,
      displayName: displayNameField.value,
      password: passwordInput.value,
      requestTermsAcceptance,
      updatePasswordSettings: (password: string) => managers.passwordManager.updateSettings({newPassword: password})
    };

    termsDialogReturnFocusTarget = isCreatingAccount ? registrationCreateButton : undefined;
    activeIdentifier = username;
    // the name stays on the card, read-only, until the next card or an error
    usernameInput.readOnly = true;
    setHasValidInput(false);
    setError(undefined);
    setGuestFloodWait(undefined);
    setSubmitting(true);

    try {
      await managers.apiManager.allowKeyExchange();
      if(takenBack()) return;
      if(isCreatingAccount && pendingPasswordUser()) {
        takeBackSubmit = undefined;
        await finishPendingPasswordSetup();
        return;
      }

      const result = await authenticatePrivateUsername(
        activeIdentifier,
        (method, params, options) => {
          const send = () => {
            // the request has begun: from here on the press can't be taken back
            takeBackSubmit = undefined;
            return options ?
              managers.apiManager.invokeApi(method as any, params as any, options) :
              managers.apiManager.invokeApi(method as any, params as any);
          };
          if(!takeBackSubmit || v1InviteLoadPromise === readAtPress) return send();
          // a newer invite may take the press back, so nothing is sent before it is read
          return settleInviteReads().then(() => {
            if(takenBack() || v1InviteLoadFailed) throw new Error('The press was not sent');
            return send();
          });
        },
        () => cancelled || takenBack(),
        registration,
        turnstile.request,
        turnstileSiteKey(),
        (error, shouldRecover) => {
          const recoveryId = error && typeof error === 'object' && 'authKeyRecoveryId' in error ?
            (error as {authKeyRecoveryId?: number}).authKeyRecoveryId :
            undefined;
          return typeof recoveryId === 'number' ?
            managers.apiManager.recoverUnknownAuthKey(recoveryId, shouldRecover) :
            Promise.resolve(false);
        },
        appConfig
      );
      if(takenBack()) return;
      activeIdentifier = '';

      switch(result.kind) {
        case 'invalidInput':
          showError(isCreatingAccount ? 'invalidUsername' : 'credentials');
          break;
        case 'cancelled':
          return;
        case 'invalidCredentials':
          showError('credentials');
          break;
        case 'usernameTaken':
          showError('usernameTaken');
          break;
        case 'invalidUsername':
          showError('invalidUsername');
          break;
        case 'invalidDisplayName':
          showError('invalidDisplayName');
          break;
        case 'invalidInvite':
          showError('invalidInvite');
          break;
        case 'inviteHostMismatch':
          showError('inviteHostMismatch', result.host);
          break;
        case 'registrationClosed':
          setRegistrationMode('closed');
          setCreatingAccount(false);
          updateSignInValidity();
          showError('registrationClosed');
          break;
        case 'termsDeclined':
          setTermsDeclined(true);
          break;
        case 'termsAcceptanceError':
          showError('network');
          break;
        case 'passwordSetupError':
          setPendingPasswordUser(result.user);
          lockAccountFields();
          showError('passwordSetupNetwork');
          break;
        case 'password':
          const v1InviteSecret = v1InviteSecretFromLink();
          if(v1InviteSecret && !storePrivateUsernameV1InviteSecretForPassword(v1InviteSecret, v1InviteHostFromLink())) {
            toastNew({langPackKey: 'Teagram.Invite.RetryUnavailable'});
          }
          markPrivateUsernameLogin();
          movingOn = true;
          navigate({name: 'password'});
          break;
        case 'authorized':
          await managers.apiManager.setUser(result.user, isCreatingAccount);
          await toIm();
          movingOn = true;
          const authorizedInviteSecret = v1InviteSecretFromLink();
          if(!isCreatingAccount && authorizedInviteSecret) {
            try {
              const fragmentLinks = await loadFragmentLinks();
              if(v1InviteHostFromLink()) await fragmentLinks.handleSignedInInviteLink(authorizedInviteSecret, 'v1', v1InviteHostFromLink());
              else await fragmentLinks.handleSignedInInviteLink(authorizedInviteSecret, 'v1');
            } catch(error) {
              log.error('resuming v1 invite after private sign-in failed', error);
              let restored = false;
              try {
                const fragmentLinks = await loadFragmentLinks();
                restored = v1InviteHostFromLink() ?
                  fragmentLinks.restorePrivateUsernameV1InviteSecretForRetry(authorizedInviteSecret, v1InviteHostFromLink()) :
                  fragmentLinks.restorePrivateUsernameV1InviteSecretForRetry(authorizedInviteSecret);
              } catch(restoreError) {
                log.error('preserving v1 invite after private sign-in failed', restoreError);
              }
              toastNew({langPackKey: restored ? 'Teagram.Invite.Retry' : 'Teagram.Invite.RetryUnavailable'});
            }
          }
          break;
        case 'error':
          showError(!isCreatingAccount && isPrivateUsernameRateLimitError(result.errorType) ? 'tooManyAttempts' : 'network');
          break;
      }
    } catch(error) {
      log.error('private username sign-in failed', error);
      if(!cancelled && !takenBack()) showError('network');
    } finally {
      // a press that was taken back has left the card to what came after it
      if(!takenBack()) {
        activeIdentifier = '';
        if(!cancelled) {
          setSubmitting(false);
          updateSignInValidity();
          if(appConfigRefused) loadAppConfig();
        }
      }
    }
  }

  function showGuestErrorType(errorType?: string, restoring = false) {
    if(errorType?.includes('GUEST_CONTEXT_CHANGED')) {
      showError('guestContextChanged');
      return;
    }

    const wait = errorType && /FLOOD_WAIT_(\d+)/.exec(errorType);
    if(wait && Number(wait[1]) > 0) {
      setGuestFloodWait(Number(wait[1]));
      showError(restoring ? 'guestRestoreFloodWait' : 'guestFloodWait');
    } else if(errorType && /FLOOD|RATE_LIMIT|SIGNUP_LIMIT|TOO_MANY_SIGN_UPS/i.test(errorType)) {
      showError(restoring ? 'guestRestoreFlood' : 'guestFlood');
    } else if(errorType?.includes('RECAPTCHA_CHECK')) {
      showError('guestChallenge');
    } else {
      showError(restoring ? 'guestRestoreNetwork' : 'guestNetwork');
    }
  }

  function showGuestFailure(result: GuestAccountLifecycleResult, restoring = false) {
    if(cancelled) return;
    switch(result.kind) {
      case 'unrecoverable':
        showError('guestUnrecoverable');
        return;
      case 'collisionsExhausted':
        showError('guestCollision');
        return;
      case 'accountInUse':
        showError('guestAccountInUse');
        return;
      case 'setupPending':
        if(result.errorType) {
          showGuestErrorType(result.errorType, restoring);
        } else {
          showError('guestSetupPending');
        }
        return;
      case 'error':
        showGuestErrorType(result.errorType, restoring);
        return;
    }
  }

  async function handleGuestLifecycleResult(result: GuestAccountLifecycleResult, restoring = false) {
    if(cancelled) return;
    switch(result.kind) {
      case 'authorized':
      case 'resumed':
        guestAuthorized = true;
        if(autoGuest) markAutoGuestAttempted();
        await toIm();
        if(hasAutoGuestResetNotice()) {
          clearAutoGuestResetNotice();
          toastNew({langPackKey: 'Teagram.Demo.ResetNotice'});
        }
        return;
      case 'termsDeclined':
        setTermsDeclined(true);
        return;
      case 'error':
      case 'unrecoverable':
      case 'collisionsExhausted':
      case 'accountInUse':
      case 'setupPending':
        showGuestFailure(result, restoring);
        return;
    }
  }

  async function restoreGuest(): Promise<boolean> {
    try {
      const result = await guestLifecycle.reauthenticate();
      if(result.kind === 'noGuest') return true;
      if(result.kind === 'wiped') {
        markAutoGuestResetDetected();
        if(autoGuest && guestSignUpAvailable) setAutoGuestPending(true);
        return true;
      }
      await handleGuestLifecycleResult(result, true);
    } catch{
      if(!cancelled) showError('guestRestoreNetwork');
    } finally {
      if(!cancelled) setRestoringGuest(false);
    }
    return false;
  }

  async function createGuest(): Promise<void> {
    if(!guestSignUpAvailable || cancelled || guestSubmitting() || submitting()) return;
    setError(undefined);
    setGuestFloodWait(undefined);
    setGuestSubmitting(true);
    try {
      const result = await guestLifecycle.create();
      if(result.kind === 'existing') {
        await handleGuestLifecycleResult(await guestLifecycle.reauthenticate());
      } else {
        await handleGuestLifecycleResult(result);
      }
    } catch{
      if(!cancelled) showError('guestNetwork');
    } finally {
      if(!cancelled) {
        setGuestSubmitting(false);
        setAutoGuestPending(false);
      }
    }
  }

  async function tryAsGuest(): Promise<void> {
    if(!guestSignUpAvailable || cancelled || guestSubmitting() || underWay() || guestActionWaiting) return;
    setTermsDeclined(false);
    setRefusedLink(undefined);
    noteSignInPress();
    // the other actions stay off while this one waits to be sent; a newer link takes it back
    let takenBack = false;
    takeBackSubmit = () => {
      takenBack = true;
      takeBackSubmit = undefined;
      setGuestSubmitting(false);
    };
    setGuestSubmitting(true);
    const readAtPress = v1InviteLoadPromise;
    try {
      await guestRestorePromise;
      if(takenBack || cancelled || guestAuthorized || submitting()) return;
      await managers.apiManager.allowKeyExchange();
      // one still being read may take this back
      await settleInviteReads();
      if(takenBack || cancelled) return;
      if(v1InviteLoadFailed && v1InviteLoadPromise !== readAtPress) {
        showError('guestNetwork');
        return;
      }
    } catch(error) {
      log.error('allowing a new key exchange failed', error);
      if(!takenBack && !cancelled) showError('guestNetwork');
      return;
    } finally {
      if(!takenBack) {
        takeBackSubmit = undefined;
        setGuestSubmitting(false);
      }
    }
    termsDialogReturnFocusTarget = guestSignUpButton;
    await createGuest();
    if(!cancelled && termsDeclined()) guestSignUpButton.focus();
  }

  async function startAutomaticGuest() {
    if(!autoGuestPending() || !markAutoGuestAttempted()) {
      setAutoGuestPending(false);
      return;
    }
    await createGuest();
  }

  function startRegistration() {
    if(registrationMode() === 'closed' || underWay() || guestSubmitting()) return;
    if(registrationMode() === 'invite') restoreRetainedV1InviteSecret();
    setCreatingAccount(true);
    setError(undefined);
    setGuestFloodWait(undefined);
    setTermsDeclined(false);
    usernameInput.setAttribute('aria-describedby', 'registration-username-status');
    displayNameInput.setAttribute('aria-describedby', 'registration-display-name-status');
    if(registrationMode() === 'invite') inviteSecretInput.setAttribute('aria-describedby', 'registration-invite-secret-status');
    confirmPasswordInput.setAttribute('aria-describedby', 'registration-confirm-password-status');
    updateRegistrationValidity();
  }

  // the button, unlike a form that opens by itself, is the visitor's next action
  function pressCreateAccount() {
    setRefusedLink(undefined);
    startRegistration();
  }

  function restoreRetainedV1InviteSecret() {
    const retainedSecret = v1InviteSecretFromLink();
    if(retainedSecret) {
      inviteSecretField.setValueSilently(retainedSecret);
      setInviteSecretFromLinkShown(true);
    }
  }

  // the mode the card is in once no invite is being read
  function applyRegistrationMode() {
    if(!registrationConfigLoaded) return;
    const effectiveMode = getEffectiveRegistrationMode();
    setRegistrationMode(effectiveMode);
    if(effectiveMode === 'invite') restoreRetainedV1InviteSecret();
    if(resumeRegistration && configuredRegistrationMode === 'closed') showError('registrationClosed');
  }

  async function loadV1InviteFragment(fragment: string) {
    const request = ++v1InviteDecodeRequest;
    v1InviteLoadPending = true;
    if(registrationConfigLoaded) setRegistrationMode('closed');
    v1InviteLoadFailed = false;
    try {
      let secret: InviteSecret | undefined;
      let inviteHost: string | undefined;
      if(getRuntimeServerId() === 'default') {
        const fragmentLinks = await loadFragmentLinks(fragment, true);
        if(request !== v1InviteDecodeRequest) return;
        pendingV1InviteFragment = undefined;
        if(!fragmentLinks) return;
        secret = fragmentLinks.decodeV1InviteSecret(fragment);
      } else {
        const parsedInvite = await parsePrivateUsernameInviteFragment(fragment);
        if(request !== v1InviteDecodeRequest) return;
        pendingV1InviteFragment = undefined;
        // refused where it was captured, with its own line: one that names web.teagram.io, and on
        // server.teagram.io one that can't be read
        const toldAtCapture = parsedInvite ? parsedInvite.host === DEFAULT_SERVER_HOST :
          opensHostlessInvite(undefined, getActiveServerHost());
        if(toldAtCapture && server && !server.locked) return;
        const here = parsedInvite && (parsedInvite.host ? parsedInvite.host === getActiveServerHost() :
          opensHostlessInvite(parsedInvite.host, getActiveServerHost()));
        if(!here) {
          showError('invalidInvite');
          return;
        }
        secret = parsedInvite.secret;
        inviteHost = parsedInvite.host;
      }
      if(request !== v1InviteDecodeRequest) return;
      if(!secret) return;
      // on server.teagram.io, a link refused before this invite is over
      if(opensHostlessInvite(inviteHost, getActiveServerHost())) setRefusedLink(undefined);
      // the newer action wins: what waits to be sent is not, as the invite opens "Create account"
      if(!registrationConfigLoaded || configuredRegistrationMode !== 'closed') takeBackSubmit?.();

      setV1InviteSecretFromLink(secret);
      setV1InviteHostFromLink(inviteHost);
      inviteSecretField.setValueSilently(secret);
      if(registrationConfigLoaded && configuredRegistrationMode !== 'closed') {
        setRegistrationMode('invite');
        setInviteSecretFromLinkShown(true);
        startRegistration();
      }
    } catch(error) {
      if(request === v1InviteDecodeRequest) {
        log.error('loading private username invite failed', error);
        v1InviteLoadFailed = true;
      }
    } finally {
      if(request === v1InviteDecodeRequest) {
        v1InviteLoadPending = false;
        applyRegistrationMode();
      }
    }
  }

  const unsubscribeV1Invite = subscribeToPrivateUsernameV1InviteFragment((fragment) => {
    const capturedFragment = takePrivateUsernameV1InviteFragment() || fragment;
    pendingV1InviteFragment = capturedFragment;
    v1InviteLoadPromise = loadV1InviteFragment(capturedFragment);
  });
  onCleanup(unsubscribeV1Invite);
  if(pendingV1InviteFragment) v1InviteLoadPromise = loadV1InviteFragment(pendingV1InviteFragment);

  // A chat link, or an invite that is refused, is the latest action once it is opened: what waits to
  // be sent is not, and an invite that has not opened "Create account" is over
  function supersedeOlderActions() {
    takeBackSubmit?.();
    resumeRegistration = false;
    const unopened = !creatingAccount() && !!inviteSecretFromLink();
    if(unopened) {
      legacyInviteSecretFromLink = undefined;
      setV1InviteSecretFromLink(undefined);
      setV1InviteHostFromLink(undefined);
      inviteSecretField.setValueSilently('');
    }
    // one still being read, or kept to be read again
    if(pendingV1InviteFragment) {
      ++v1InviteDecodeRequest;
      pendingV1InviteFragment = undefined;
      v1InviteLoadPending = v1InviteLoadFailed = false;
    } else if(!unopened) {
      return;
    }
    applyRegistrationMode();
  }

  onCleanup(subscribeToRefusedPrivateUsernameInvite(supersedeOlderActions));

  function onChatLink() {
    if(isChatLinkAddress()) supersedeOlderActions();
  }

  // a navigation the app intercepts has no `hashchange`
  window.addEventListener('popstate', onChatLink);
  window.addEventListener('hashchange', onChatLink);
  onCleanup(() => {
    window.removeEventListener('popstate', onChatLink);
    window.removeEventListener('hashchange', onChatLink);
  });

  function returnToSignIn() {
    if(pendingPasswordUser()) return;
    setRefusedLink(undefined);
    setCreatingAccount(false);
    setError(undefined);
    setGuestFloodWait(undefined);
    setTermsDeclined(false);
    updateSignInValidity();
    usernameInput.removeAttribute('aria-describedby');
    usernameInput.classList.remove('error');
    usernameInput.removeAttribute('aria-invalid');
    usernameInput.disabled = false;
    displayNameInput.disabled = false;
    inviteSecretInput.disabled = false;
    displayNameField.setValueSilently('');
    inviteSecretField.setValueSilently('');
    setInviteSecretFromLinkShown(false);
    passwordField.setValueSilently('');
    confirmPasswordField.setValueSilently('');
    setHasValidRegistrationInput(false);
    updateRegistrationValidity();
  }

  function errorContent() {
    switch(error()) {
      case 'serverSaveFailed':
        return i18n('Teagram.Server.SaveFailed');
      case 'credentials':
        return 'invalid username or password';
      case 'network':
        return creatingAccount() ? i18n('Teagram.Registration.Network') : 'Unable to sign in. Try again.';
      case 'tooManyAttempts':
        return i18n('PasscodeLock.TooManyAttempts');
      case 'usernameTaken':
        return i18n('Teagram.Registration.UsernameTaken');
      case 'invalidUsername':
        return i18n('Teagram.Registration.InvalidUsername');
      case 'invalidDisplayName':
        return i18n('Teagram.Registration.InvalidDisplayName');
      case 'invalidInvite':
        return i18n('Teagram.Registration.InvalidInvite');
      case 'inviteHostMismatch':
        return i18n('Teagram.Registration.InviteHostMismatch', [inviteHostMismatch() || '']);
      case 'malformedInvite':
        return i18n('Teagram.Registration.InviteMalformed');
      case 'registrationClosed':
        return i18n('Teagram.Registration.Closed');
      case 'passwordMismatch':
        return i18n('Teagram.Registration.PasswordMismatch');
      case 'passwordSetupNetwork':
        return i18n('Teagram.Registration.PasswordNetwork');
      case 'guestFlood':
        return i18n('Teagram.Guest.Flood');
      case 'guestFloodWait':
        return i18n('Teagram.Guest.FloodWait', [wrapFormattedDuration(formatDuration(guestFloodWait() || 1), true)]);
      case 'guestRestoreFlood':
        return i18n('Teagram.Guest.RestoreFlood');
      case 'guestRestoreFloodWait':
        return i18n('Teagram.Guest.RestoreFloodWait', [wrapFormattedDuration(formatDuration(guestFloodWait() || 1), true)]);
      case 'guestUnrecoverable':
        return i18n('Teagram.Guest.Unrecoverable');
      case 'guestNetwork':
        return i18n('Teagram.Guest.Network');
      case 'guestRestoreNetwork':
        return i18n('Teagram.Guest.RestoreNetwork');
      case 'guestContextChanged':
        return i18n('Teagram.Guest.ContextChanged');
      case 'guestCollision':
        return i18n('Teagram.Guest.Collision');
      case 'guestAccountInUse':
        return i18n('Teagram.Guest.AccountInUse');
      case 'guestSetupPending':
        return i18n('Teagram.Guest.SetupPending');
      case 'guestChallenge':
        return i18n('Teagram.Registration.SecurityCheckFailed');
    }
  }

  function initializeSession() {
    managers.appStateManager.pushToState('authState', {_: 'authStateSignIn'});
    if(resumeServerLogin || resumeRegistration) {
      guestRestorePromise = Promise.resolve(false);
      setRestoringGuest(false);
      if(resumeServerLogin) {
        updateSignInValidity();
        void onSubmit();
      }
    } else {
      guestRestorePromise = restoreGuest();
      void guestRestorePromise.then(async(noGuest) => {
        if(cancelled) return;
        if(noGuest && autoGuest && guestSignUpAvailable && autoGuestPending()) {
          await startAutomaticGuest();
        } else {
          setAutoGuestPending(false);
        }
      });
    }
    loadAppConfig();
  }

  let appConfigRefused = false;
  function loadAppConfig() {
    appConfigRefused = false;
    usernameInput.dataset.privateAuthAppConfigState = 'pending';
    Promise.resolve(managers.apiManager.getAppConfig(true)).then((config) => {
      if(cancelled) return;
      usernameInput.dataset.privateAuthAppConfigState = 'resolved';
      registrationConfigLoaded = true;
      setUsernameAppConfig(config);
      // new limits send `input`, which is not the visitor's edit: the line about a link stays
      const refused = refusedLink();
      usernameField.setLengthLimits(config.username_max_length, config.username_min_length);
      displayNameField.setLengthLimits(config.display_name_max_length);
      setRefusedLink(refused);
      const mode = config.registration_mode;
      configuredRegistrationMode = mode === 'open' || mode === 'invite' ? mode : 'closed';
      usernameInput.dataset.privateAuthRegistrationMode = configuredRegistrationMode;
      setRegistrationMode(v1InviteLoadPending ? 'closed' :
        getEffectiveRegistrationMode());
      setTurnstileSiteKey(config.turnstile?.site_key);
      updateSignInValidity();
      updateRegistrationValidity();
      if(resumeRegistration && registrationMode() === 'closed' && !v1InviteLoadPending) {
        showError('registrationClosed');
      } else {
        const shouldStartInviteRegistration = !v1InviteLoadPending && registrationMode() === 'invite' && !!inviteSecretFromLink();
        if(shouldStartInviteRegistration) {
          inviteSecretField.setValueSilently(inviteSecretFromLink());
          setInviteSecretFromLinkShown(true);
        }
        if(resumeRegistration || shouldStartInviteRegistration) startRegistration();
        if(shouldStartInviteRegistration) {
          requestAnimationFrame(() => {
            if(!cancelled) usernameInput.focus();
          });
        }
      }
    }).catch((error: {type?: string}) => {
      log.error('loading the sign-in settings failed', error);
      if(!cancelled) {
        usernameInput.dataset.privateAuthAppConfigState = 'rejected';
        usernameInput.dataset.privateAuthRegistrationMode = 'closed';
        setRegistrationMode('closed');
        // At the server's limit the card stays as it is; "Next" says why, and asks again.
        appConfigRefused = isPrivateUsernameRateLimitError(error?.type);
        setRegistrationConfigUnavailable(!appConfigRefused);
      }
    });
  }

  onMount(() => {
    initializeSession();
    // back from the server field, focus returns to the link that opened it
    let restoreFocus = false;
    try {
      restoreFocus = window.sessionStorage.getItem(SERVER_RESTORE_FOCUS_KEY) === '1';
      window.sessionStorage.removeItem(SERVER_RESTORE_FOCUS_KEY);
    } catch(error) {
      console.error('Could not restore the focus', error);
    }
    if(restoreFocus && foot) {
      cancelFocus = focusWhenSettled(foot.button, () => !cancelled);
    } else if(!IS_TOUCH_SUPPORTED) {
      cancelFocus = focusWhenSettled(usernameInput, () => !cancelled);
    }
  });

  onCleanup(() => {
    cancelled = true;
    ++v1InviteDecodeRequest;
    turnstile.cancel();
    activeIdentifier = '';
    setPendingPasswordUser(undefined);
    // the name that was sent stays on the outgoing card, shown while the next one loads
    if(!nameWaiting()) usernameField.setValueSilently('');
    displayNameField.setValueSilently('');
    inviteSecretField.setValueSilently('');
    passwordField.setValueSilently('');
    confirmPasswordField.setValueSilently('');
    cancelFocus?.();
  });

  return (
    <AuthCard
      class={styles.pageSignIn}
      hideActiveServer={!!server}
      header={
        <MediaHeader>
          <MediaHeader.Sticker
            class={styles.logoContainer}
            size={120}
            element={
              <img class={styles.logo} src="/assets/img/logo.svg" alt="" aria-hidden="true"/>
            }
          />
          <MediaHeader.Title>Teagram</MediaHeader.Title>
          <MediaHeader.Subtitle class="secondary">
            {creatingAccount() ? i18n('Teagram.Registration.Subtitle') : 'Sign in with your username'}
          </MediaHeader.Subtitle>
        </MediaHeader>
      }
    >
      <ServerSelectionField>
        {!autoGuestPending() && (
          <>
            {usernameField.container}
            {creatingAccount() && (
              <>
                <p
                  id="registration-username-status"
                  class={isUsernameStatusError() ? styles.registrationFieldStatusError : styles.registrationFieldStatus}
                  role={isUsernameStatusError() ? 'alert' : 'status'}
                >
                  {usernameStatusText()}
                </p>
                <div class={styles.registrationFields}>
                  {displayNameField.container}
                  <p id="registration-display-name-status" class={styles.registrationFieldStatus} role="status">
                    {displayNameEntered() ? '' : i18n('Teagram.Registration.InvalidDisplayName')}
                  </p>
                  {registrationMode() === 'invite' && inviteSecretField.container}
                  {registrationMode() === 'invite' && (
                    <p
                      id="registration-invite-secret-status"
                      class={['invalidInvite', 'malformedInvite', 'inviteHostMismatch'].includes(error() || '') ? styles.registrationFieldStatusError : styles.registrationFieldStatus}
                      role={['invalidInvite', 'malformedInvite', 'inviteHostMismatch'].includes(error() || '') ? 'alert' : 'status'}
                    >
                      {error() === 'inviteHostMismatch' ? i18n('Teagram.Registration.InviteHostMismatch', [inviteHostMismatch() || '']) :
                        error() === 'invalidInvite' ? i18n('Teagram.Registration.InvalidInvite') :
                        error() === 'malformedInvite' ? i18n('Teagram.Registration.InviteMalformed') :
                          inviteSecretFromLinkShown() ? i18n('Teagram.Registration.InviteFromLink') :
                            inviteSecretEntered() ? '' : i18n('Teagram.Registration.InviteRequired')}
                    </p>
                  )}
                  {passwordField.container}
                  {confirmPasswordField.container}
                  <p
                    id="registration-confirm-password-status"
                    class={isConfirmPasswordStatusError() ? styles.registrationFieldStatusError : styles.registrationFieldStatus}
                    role={isConfirmPasswordStatusError() ? 'alert' : 'status'}
                  >
                    {confirmPasswordStatusText()}
                  </p>
                </div>
              </>
            )}
          </>
        )}
        <Show when={turnstile.challenge()} keyed>
          {(challenge) => <TurnstileChallenge {...challenge}/>}
        </Show>
        {autoGuestPending() && (
          <div class={styles.guestLoading} role="status" aria-live="polite">
            {i18n(restoringGuest() ? 'Teagram.Guest.Restoring' : 'Teagram.Guest.Creating')}
          </div>
        )}
        {error() && !(creatingAccount() && isInlineRegistrationError()) && <div class={styles.errorLabel} role="alert">{errorContent()}</div>}
        {registrationConfigUnavailable() && !creatingAccount() && (
          <div class={styles.registrationConfigError} role="status">
            {i18n('Teagram.Registration.ConfigNetwork')}
          </div>
        )}
        {termsDeclined() && (
          <div class={styles.registrationConfigError} role="status">
            {i18n('Teagram.Terms.Declined')}
          </div>
        )}
        <RefusedServerLinkLine link={refusedLink()} host={server?.host}/>
        {restoringGuest() && !creatingAccount() && !autoGuestPending() && (
          <div class={styles.guestLoading} role="status" aria-live="polite">
            {i18n('Teagram.Guest.Restoring')}
          </div>
        )}
        {guestSignUpAvailable && (
          <p class={styles.guestDisclosure}>{i18n('Teagram.Guest.Disclosure')}</p>
        )}
        {!autoGuestPending() && showDemoGuestNotice && (
          <p class={styles.guestDisclosure}>
            {i18n('Teagram.Demo.Banner.Title')}{' '}
            {i18n('Teagram.Demo.Banner.Description')}{' '}
            <a href="https://web.teagram.io" target="_blank" rel="noopener noreferrer">web.teagram.io</a>
          </p>
        )}
        {!autoGuestPending() && <div class={styles.registrationActions}>
          {!creatingAccount() ? (
            <>
              <Button
                class={classNames(guestSignUpAvailable ? 'btn-secondary' : 'btn-primary btn-color-primary',
                  underWay() && styles.serverSelectionProgress)}
                disabled={!underWay() && (!hasValidInput() || guestSubmitting())}
                aria-disabled={underWay() ? 'true' : undefined}
                ref={(element) => element.dataset.handOver = 'next'}
                onClick={onSubmit}
              >
                {underWay() ? waitingLabel() : 'Next'}
              </Button>
              {guestSignUpAvailable && (
                <Button
                  class="btn-primary btn-color-primary"
                  aria-label={(guestSubmitting() ? i18n('Teagram.Guest.Creating') :
                    i18n(autoGuest ? 'Teagram.Guest.StartNew' : 'Teagram.Guest.Try')).textContent || 'Try it as a guest'}
                  disabled={underWay() || guestSubmitting() || restoringGuest()}
                  ref={(element) => guestSignUpButton = element}
                  onClick={tryAsGuest}
                >
                  {guestSubmitting() ? i18n('Teagram.Guest.Creating') : i18n(autoGuest ? 'Teagram.Guest.StartNew' : 'Teagram.Guest.Try')}
                </Button>
              )}
              {registrationMode() !== 'closed' && (
                <Button class="btn-secondary" disabled={underWay() || guestSubmitting()} onClick={pressCreateAccount}>
                  {i18n('Teagram.Registration.CreateAccount')}
                </Button>
              )}
            </>
          ) : (
            <>
              <Button
                class={classNames('btn-primary btn-color-primary', underWay() && styles.serverSelectionProgress)}
                disabled={!underWay() && (!hasValidRegistrationInput() || guestSubmitting())}
                aria-disabled={underWay() ? 'true' : undefined}
                ref={(element) => registrationCreateButton = element}
                onClick={onSubmit}
              >
                {underWay() ? waitingLabel() : i18n('Teagram.Registration.CreateAccount')}
              </Button>
              {!pendingPasswordUser() && (
                <Button class="btn-secondary" disabled={underWay() || guestSubmitting()} onClick={returnToSignIn}>
                  {i18n('Teagram.Registration.SignIn')}
                </Button>
              )}
            </>
          )}
        </div>}
        {!autoGuestPending() && !creatingAccount() && getCurrentAccount() === 1 && <LanguageChangeButton />}
        {!autoGuestPending() && !creatingAccount() && foot?.element}
      </ServerSelectionField>
    </AuthCard>
  );
}
