import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import {refuseServerLink} from '@helpers/refusedServerLink';

const mocks = vi.hoisted(() => ({
  parsingInvite: undefined as Promise<void>,
  accountNumber: 1,
  invokeApi: vi.fn(),
  allowKeyExchange: vi.fn(),
  recoverUnknownAuthKey: vi.fn(),
  getAppConfig: vi.fn(),
  updatePasswordSettings: vi.fn(),
  setUser: vi.fn(),
  pushToState: vi.fn(),
  navigate: vi.fn(),
  toIm: vi.fn(),
  createGuest: vi.fn(),
  reauthenticateGuest: vi.fn(),
  guestLifecycleOptions: vi.fn(),
  toastNew: vi.fn(),
  handleSignedInInviteLink: vi.fn(),
  loadFragmentLinks: vi.fn(),
  decodeV1InviteSecret: vi.fn(),
  restorePrivateUsernameV1InviteSecretForRetry: vi.fn()
}));

vi.mock('@helpers/themeController', () => ({default: {setThemeListener: vi.fn()}}));
// a pasted invite can be held while it is parsed
vi.mock('@/pages/privateUsernameInviteParse', async(importOriginal) => {
  const actual = await importOriginal<typeof import('@/pages/privateUsernameInviteParse')>();
  return {...actual, parsePrivateUsernameInvite: async(value: string) => {
    await mocks.parsingInvite;
    return actual.parsePrivateUsernameInvite(value);
  }};
});
vi.mock('@helpers/loadFragmentLinks', async(importOriginal) => ({
  ...await importOriginal<typeof import('@helpers/loadFragmentLinks')>(),
  loadFragmentLinks: mocks.loadFragmentLinks
}));

vi.mock('@/pages/authFlow', () => ({
  useAuthFlow: () => ({
    accountNumber: mocks.accountNumber,
    managers: {
      apiManager: {
        invokeApi: mocks.invokeApi,
        allowKeyExchange: mocks.allowKeyExchange,
        recoverUnknownAuthKey: mocks.recoverUnknownAuthKey,
        getAppConfig: mocks.getAppConfig,
        setUser: mocks.setUser
      },
      passwordManager: {updateSettings: mocks.updatePasswordSettings},
      appStateManager: {pushToState: mocks.pushToState}
    },
    navigate: mocks.navigate,
    toIm: mocks.toIm
  })
}));

vi.mock('@components/buttonTsx', () => ({
  default: (props: any) => (
    <button ref={props.ref} class={props.class} type={props.type} aria-label={props['aria-label']} aria-disabled={props['aria-disabled']} disabled={props.disabled} onClick={props.onClick}>
      {props.children ?? props.text}
    </button>
  )
}));

vi.mock('@lib/guestAccountLifecycle', () => ({
  createCurrentGuestAccountLifecycle: (_managers: unknown, options: unknown) => {
    mocks.guestLifecycleOptions(options);
    return {create: mocks.createGuest, reauthenticate: mocks.reauthenticateGuest};
  }
}));
vi.mock('@/pages/privateUsernameInviteFlow', () => ({
  handleSignedInInviteLink: mocks.handleSignedInInviteLink
}));

vi.mock('@components/mediaHeader', () => {
  const Header = (props: any) => <header>{props.children}</header>;
  Header.Sticker = (props: any) => <div>{props.element}</div>;
  Header.Title = (props: any) => <h1>{props.children}</h1>;
  Header.Subtitle = (props: any) => <p id={props.id}>{props.children}</p>;
  return {default: Header};
});

vi.mock('@components/languageChangeButton', () => ({default: (): null => null}));
vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));
vi.mock('@lib/langPack', async(importOriginal) => {
  const actual = await importOriginal<typeof import('@lib/langPack')>();
  return {
    ...actual,
    _i18n: (element: HTMLElement, key: string) => {
      element.textContent = key === 'Teagram.Server.Placeholder' || key === 'Teagram.ServerSelection.HostPlaceholder' ? 'your.server.host' :
        key === 'Teagram.Server.Address' ? 'Server address' : key;
      return element;
    },
    i18n: (key: string, args?: unknown[]) => {
    const copy: Record<string, string> = {
      'Teagram.Registration.CreateAccount': 'Create account',
      'Teagram.Registration.SignIn': 'Sign in',
      'Teagram.Registration.Subtitle': 'Create your account',
      'Teagram.Registration.DisplayName': 'Display name',
      'Teagram.Registration.Password': 'Password',
      'Teagram.Registration.ConfirmPassword': 'Confirm password',
      'Teagram.Registration.InviteSecret': 'Invite link or code',
      'Teagram.Registration.PasswordMismatch': 'Those passwords don\'t match.',
      'Teagram.Registration.UsernameHint': 'Use 2–32 characters, start with a letter, and use letters, numbers, or underscores.',
      'Teagram.Registration.UsernameTooShort': 'Use at least 2 characters.',
      'Teagram.Registration.UsernameTooLong': 'Use no more than 32 characters.',
      'Teagram.Registration.UsernameStart': 'Start with a letter.',
      'Teagram.Registration.UsernameCharacters': 'Use letters, numbers, and underscores only.',
      'Teagram.Registration.UsernameTaken': 'That username is taken.',
      'Teagram.Registration.InvalidUsername': 'Choose a valid username.',
      'Teagram.Registration.InvalidDisplayName': 'Enter a display name.',
      'Teagram.Registration.InvalidInvite': 'This invite can\'t be used. Ask whoever invited you for a new one.',
      'Teagram.Registration.InviteHostMismatch': `This invite is for ${args?.[0]}; use that server instead.`,
      'Teagram.Registration.InviteRequired': 'Paste the invite link or code you were sent.',
      'Teagram.Registration.InviteFromLink': 'Filled in from your invite link.',
      'Teagram.Registration.InviteMalformed': 'That\'s not a complete invite link or code. Copy the whole link and paste it again.',
      'Teagram.Registration.ConfirmPasswordRequired': 'Enter your password again.',
      'Teagram.Registration.PasswordMatch': 'Passwords match.',
      'Teagram.Registration.Closed': 'Account creation is closed on this server.',
      'Teagram.Registration.Network': 'Unable to create your account. Try again.',
      'Teagram.Registration.PasswordNetwork': 'Unable to set your password. Try again.',
      'Teagram.Registration.ConfigNetwork': 'Unable to check whether account creation is available.',
      'Teagram.Invite.RetryUnavailable': 'Invite storage is unavailable. Open the original invite link again to try again.',
      'Teagram.Server.Address': 'Server address',
      'Teagram.Server.Placeholder': 'your.server.host',
      'Teagram.Server.UseAnother': 'Use another server',
      'Teagram.Server.TryAgain': 'Try again',
      'Teagram.Server.Checking': 'Checking…',
      'Teagram.Server.Connecting': 'Connecting…',
      'Teagram.ServerSelection.Host': 'Server host',
      'Teagram.ServerSelection.HostPlaceholder': 'your.server.host',
      'Teagram.ServerSelection.Notice': 'The server operator can read all non-secret chats. Choose a server you trust. Your account and stored data stay with the server you select.',
      'Teagram.ServerSelection.Continue': 'Continue',
      'Teagram.ServerSelection.Checking': 'Checking…',
      'Teagram.Guest.Try': 'Try it as a guest',
      'Teagram.Guest.StartNew': 'Start a new guest',
      'Teagram.Demo.Banner.Title': 'Demo server: you\'re a guest.',
      'Teagram.Demo.Banner.Description': 'Everything is wiped every week. Use your own server at',
      'Teagram.Demo.ResetNotice': 'The demo was reset this week, so you have a new guest account.',
      'Teagram.Guest.Creating': 'Creating a guest account…',
      'Teagram.Guest.Disclosure': 'Your guest account is wiped weekly, is lost after you sign out or clear browser data, and is visible to the server operator.',
      'Teagram.Guest.Flood': 'Guest sign-up is temporarily limited for this network. Try again later.',
      'Teagram.Guest.FloodWait': 'Guest sign-up is temporarily limited for this network. Try again in %1$s.',
      'Teagram.Guest.RestoreFlood': 'Guest sign-in is temporarily limited for this network. Try again later.',
      'Teagram.Guest.RestoreFloodWait': 'Guest sign-in is temporarily limited for this network. Try again in %1$s.',
      'Teagram.Guest.RestoreNetwork': 'Unable to sign you back into your guest account. Check your connection and try again.',
      'Teagram.Guest.Unrecoverable': 'This guest account can\'t be recovered. Use a different account.',
      'Teagram.Guest.Network': 'Unable to create your guest account. Check your connection and try again.',
      'Teagram.Guest.ContextChanged': 'Your account or server changed. Start the guest sign-in again.',
      'Teagram.Guest.AccountInUse': 'This account is already in use. Sign out before creating a guest account.',
      'Teagram.Guest.Collision': 'Guest sign-up couldn\'t find an available username. Try again.',
      'Teagram.Registration.SecurityCheckRetry': 'Try again',
      'Teagram.Registration.SecurityCheckFailed': 'The security check failed. Try again.',
      'Teagram.Registration.SecurityCheckExpired': 'The security check expired. Try again.',
      'Teagram.Registration.SecurityCheckUnavailable': 'The security check couldn\'t load. Try again.',
      'Teagram.Registration.SecurityCheckLoading': 'Loading security check…'
    };
    const span = document.createElement('span');
    span.textContent = (copy[key] || key).replace('%1$s', String(args?.[0] ?? ''));
      return span;
    }
  };
});
const touchEnv = vi.hoisted(() => ({supported: true}));
vi.mock('@environment/touchSupport', () => ({
  get default() {
    return touchEnv.supported;
  }
}));
vi.mock('@helpers/dom/focusWhenConnected', () => ({default: vi.fn(() => () => {})}));
vi.mock('@lib/accounts/getCurrentAccount', () => ({getCurrentAccount: () => 1}));
vi.mock('@lib/customEmoji/renderer', () => ({
  CustomEmojiRendererElement: {create: vi.fn()}
}));
vi.mock('@lib/richTextProcessor/wrapRichText', () => ({
  createCustomFiller: vi.fn(),
  insertCustomFillers: vi.fn(),
  default: vi.fn()
}));

import PrivateSignInCard from '@/pages/cards/PrivateSignInCard';
import appNavigationController from '@components/appNavigationController';
import {clearPrivateUsernameLogin, isPrivateUsernameLogin} from '@/pages/privateUsernameLoginState';
import {
  capturePrivateUsernameInviteSecretFromFragment,
  restorePrivateUsernameV1InviteFragment,
  takePrivateUsernameInviteSecretFromFragment,
  takePrivateUsernameV1InviteFragment,
  storePrivateUsernameInviteSecretForAccountSwitch
} from '@/pages/privateUsernameInvite';
import {takePrivateUsernameV1InviteForPassword, takePrivateUsernameV1InviteSecretForPassword} from '@/pages/privateUsernameInvitePasswordHandoff';
import {parsePrivateUsernameInviteSecret} from '@/pages/privateUsernameInviteParse';
import {decodeV1InviteSecret} from '@/lib/fragmentLink';
import {capturePrivateUsernameInviteFragment, getCapturedPrivateUsernameInvite} from '@helpers/capturePrivateUsernameInvite';
import {getRefusedServerLink, refuseOpenedLinks, subscribeToRefusedServerLink} from '@helpers/refusedServerLink';
import {createBootSignInCard} from '@/pages/bootSignInCard';

// Mirrors page startup: capture and clear the fragment before the auth card decodes it on demand.
const captureV1InviteSecret = () => {
  capturePrivateUsernameInviteSecretFromFragment();
};
import {chatLink, encodeFragmentLink, inviteLink} from '@/tests/helpers/fragmentLink';
import {
  SERVER_CHOICE_KEY,
  SERVER_LOGIN_USERNAME_KEY,
  SERVER_PINS_KEY,
  SERVER_REGISTER_AFTER_SELECTION_KEY,
  SERVER_USERNAME_DRAFT_KEY,
  setServerSelectionAction
} from '@config/serverSelection';
import type {ServerSelectionAction} from '@config/serverSelection';

const SENT_CODE = {
  _: 'auth.sentCode',
  phone_code_hash: 'mock-code-hash',
  type: {_ : 'auth.sentCodeTypeApp', length: 5},
  timeout: 60
};
const USERNAME = 'Alice_123';

function serverAction(host: string) {
  return {host, change: vi.fn(() => true)} satisfies ServerSelectionAction;
}

const button = (label: string) => [...document.querySelectorAll('button')].find((element) => element.textContent === label);
const footLink = () => button('Use another server');

describe('private username sign-in card', () => {
  let dispose: VoidFunction;
  let storageWrites: ReturnType<typeof vi.spyOn>[];
  let consoleError: ReturnType<typeof vi.spyOn>;
  let turnstileCallbacks: {action: 'signin' | 'signup', callback: (token: string) => void, 'expired-callback': () => void};
  let turnstileReset: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mocks.accountNumber = 1;
    mocks.parsingInvite = undefined;
    takePrivateUsernameV1InviteForPassword();
    setServerSelectionAction(undefined);
    sessionStorage.removeItem(SERVER_LOGIN_USERNAME_KEY);
    sessionStorage.removeItem(SERVER_REGISTER_AFTER_SELECTION_KEY);
    sessionStorage.removeItem(SERVER_USERNAME_DRAFT_KEY);
    sessionStorage.removeItem('teagram-invite-secret');
    localStorage.removeItem(SERVER_CHOICE_KEY);
    mocks.invokeApi.mockReset();
    mocks.allowKeyExchange.mockReset();
    mocks.recoverUnknownAuthKey.mockReset();
    mocks.getAppConfig.mockReset().mockResolvedValue({registration_mode: 'closed'});
    mocks.updatePasswordSettings.mockReset();
    mocks.setUser.mockReset();
    mocks.pushToState.mockReset();
    mocks.navigate.mockReset();
    mocks.toIm.mockReset();
    mocks.createGuest.mockReset().mockResolvedValue({kind: 'error', errorType: 'NETWORK_ERROR'});
    mocks.reauthenticateGuest.mockReset().mockResolvedValue({kind: 'noGuest'});
    mocks.guestLifecycleOptions.mockReset();
    mocks.toastNew.mockReset();
    mocks.handleSignedInInviteLink.mockReset();
    mocks.decodeV1InviteSecret.mockReset().mockReturnValue('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');
    mocks.restorePrivateUsernameV1InviteSecretForRetry.mockReset().mockReturnValue(true);
    mocks.loadFragmentLinks.mockReset().mockResolvedValue({
      decodeV1InviteSecret: mocks.decodeV1InviteSecret,
      restorePrivateUsernameV1InviteSecretForRetry: mocks.restorePrivateUsernameV1InviteSecretForRetry,
      handleSignedInInviteLink: mocks.handleSignedInInviteLink
    });
    delete (window as any).__TEAGRAM_ACTIVE_GUEST_SIGN_UP__;
    (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ = 'demo.teagram.io';
    delete (window as any).__TEAGRAM_AUTO_GUEST__;
    delete (window as any).__TEAGRAM_ACTIVE_TURNSTILE_SITE_KEY__;
    localStorage.removeItem('teagram.auto-guest-attempted.v1');
    localStorage.removeItem('teagram.auto-guest-reset-notice.v1');
    turnstileCallbacks = undefined as any;
    turnstileReset = vi.fn();
    vi.stubGlobal('turnstile', {
      render: vi.fn((_container: HTMLElement, callbacks: {action: 'signin' | 'signup', callback: (token: string) => void, 'expired-callback': () => void}) => {
        turnstileCallbacks = callbacks;
        return 'test-widget';
      }),
      reset: turnstileReset,
      remove: vi.fn()
    });
    clearPrivateUsernameLogin();
    storageWrites = [
      vi.spyOn(Storage.prototype, 'setItem'),
      vi.spyOn(Storage.prototype, 'removeItem')
    ];
    consoleError = vi.spyOn(console, 'error');
  });

  afterEach(() => {
    setServerSelectionAction(undefined);
    sessionStorage.removeItem(SERVER_LOGIN_USERNAME_KEY);
    sessionStorage.removeItem(SERVER_REGISTER_AFTER_SELECTION_KEY);
    sessionStorage.removeItem(SERVER_USERNAME_DRAFT_KEY);
    sessionStorage.removeItem('teagram-invite-secret');
    takePrivateUsernameV1InviteFragment();
    dispose?.();
    dispose = undefined;
    clearPrivateUsernameLogin();
    delete (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__;
    storageWrites.forEach((spy) => spy.mockRestore());
    localStorage.removeItem('teagram.auto-guest-attempted.v1');
    localStorage.removeItem('teagram.auto-guest-reset-notice.v1');
    consoleError.mockRestore();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  function mount() {
    dispose = render(() => <PrivateSignInCard spec={{name: 'signIn'}}/>, document.body);
    return document.querySelector('input[aria-label="Username"]') as HTMLInputElement;
  }

  async function flushAuthFlow() {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  it('keeps the line about a refused link as the typed name is handed over, until the visitor edits it', async() => {
    const host = 'server.teagram.io';
    (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ = host;
    setServerSelectionAction(serverAction(host));
    refuseServerLink('Teagram.Server.LinkUnopened', host);
    const early = createBootSignInCard((key) => [key], {submit: vi.fn()});
    early.username = USERNAME;
    document.body.classList.add('has-auth-pages');
    early.show();
    const app = document.createElement('main');
    app.id = 'auth-pages';
    document.body.append(app);
    dispose = render(() => <PrivateSignInCard spec={{name: 'signIn'}}/>, app);

    early.handOver(() => false);
    await flushAuthFlow();

    const input = app.querySelector<HTMLInputElement>('input[aria-label="Username"]');
    expect(early.gone).toBe(true);
    expect(input.value).toBe(USERNAME);
    expect(app.textContent).toContain('Teagram.Server.LinkUnopened');

    input.value = 'Bobby_123';
    input.dispatchEvent(new Event('input', {bubbles: true}));
    expect(app.textContent).not.toContain('Teagram.Server.LinkUnopened');
    document.body.classList.remove('has-auth-pages');
  });

  it('keeps the focus on "Next" as it takes over, without submitting', async() => {
    const early = createBootSignInCard((key) => [key], {submit: vi.fn()});
    early.update({});
    early.username = USERNAME;
    document.body.classList.add('has-auth-pages');
    early.show();
    document.querySelector<HTMLButtonElement>('[data-hand-over="next"]').focus();
    const app = document.createElement('main');
    app.id = 'auth-pages';
    document.body.append(app);
    dispose = render(() => <PrivateSignInCard spec={{name: 'signIn'}}/>, app);

    early.handOver(() => false);
    await new Promise((resolve) => setTimeout(resolve, 150));

    const next = [...app.querySelectorAll('button')].find((button) => button.textContent === 'Next');
    expect(early.gone).toBe(true);
    expect(document.activeElement).toBe(next);
    expect(mocks.invokeApi).not.toHaveBeenCalled();
    document.body.classList.remove('has-auth-pages');
  });

  it('rejects an empty username without an authentication call', () => {
    const input = mount();
    input.value = '';
    input.dispatchEvent(new Event('input', {bubbles: true}));

    const next = document.querySelector('button') as HTMLButtonElement;
    expect(input.type).toBe('text');
    expect(input.autocomplete).toBe('off');
    expect(input.name).toBe('');
    expect(next.disabled).toBe(true);
    input.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}));
    next.click();

    expect(mocks.invokeApi).not.toHaveBeenCalled();
    expect(mocks.pushToState).toHaveBeenCalledWith('authState', {_: 'authStateSignIn'});
  });

  it('uses appConfig username rules for sign-in validation', async() => {
    mocks.getAppConfig.mockResolvedValue({
      registration_mode: 'closed',
      username_min_length: 2,
      username_max_length: 4,
      username_pattern: '^[a-z][a-z0-9_]{1,3}$'
    });
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockRejectedValueOnce({type: 'SESSION_PASSWORD_NEEDED'});
    const input = mount();
    await vi.waitFor(() => expect(mocks.getAppConfig).toHaveBeenCalledOnce());
    const next = document.querySelector('button') as HTMLButtonElement;
    const setUsername = (value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input', {bubbles: true}));
    };

    setUsername('a');
    expect(next.disabled).toBe(true);
    setUsername('1a');
    expect(next.disabled).toBe(true);
    setUsername('abcde');
    expect(next.disabled).toBe(true);
    setUsername('ab');
    expect(next.disabled).toBe(false);
    next.click();

    await vi.waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({name: 'password'}));
    expect(mocks.invokeApi).toHaveBeenCalledWith('auth.sendCode', expect.objectContaining({phone_number: 'ab'}), {
      authKeyRecovery: true
    });
  });

  it('keeps the submitted username visible and read-only while the card works', async() => {
    mocks.getAppConfig.mockResolvedValue({
      registration_mode: 'closed',
      username_min_length: 2,
      username_max_length: 32,
      username_pattern: '^[a-zA-Z][a-zA-Z0-9_]{1,31}$'
    });
    mocks.invokeApi.mockImplementation(() => new Promise(() => {}));
    const input = mount();
    await vi.waitFor(() => expect(mocks.getAppConfig).toHaveBeenCalledOnce());

    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    expect(input.dataset.privateAuthHasValidInput).toBe('true');

    const next = document.querySelector('button') as HTMLButtonElement;
    expect(next.disabled).toBe(false);
    next.click();

    await vi.waitFor(() => expect(next.textContent).toBe('Please wait…'));
    expect(input.value).toBe(USERNAME);
    expect(input.readOnly).toBe(true);
    expect(input.disabled).toBe(false);
    expect(input.dataset.privateAuthHasValidInput).toBe('false');
  });

  it('uses appConfig username rules and generic feedback while registering', async() => {
    mocks.getAppConfig.mockResolvedValue({
      registration_mode: 'open',
      username_min_length: 2,
      username_max_length: 4,
      username_pattern: '^a[a-z0-9_]{1,3}$'
    });
    const input = mount();
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true));
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    const status = document.getElementById('registration-username-status');
    expect(status?.textContent).toBe('');

    input.value = 'a';
    input.dispatchEvent(new Event('input', {bubbles: true}));
    expect(status?.textContent).toBe('Choose a valid username.');

    input.value = 'ab';
    input.dispatchEvent(new Event('input', {bubbles: true}));
    expect(status?.textContent).toBe('');
    expect(input.getAttribute('aria-invalid')).not.toBe('true');

    input.value = 'a-b';
    input.dispatchEvent(new Event('input', {bubbles: true}));
    expect(status?.textContent).toBe('Choose a valid username.');
  });

  it('uses appConfig display-name maximum when enabling registration', async() => {
    mocks.getAppConfig.mockResolvedValue({
      registration_mode: 'open',
      username_min_length: 2,
      username_max_length: 32,
      username_pattern: '^[a-zA-Z][a-zA-Z0-9_]{1,31}$',
      display_name_max_length: 4
    });
    const username = mount();
    await vi.waitFor(() => expect(mocks.getAppConfig).toHaveBeenCalledOnce());
    const createAccount = () => Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Create account') as HTMLButtonElement;
    createAccount().click();

    const fill = (label: string, value: string) => {
      const field = document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
      field.value = value;
      field.dispatchEvent(new Event('input', {bubbles: true}));
      return field;
    };
    fill('Username', 'ab');
    const displayName = fill('Display name', '12345');
    fill('Password', 'StrongPassword123');
    fill('Confirm password', 'StrongPassword123');

    expect(displayName.classList.contains('error')).toBe(true);
    expect(createAccount().disabled).toBe(true);
    fill('Display name', '1234');
    expect(createAccount().disabled).toBe(false);
  });

  it('shows the server username error when appConfig omits username rules', async() => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockRejectedValueOnce({type: 'USERNAME_INVALID'});
    const input = mount();
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true));
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    const fill = (label: string, value: string) => {
      const field = document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
      field.value = value;
      field.dispatchEvent(new Event('input', {bubbles: true}));
    };
    fill('Username', 'a');
    fill('Display name', 'Alice Example');
    fill('Password', 'StrongPassword123');
    fill('Confirm password', 'StrongPassword123');
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe('Choose a valid username.'));
    expect(mocks.invokeApi).toHaveBeenNthCalledWith(3, 'auth.signUp', expect.objectContaining({phone_number: 'a'}), {
      authKeyRecovery: true
    });
  });

  it('explains why Create is disabled while required registration fields are empty', async() => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    mount();
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true));
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();
    const create = Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement;

    expect(create.disabled).toBe(true);
    expect(document.getElementById('registration-username-status')?.textContent).toBe('');
    expect(document.getElementById('registration-display-name-status')?.textContent).toBe('Enter a display name.');
    expect(document.getElementById('registration-password-status')).toBeNull();
    expect(document.getElementById('registration-password-rules')).toBeNull();
    expect(document.getElementById('registration-confirm-password-status')?.textContent).toBe('Enter your password again.');
    expect(mocks.invokeApi).not.toHaveBeenCalled();
  });

  it('requires matching passwords without adding a client-side length or strength rule', async() => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    mount();
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true));
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    const username = document.querySelector('input[aria-label="Username"]') as HTMLInputElement;
    const displayName = document.querySelector('input[aria-label="Display name"]') as HTMLInputElement;
    const password = document.querySelector('input[aria-label="Password"]') as HTMLInputElement;
    const confirmPassword = document.querySelector('input[aria-label="Confirm password"]') as HTMLInputElement;
    const create = Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement;
    const setValue = (input: HTMLInputElement, value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input', {bubbles: true}));
    };

    expect(document.getElementById('registration-password-rules')).toBeNull();
    expect(document.getElementById('registration-password-status')).toBeNull();
    expect(document.getElementById('registration-confirm-password-status')?.textContent).toBe('Enter your password again.');

    setValue(username, 'adam');
    setValue(displayName, 'Alice Example');
    expect(document.getElementById('registration-password-rules')).toBeNull();
    expect(document.getElementById('registration-password-status')).toBeNull();
    setValue(password, 'x');
    expect(document.getElementById('registration-confirm-password-status')?.textContent).toBe('Enter your password again.');
    setValue(confirmPassword, 'y');
    expect(document.getElementById('registration-confirm-password-status')?.textContent).toBe('Those passwords don\'t match.');
    expect(create.disabled).toBe(true);

    setValue(confirmPassword, 'x');
    expect(document.getElementById('registration-confirm-password-status')?.textContent).toBe('Passwords match.');
    expect(create.disabled).toBe(false);
  });

  it('shows a taken username beside the username field after submit', async() => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockRejectedValueOnce({type: 'USERNAME_OCCUPIED'});
    mount();
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true));
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    const username = document.querySelector('input[aria-label="Username"]') as HTMLInputElement;
    const displayName = document.querySelector('input[aria-label="Display name"]') as HTMLInputElement;
    const password = document.querySelector('input[aria-label="Password"]') as HTMLInputElement;
    const confirmPassword = document.querySelector('input[aria-label="Confirm password"]') as HTMLInputElement;
    const setValue = (input: HTMLInputElement, value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input', {bubbles: true}));
    };
    setValue(username, USERNAME);
    setValue(displayName, 'Alice Example');
    setValue(password, 'x');
    setValue(confirmPassword, 'x');
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(document.getElementById('registration-username-status')?.textContent).toBe('That username is taken.'));
    expect(username.getAttribute('aria-invalid')).toBe('true');
    expect(mocks.invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode', 'auth.signIn', 'auth.signUp']);
  });

  it('shows a reserved username rejection inline under the username field', async() => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockRejectedValueOnce({type: 'USERNAME_INVALID'});
    mount();
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true));
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    const username = document.querySelector('input[aria-label="Username"]') as HTMLInputElement;
    const fill = (label: string, value: string) => {
      const input = document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input', {bubbles: true}));
    };
    fill('Username', 'admin');
    fill('Display name', 'Alice Example');
    fill('Password', 'x');
    fill('Confirm password', 'x');
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(document.getElementById('registration-username-status')?.textContent).toBe('Choose a valid username.'));
    expect(username.getAttribute('aria-invalid')).toBe('true');
    expect(mocks.invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode', 'auth.signIn', 'auth.signUp']);
  });

  it('sends a username carried across the reload only to the server it was typed for', async() => {
    sessionStorage.setItem(SERVER_LOGIN_USERNAME_KEY, JSON.stringify({host: 'second-server.example', username: USERNAME}));
    setServerSelectionAction(serverAction('second-server.example'));
    mocks.invokeApi.mockResolvedValueOnce(SENT_CODE).mockRejectedValueOnce({type: 'SESSION_PASSWORD_NEEDED'});

    const input = mount();

    await vi.waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({name: 'password'}));
    expect(input.value).toBe(USERNAME);
    expect(sessionStorage.getItem(SERVER_LOGIN_USERNAME_KEY)).toBeNull();
  });

  it('says that a kept username could not be read', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sessionStorage.setItem(SERVER_USERNAME_DRAFT_KEY, '{');
    setServerSelectionAction(serverAction('second-server.example'));

    const input = mount();
    await flushAuthFlow();

    expect(input.value).toBe('');
    expect(document.body.textContent).toContain('Teagram.Server.SaveFailed');
  });

  it('empties a username typed for another server and sends nothing', async() => {
    sessionStorage.setItem(SERVER_LOGIN_USERNAME_KEY, JSON.stringify({host: 'example.org', username: USERNAME}));
    setServerSelectionAction(serverAction('web.teagram.io'));

    const input = mount();
    await flushAuthFlow();

    expect(input.value).toBe('');
    expect(mocks.invokeApi).not.toHaveBeenCalled();
  });

  it.each(['web.teagram.io', 'server.teagram.io'])('shows no server field on Teagram\'s server as %s', (host) => {
    setServerSelectionAction(serverAction(host));

    mount();

    expect(document.querySelector('input[aria-label="Server address"]')).toBeNull();
    expect(footLink()?.textContent).toBe('Use another server');
    const controls = [...document.querySelectorAll('input, button')];
    expect(controls[controls.length - 1]).toBe(footLink());
  });

  it('keeps another server\'s name on the card, read-only, on every step of the form', async() => {
    const action = serverAction('second-server.example');
    setServerSelectionAction(action);
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    mount();

    const serverInput = document.querySelector<HTMLInputElement>('input[aria-label="Server address"]')!;
    expect(serverInput.readOnly).toBe(true);
    expect(serverInput.value).toBe('second-server.example');
    footLink().click();
    expect(action.change).toHaveBeenCalledOnce();

    await vi.waitFor(() => expect(button('Create account')).toBeTruthy());
    button('Create account').click();
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Server address"]')?.readOnly).toBe(true);
    expect(footLink()).toBeUndefined();
  });

  it('says so on the card when the other choice cannot be prepared', async() => {
    const action = serverAction('web.teagram.io');
    action.change.mockReturnValue(false);
    setServerSelectionAction(action);
    mount();

    footLink().click();

    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe('Teagram.Server.SaveFailed'));
  });

  it.each([
    ['before the app\'s card has taken the line', false],
    ['after the app\'s card has taken the line', true]
  ])('does not bring back a refused link the visitor typed past on the startup card %s', async(_name, mountedFirst) => {
    const host = 'server.teagram.io';
    (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ = host;
    setServerSelectionAction(serverAction(host));
    refuseServerLink('Teagram.Server.LinkUnopened', host);
    const early = createBootSignInCard((key) => [key], {submit: vi.fn()});
    early.update({refused: {key: 'Teagram.Server.LinkUnopened'}});
    document.body.classList.add('has-auth-pages');
    early.show();
    const app = document.createElement('main');
    app.id = 'auth-pages';
    const mountApp = () => {
      document.body.append(app);
      dispose = render(() => <PrivateSignInCard spec={{name: 'signIn'}}/>, app);
    };
    if(mountedFirst) {
      mountApp();
      expect(app.textContent).toContain('Teagram.Server.LinkUnopened');
    }

    const typed = document.querySelector<HTMLInputElement>('input[aria-label="Username"]');
    typed.value = USERNAME;
    typed.dispatchEvent(new Event('input', {bubbles: true}));
    if(!mountedFirst) mountApp();
    early.handOver(() => false);
    await flushAuthFlow();

    expect(early.gone).toBe(true);
    expect(app.querySelector<HTMLInputElement>('input[aria-label="Username"]').value).toBe(USERNAME);
    expect(app.textContent).not.toContain('Teagram.Server.LinkUnopened');
    document.body.classList.remove('has-auth-pages');
  });

  it('sends the name "Next" was pressed with, also while a guest is still being restored', async() => {
    let restored: (result: {kind: 'noGuest'}) => void;
    mocks.reauthenticateGuest.mockReturnValueOnce(new Promise((resolve) => restored = resolve));
    setServerSelectionAction(serverAction('web.teagram.io'));
    mocks.invokeApi.mockImplementation(() => new Promise(() => {}));
    const input = mount();
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));

    button('Next').click();

    expect(input.readOnly).toBe(true);
    await vi.waitFor(() => expect((footLink() as HTMLButtonElement).disabled).toBe(true));
    input.value = 'Someone_else';
    restored({kind: 'noGuest'});

    await vi.waitFor(() => expect(mocks.invokeApi).toHaveBeenCalled());
    expect(mocks.invokeApi.mock.calls[0].slice(0, 2)).toEqual(['auth.sendCode', expect.objectContaining({phone_number: USERNAME})]);
  });

  it('keeps "Next" under way while a guest is being restored, with registration open', async() => {
    let restored: (result: {kind: 'noGuest'}) => void;
    mocks.reauthenticateGuest.mockReturnValueOnce(new Promise((resolve) => restored = resolve));
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    setServerSelectionAction(serverAction('web.teagram.io'));
    mocks.invokeApi.mockImplementation(() => new Promise(() => {}));
    const input = mount();
    await vi.waitFor(() => expect(button('Create account')).toBeDefined());
    const create = button('Create account') as HTMLButtonElement;
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    const next = button('Next') as HTMLButtonElement;

    next.click();

    expect(next.getAttribute('aria-disabled')).toBe('true');
    expect(next.textContent).not.toBe('Next');
    expect(create.disabled).toBe(true);
    create.click();
    restored({kind: 'noGuest'});

    await vi.waitFor(() => expect(mocks.invokeApi).toHaveBeenCalled());
    expect(mocks.invokeApi.mock.calls[0].slice(0, 2)).toEqual(['auth.sendCode', expect.objectContaining({phone_number: USERNAME})]);
    expect(document.querySelector('[role="alert"]')?.textContent || '').toBe('');
  });

  it.each([
    ['is read before the guest restore answers', false],
    ['is read after the guest restore answered', true]
  ])('opens "Create account" and sends no name when an invite opened while "Next" waits %s', async(_name, readLate) => {
    const secret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    let restored: (result: {kind: 'noGuest'}) => void;
    let decoded: () => void;
    mocks.reauthenticateGuest.mockReturnValueOnce(new Promise((resolve) => restored = resolve));
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    if(readLate) {
      mocks.loadFragmentLinks.mockReturnValue(new Promise((resolve) => decoded = () => resolve({
        decodeV1InviteSecret: mocks.decodeV1InviteSecret
      })));
    }
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', 'default');
    setServerSelectionAction(serverAction('web.teagram.io'));
    mocks.invokeApi.mockImplementation(() => new Promise(() => {}));
    const input = mount();
    await vi.waitFor(() => expect(button('Create account')).toBeDefined());
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    button('Next').click();

    capturePrivateUsernameInviteFragment(encodeFragmentLink({type: 5, secret: Uint8Array.from({length: 32}, (_, index) => index)}));
    await flushAuthFlow();
    restored({kind: 'noGuest'});
    await flushAuthFlow();
    decoded?.();

    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>('input[aria-label="Invite link or code"]')?.value).toBe(secret));
    await flushAuthFlow();
    expect(document.querySelector('input[aria-label="Display name"]')).not.toBeNull();
    expect(input.readOnly).toBe(false);
    expect((button('Create account') as HTMLButtonElement).getAttribute('aria-disabled')).toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent || '').toBe('');
    expect(mocks.invokeApi).not.toHaveBeenCalled();
  });

  const INVITE_SECRET = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
  const openInvite = () => capturePrivateUsernameInviteFragment(
    encodeFragmentLink({type: 5, secret: Uint8Array.from({length: 32}, (_, index) => index)})
  );
  const inviteField = () => document.querySelector<HTMLInputElement>('input[aria-label="Invite link or code"]');

  it.each([
    ['opens before the press can be sent', false],
    ['cannot be prepared any more, after the invite', true]
  ])('sends no name when an invite opened while a key exchange %s', async(_name, fails) => {
    let allow: () => void;
    let refuse: (error: Error) => void;
    mocks.allowKeyExchange.mockReturnValueOnce(new Promise<void>((resolve, reject) => {
      allow = resolve;
      refuse = reject;
    }));
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', 'default');
    setServerSelectionAction(serverAction('web.teagram.io'));
    mocks.invokeApi.mockImplementation(() => new Promise(() => {}));
    const input = mount();
    await vi.waitFor(() => expect(button('Create account')).toBeDefined());
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    button('Next').click();
    await vi.waitFor(() => expect(mocks.allowKeyExchange).toHaveBeenCalled());

    openInvite();
    await vi.waitFor(() => expect(inviteField()?.value).toBe(INVITE_SECRET));
    if(fails) refuse(new Error('worker gone'));
    else allow();
    await flushAuthFlow();

    expect(mocks.invokeApi).not.toHaveBeenCalled();
    expect(document.querySelector('input[aria-label="Display name"]')).not.toBeNull();
    expect(input.readOnly).toBe(false);
    expect((button('Create account') as HTMLButtonElement).getAttribute('aria-disabled')).toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent || '').toBe('');
  });

  // the invite's decoder, held until the test lets it load or fail
  function slowDecoder() {
    let load: () => void;
    let fail: (error: Error) => void;
    mocks.loadFragmentLinks.mockReturnValue(new Promise((resolve, reject) => {
      load = () => resolve({decodeV1InviteSecret: mocks.decodeV1InviteSecret});
      fail = reject;
    }));
    return {load: () => load(), fail: () => fail(new Error('chunk'))};
  }

  async function pressedWhileKeyExchangeStarts() {
    let allow: () => void;
    mocks.allowKeyExchange.mockReturnValueOnce(new Promise<void>((resolve) => allow = resolve));
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', 'default');
    setServerSelectionAction(serverAction('web.teagram.io'));
    mocks.invokeApi.mockImplementation(() => new Promise(() => {}));
    const input = mount();
    await vi.waitFor(() => expect(button('Create account')).toBeDefined());
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    button('Next').click();
    await vi.waitFor(() => expect(mocks.allowKeyExchange).toHaveBeenCalled());
    return {input, allow: () => allow()};
  }

  it('sends nothing while a newer invite is read, and opens "Create account" with it', async() => {
    const decoder = slowDecoder();
    const {input, allow} = await pressedWhileKeyExchangeStarts();

    openInvite();
    allow();
    await flushAuthFlow();
    expect(mocks.invokeApi).not.toHaveBeenCalled();
    decoder.load();

    await vi.waitFor(() => expect(inviteField()?.value).toBe(INVITE_SECRET));
    await flushAuthFlow();
    expect(document.querySelector('input[aria-label="Display name"]')).not.toBeNull();
    expect(input.readOnly).toBe(false);
    expect(mocks.invokeApi).not.toHaveBeenCalled();
  });

  it.each([
    ['names no secret', (decoder: ReturnType<typeof slowDecoder>) => {
      mocks.decodeV1InviteSecret.mockReturnValue(undefined);
      decoder.load();
    }, 1, ''],
    ['cannot be read for a failed load', (decoder: ReturnType<typeof slowDecoder>) => decoder.fail(), 0, 'Unable to sign in. Try again.']
  ])('goes on with the press only for a newer invite that %s', async(_name, finish, requests, alert) => {
    const decoder = slowDecoder();
    const {allow} = await pressedWhileKeyExchangeStarts();

    openInvite();
    allow();
    await flushAuthFlow();
    expect(mocks.invokeApi).not.toHaveBeenCalled();
    finish(decoder);
    await flushAuthFlow();
    await flushAuthFlow();

    expect(mocks.invokeApi).toHaveBeenCalledTimes(requests);
    expect(document.querySelector('[role="alert"]')?.textContent || '').toBe(alert);
  });

  it('sends nothing for a human check solved while a newer invite is read', async() => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open', turnstile: {site_key: 'test-site-key'}});
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', 'default');
    setServerSelectionAction(serverAction('web.teagram.io'));
    mocks.invokeApi.mockImplementation(() => new Promise(() => {}));
    const decoder = slowDecoder();
    mount();
    const fill = (label: string, value: string) => {
      const field = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
      field.value = value;
      field.dispatchEvent(new Event('input', {bubbles: true}));
    };
    await vi.waitFor(() => expect(button('Create account')).toBeDefined());
    button('Create account').click();
    fill('Username', USERNAME);
    fill('Display name', 'Alice Example');
    fill('Password', 'StrongPassword123');
    fill('Confirm password', 'StrongPassword123');
    button('Create account').click();
    await vi.waitFor(() => expect(turnstileCallbacks).toBeDefined());

    openInvite();
    turnstileCallbacks.callback('token');
    await flushAuthFlow();
    expect(mocks.invokeApi).not.toHaveBeenCalled();
    decoder.load();

    await vi.waitFor(() => expect(inviteField()?.value).toBe(INVITE_SECRET));
    await flushAuthFlow();
    expect(document.querySelector('[data-testid="turnstile-challenge"]')).toBeNull();
    expect(mocks.invokeApi).not.toHaveBeenCalled();
  });

  it('sends one request for two presses of Enter while an invite is read', async() => {
    const decoder = slowDecoder();
    mocks.decodeV1InviteSecret.mockReturnValue(undefined);
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', 'default');
    setServerSelectionAction(serverAction('web.teagram.io'));
    mocks.invokeApi.mockImplementation(() => new Promise(() => {}));
    const input = mount();
    await flushAuthFlow();
    openInvite();
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    const enter = () => input.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}));

    enter();
    await flushAuthFlow();
    enter();
    await flushAuthFlow();
    decoder.load();
    await flushAuthFlow();
    await flushAuthFlow();

    expect(mocks.invokeApi).toHaveBeenCalledOnce();
  });

  function fillRegistration(invite?: string) {
    const fill = (label: string, value: string) => {
      const field = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
      field.value = value;
      field.dispatchEvent(new Event('input', {bubbles: true}));
    };
    fill('Username', USERNAME);
    fill('Display name', 'Alice Example');
    if(invite) fill('Invite link or code', invite);
    fill('Password', 'StrongPassword123');
    fill('Confirm password', 'StrongPassword123');
  }

  it('sends nothing while a second invite is read, after the first one "Next" waited for is read', async() => {
    const second = 'ab'.repeat(32);
    const loads: Array<() => void> = [];
    mocks.loadFragmentLinks.mockImplementation(() => new Promise((resolve) => {
      loads.push(() => resolve({decodeV1InviteSecret: mocks.decodeV1InviteSecret}));
    }));
    mocks.decodeV1InviteSecret.mockReturnValueOnce(second);
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', 'default');
    setServerSelectionAction(serverAction('web.teagram.io'));
    mocks.invokeApi.mockImplementation(() => new Promise(() => {}));
    const input = mount();
    await vi.waitFor(() => expect(button('Create account')).toBeDefined());
    openInvite();
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    button('Next').click();
    await flushAuthFlow();
    capturePrivateUsernameInviteFragment(encodeFragmentLink({type: 5, secret: new Uint8Array(32).fill(0xab)}));
    await vi.waitFor(() => expect(loads).toHaveLength(2));

    // the first one, which is over, then the worker
    loads[0]();
    await flushAuthFlow();
    await flushAuthFlow();
    expect(mocks.invokeApi).not.toHaveBeenCalled();
    loads[1]();

    await vi.waitFor(() => expect(inviteField()?.value).toBe(second));
    await flushAuthFlow();
    expect(input.readOnly).toBe(false);
    expect(mocks.invokeApi).not.toHaveBeenCalled();
  });

  it('keeps one press while a pasted invite is parsed', async() => {
    let parsed: () => void;
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'invite'});
    mocks.invokeApi.mockImplementation(() => new Promise(() => {}));
    const input = mount();
    await vi.waitFor(() => expect(button('Create account')).toBeDefined());
    button('Create account').click();
    fillRegistration('cd'.repeat(32));
    mocks.parsingInvite = new Promise<void>((resolve) => parsed = resolve);
    const enter = () => input.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}));

    enter();
    await flushAuthFlow();
    enter();
    await flushAuthFlow();
    expect(input.readOnly).toBe(true);
    parsed();
    await flushAuthFlow();
    await flushAuthFlow();

    expect(mocks.invokeApi).toHaveBeenCalledOnce();
    expect(mocks.invokeApi.mock.calls[0][0]).toBe('auth.sendCode');
  });

  it('can be pressed again after a pasted invite is refused', async() => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'invite'});
    mocks.invokeApi.mockImplementation(() => new Promise(() => {}));
    const input = mount();
    await vi.waitFor(() => expect(button('Create account')).toBeDefined());
    button('Create account').click();
    fillRegistration('not an invite');

    button('Create account').click();
    await flushAuthFlow();

    expect(input.readOnly).toBe(false);
    expect((button('Create account') as HTMLButtonElement).getAttribute('aria-disabled')).toBeNull();
    fillRegistration('cd'.repeat(32));
    button('Create account').click();
    await vi.waitFor(() => expect(mocks.invokeApi).toHaveBeenCalledOnce());
  });

  it('creates the account it was pressed for while a malformed invite is read', async() => {
    let allow: () => void;
    let load: () => void;
    mocks.allowKeyExchange.mockReturnValueOnce(new Promise<void>((resolve) => allow = resolve));
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open', turnstile: {site_key: 'test-site-key'}});
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', 'default');
    setServerSelectionAction(serverAction('web.teagram.io'));
    const user = {_: 'user', id: 42, first_name: 'Alice Example'};
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockResolvedValueOnce({_: 'auth.authorization', user});
    mount();
    await vi.waitFor(() => expect(button('Create account')).toBeDefined());
    button('Create account').click();
    fillRegistration();
    button('Create account').click();
    await vi.waitFor(() => expect(mocks.allowKeyExchange).toHaveBeenCalled());

    // as the loader answers one it can't decode: nothing, and no failure
    mocks.loadFragmentLinks.mockReturnValue(new Promise((resolve) => load = () => resolve(undefined)));
    openInvite();
    allow();
    await flushAuthFlow();
    expect(mocks.invokeApi).not.toHaveBeenCalled();
    // the signup human check comes first
    await vi.waitFor(() => expect(turnstileCallbacks?.action).toBe('signup'));
    turnstileCallbacks.callback('token');
    await flushAuthFlow();
    expect(mocks.invokeApi).not.toHaveBeenCalled();
    load();

    await vi.waitFor(() => expect(mocks.toIm).toHaveBeenCalledOnce());
    expect(mocks.invokeApi.mock.calls.map(([method]) => method)).toEqual(['invokeWithReCaptcha', 'auth.signIn', 'auth.signUp']);
    expect(mocks.invokeApi.mock.calls[0][1]).toEqual(expect.objectContaining({
      token: 'token', query: expect.objectContaining({_: 'auth.sendCode'})
    }));
    expect(mocks.updatePasswordSettings).toHaveBeenCalledWith({newPassword: 'StrongPassword123'});
    expect(mocks.setUser).toHaveBeenCalledWith(user, true);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  function guestAndRegistration() {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open', demo: {guest_sign_up: false}});
    (window as any).__TEAGRAM_ACTIVE_GUEST_SIGN_UP__ = true;
    (window as any).__TEAGRAM_ACTIVE_TURNSTILE_SITE_KEY__ = 'validated-site-key';
    let allow: () => void;
    mocks.allowKeyExchange.mockReturnValueOnce(new Promise<void>((resolve) => allow = resolve));
    return () => allow();
  }

  it('keeps the other actions off while the guest one waits for the worker', async() => {
    const allow = guestAndRegistration();
    const input = mount();
    await vi.waitFor(() => expect(button('Create account')).toBeDefined());

    button('Try it as a guest').click();
    await vi.waitFor(() => expect(mocks.allowKeyExchange).toHaveBeenCalled());

    expect((button('Create account') as HTMLButtonElement).disabled).toBe(true);
    button('Create account').click();
    expect(document.querySelector('input[aria-label="Display name"]')).toBeNull();
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    input.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}));
    allow();
    await vi.waitFor(() => expect(mocks.createGuest).toHaveBeenCalledOnce());
    expect(mocks.invokeApi).not.toHaveBeenCalled();
  });

  it('takes the guest action back when an invite opens while it waits', async() => {
    const allow = guestAndRegistration();
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', 'default');
    setServerSelectionAction(serverAction('web.teagram.io'));
    mount();
    await vi.waitFor(() => expect(button('Create account')).toBeDefined());
    button('Try it as a guest').click();
    await vi.waitFor(() => expect(mocks.allowKeyExchange).toHaveBeenCalled());

    openInvite();
    await vi.waitFor(() => expect(inviteField()?.value).toBe(INVITE_SECRET));
    allow();
    await flushAuthFlow();
    await flushAuthFlow();

    expect(mocks.createGuest).not.toHaveBeenCalled();
  });

  it.each([
    ['"Create account"', () => button('Create account').click()],
    ['"Sign in" from the form', () => button('Sign in').click()],
    ['the guest button', () => button('Try it as a guest').click()]
  ])('takes the line about a refused link away on %s', async(name, act) => {
    guestAndRegistration();
    mount();
    await vi.waitFor(() => expect(button('Create account')).toBeDefined());
    if(name.startsWith('"Sign in"')) button('Create account').click();
    refuseServerLink('Teagram.Server.LinkRefused', 'demo.teagram.io');
    expect(document.body.textContent).toContain('Teagram.Server.LinkRefused');

    act();

    expect(document.body.textContent).not.toContain('Teagram.Server.LinkRefused');
  });

  it('takes the line about a refused link away for an invite without a host on server.teagram.io', async() => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'invite'});
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', 'custom-' + 'a'.repeat(64));
    (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ = 'server.teagram.io';
    setServerSelectionAction(serverAction('server.teagram.io'));
    mount();
    await vi.waitFor(() => expect(button('Create account')).toBeDefined());

    capturePrivateUsernameInviteFragment(inviteLink('web.teagram.io'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Teagram.Server.LinkUnopened'));
    capturePrivateUsernameInviteFragment(inviteLink());

    await vi.waitFor(() => expect(inviteField()?.value).toMatch(/^b+$|^(bb)+$/));
    expect(document.body.textContent).not.toContain('Teagram.Server.LinkUnopened');
  });

  it('takes the line about a refused link away for a message link without a host on server.teagram.io', async() => {
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', 'custom-' + 'a'.repeat(64));
    (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ = 'server.teagram.io';
    setServerSelectionAction(serverAction('server.teagram.io'));
    const stop = refuseOpenedLinks('server.teagram.io');
    const go = (hash: string) => {
      history.replaceState(null, '', `/${hash}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    };
    const message = encodeFragmentLink({type: 2, username: 'alice', messageId: BigInt(2)});
    mount();
    go(chatLink('web.teagram.io'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Teagram.Server.LinkUnopened'));

    go(message);

    await vi.waitFor(() => expect(document.body.textContent).not.toContain('Teagram.Server.LinkUnopened'));
    // it waits there for sign-in
    expect(location.hash).toBe(message);
    stop();
    history.replaceState(null, '', '/');
  });

  it.each([
    ['cut short', '#~RQ'],
    ['behind one that is cut short', '#~RQ' + inviteLink()]
  ].flatMap(([name, code]) => [
    [name, 'on the open card', code],
    [name, 'before the card', code]
  ]))('shows only that the link was not opened for an invite %s, %s of server.teagram.io', async(_name, when, code) => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'invite'});
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', 'custom-' + 'a'.repeat(64));
    (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ = 'server.teagram.io';
    setServerSelectionAction(serverAction('server.teagram.io'));
    consoleError.mockImplementation(() => {});
    if(when === 'before the card') capturePrivateUsernameInviteFragment(code);
    mount();
    await vi.waitFor(() => expect(button('Create account')).toBeDefined());
    if(when === 'on the open card') capturePrivateUsernameInviteFragment(code);

    await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toBe('Teagram.Server.LinkUnopened'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.textContent).not.toContain('Teagram.Registration.InvalidInvite');
    expect(inviteField()).toBeFalsy();
    expect(getCapturedPrivateUsernameInvite()).toBeUndefined();
  });

  it('keeps the line about a refused link on a form that an invite opens', async() => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', 'default');
    setServerSelectionAction(serverAction('web.teagram.io'));
    mount();
    await vi.waitFor(() => expect(button('Create account')).toBeDefined());
    refuseServerLink('Teagram.Server.LinkRefused', 'demo.teagram.io');

    openInvite();
    await vi.waitFor(() => expect(inviteField()?.value).toBe(INVITE_SECRET));

    expect(document.body.textContent).toContain('Teagram.Server.LinkRefused');
  });

  it.each([
    ['before', true],
    ['after', false]
  ])('creates no guest when a newer invite cannot be read, the failure coming %s the worker answers', async(_name, failsFirst) => {
    const allow = guestAndRegistration();
    const decoder = slowDecoder();
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', 'default');
    setServerSelectionAction(serverAction('web.teagram.io'));
    mount();
    await vi.waitFor(() => expect(button('Create account')).toBeDefined());
    button('Try it as a guest').click();
    await vi.waitFor(() => expect(mocks.allowKeyExchange).toHaveBeenCalled());

    openInvite();
    if(failsFirst) decoder.fail();
    await flushAuthFlow();
    allow();
    await flushAuthFlow();
    if(!failsFirst) decoder.fail();

    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBeTruthy());
    expect(mocks.createGuest).not.toHaveBeenCalled();
    expect((button('Try it as a guest') as HTMLButtonElement).disabled).toBe(false);

    button('Try it as a guest').click();
    await vi.waitFor(() => expect(mocks.createGuest).toHaveBeenCalledOnce());
  });

  it('keeps the sent name locked on the card the app is entered from', async() => {
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorization', user: {_: 'user', id: 42}});
    const input = mount();
    await flushAuthFlow();
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));

    button('Next').click();
    await vi.waitFor(() => expect(mocks.toIm).toHaveBeenCalled());
    await flushAuthFlow();

    expect(input.value).toBe(USERNAME);
    expect(input.readOnly).toBe(true);
    expect(document.body.textContent).toContain('Please wait…');
  });

  it('says that the guest button can be pressed again when a key exchange cannot be allowed', async() => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'closed', demo: {guest_sign_up: false}});
    (window as any).__TEAGRAM_ACTIVE_GUEST_SIGN_UP__ = true;
    (window as any).__TEAGRAM_ACTIVE_TURNSTILE_SITE_KEY__ = 'validated-site-key';
    mocks.allowKeyExchange.mockRejectedValueOnce(new Error('worker gone'));
    mount();
    await flushAuthFlow();

    button('Try it as a guest').click();

    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBeTruthy());
    expect(mocks.createGuest).not.toHaveBeenCalled();
    expect((button('Try it as a guest') as HTMLButtonElement).disabled).toBe(false);

    button('Try it as a guest').click();
    await vi.waitFor(() => expect(mocks.createGuest).toHaveBeenCalledOnce());
  });

  it('takes back "Create account" that waits for the human check when an invite opens', async() => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open', turnstile: {site_key: 'test-site-key'}});
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', 'default');
    setServerSelectionAction(serverAction('web.teagram.io'));
    mocks.invokeApi.mockImplementation(() => new Promise(() => {}));
    const input = mount();
    const fill = (label: string, value: string) => {
      const field = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
      field.value = value;
      field.dispatchEvent(new Event('input', {bubbles: true}));
    };
    const challenge = () => document.querySelector('[data-testid="turnstile-challenge"]');
    await vi.waitFor(() => expect(button('Create account')).toBeDefined());
    button('Create account').click();
    fill('Username', USERNAME);
    fill('Display name', 'Alice Example');
    fill('Password', 'StrongPassword123');
    fill('Confirm password', 'StrongPassword123');
    button('Create account').click();
    await vi.waitFor(() => expect(challenge()).not.toBeNull());

    openInvite();
    await vi.waitFor(() => expect(inviteField()?.value).toBe(INVITE_SECRET));
    await flushAuthFlow();

    expect(challenge()).toBeNull();
    expect(mocks.invokeApi).not.toHaveBeenCalled();
    expect(input.readOnly).toBe(false);
    expect(document.querySelector('[role="alert"]')?.textContent || '').toBe('');

    // the next press is a new one, and goes with the invite
    turnstileCallbacks = undefined as any;
    button('Create account').click();
    await vi.waitFor(() => expect(turnstileCallbacks).toBeDefined());
    turnstileCallbacks.callback('token');
    await vi.waitFor(() => expect(mocks.invokeApi).toHaveBeenCalledOnce());
  });

  it('logs a sign-in that fails before anything is sent', async() => {
    const failure = new Error('worker gone');
    mocks.allowKeyExchange.mockRejectedValueOnce(failure);
    const input = mount();
    await flushAuthFlow();
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));

    button('Next').click();

    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBeTruthy());
    const logged = consoleError.mock.calls.find((call: unknown[]) => call.includes(failure));
    expect(logged).toContain('private username sign-in failed');
  });

  it('lets a failed key exchange start again for a press of "Next", not by itself', async() => {
    mocks.invokeApi.mockImplementation(() => new Promise(() => {}));
    const input = mount();
    await flushAuthFlow();
    expect(mocks.allowKeyExchange).not.toHaveBeenCalled();
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));

    button('Next').click();

    await vi.waitFor(() => expect(mocks.invokeApi).toHaveBeenCalled());
    expect(mocks.allowKeyExchange).toHaveBeenCalledOnce();
    expect(mocks.allowKeyExchange.mock.invocationCallOrder[0]).toBeLessThan(mocks.invokeApi.mock.invocationCallOrder[0]);
  });

  it('disables the other choice while the card works', async() => {
    setServerSelectionAction(serverAction('web.teagram.io'));
    mocks.invokeApi.mockImplementation(() => new Promise(() => {}));
    const input = mount();
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    button('Next').click();

    await vi.waitFor(() => expect((footLink() as HTMLButtonElement).disabled).toBe(true));
  });

  it.each([
    ['Teagram.Server.LinkRefused', 'Teagram.Server.LinkRefused'],
    ['Teagram.Server.LinkUnopened', 'Teagram.Server.LinkUnopened']
  ])('says once that a link was refused (%s) until the next edit', (key, copy) => {
    sessionStorage.setItem('teagram.server-link-refused.v1', JSON.stringify({key, host: 'demo.teagram.io'}));
    setServerSelectionAction(serverAction('second-server.example'));

    const input = mount();

    expect(document.querySelector('[role="status"]')?.textContent).toBe(copy);
    expect(sessionStorage.getItem('teagram.server-link-refused.v1')).toBeNull();
    input.value = 'a';
    input.dispatchEvent(new Event('input', {bubbles: true}));
    expect(document.body.textContent).not.toContain(copy);
  });

  it('keeps the line about a refused link when the server\'s settings arrive', async() => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'closed', username_min_length: 2, username_max_length: 32});
    sessionStorage.setItem('teagram.server-link-refused.v1', JSON.stringify({key: 'Teagram.Server.LinkRefused', host: 'demo.teagram.io'}));
    setServerSelectionAction(serverAction('second-server.example'));

    const input = mount();
    await vi.waitFor(() => expect(input.dataset.privateAuthAppConfigState).toBe('resolved'));

    expect(document.querySelector('[role="status"]')?.textContent).toBe('Teagram.Server.LinkRefused');
  });

  it('has no other choice while an account of another slot is added', () => {
    mocks.accountNumber = 2;
    setServerSelectionAction(serverAction('second-server.example'));

    mount();

    expect(footLink()).toBeUndefined();
  });

  it.each([
    ['another server\'s stays on the card, read-only', 'second-server.example', true],
    ['Teagram\'s shows none', 'web.teagram.io', false]
  ])('over the app, the server cannot be switched: %s', (_name, host, hasField) => {
    (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ = host;
    const action = serverAction(host);
    const change = vi.spyOn(action, 'change');
    setServerSelectionAction(action);

    dispose = render(() => <PrivateSignInCard spec={{name: 'signIn'}} overApp/>, document.body);

    const serverInput = document.querySelector<HTMLInputElement>('input[aria-label="Server address"]');
    expect(serverInput?.readOnly).toBe(hasField ? true : undefined);
    expect(footLink()).toBeUndefined();
    expect(change).not.toHaveBeenCalled();
  });

  const createAccountForm = () => vi.waitFor(() => {
    const field = document.querySelector<HTMLInputElement>('input[aria-label="Display name"]');
    expect(field?.isConnected).toBe(true);
    return field;
  });
  const OPEN_WITH_LIMITS = {registration_mode: 'open', username_min_length: 2, username_max_length: 32, display_name_max_length: 64};

  it('says that a link was refused on a "Create account" form that opens by itself', async() => {
    mocks.getAppConfig.mockResolvedValue(OPEN_WITH_LIMITS);
    sessionStorage.setItem('teagram.server-link-refused.v1', JSON.stringify({key: 'Teagram.Server.LinkRefused', host: 'demo.teagram.io'}));
    sessionStorage.setItem(SERVER_REGISTER_AFTER_SELECTION_KEY, 'second-server.example');
    setServerSelectionAction(serverAction('second-server.example'));

    mount();
    await createAccountForm();

    expect(document.body.textContent).toContain('Teagram.Server.LinkRefused');
  });

  it('says that a link was refused while the form is open, until the next edit', async() => {
    mocks.getAppConfig.mockResolvedValue(OPEN_WITH_LIMITS);
    setServerSelectionAction(serverAction('second-server.example'));
    mount();
    await vi.waitFor(() => expect(button('Create account')).toBeTruthy());
    button('Create account').click();
    const displayName = await createAccountForm();

    refuseServerLink('Teagram.Server.LinkRefused', 'demo.teagram.io');
    expect(document.body.textContent).toContain('Teagram.Server.LinkRefused');

    displayName.value = 'Alice';
    displayName.dispatchEvent(new Event('input', {bubbles: true}));
    expect(document.body.textContent).not.toContain('Teagram.Server.LinkRefused');
  });

  it('keeps a refusal made on another server off this card', () => {
    sessionStorage.setItem('teagram.server-link-refused.v1', JSON.stringify({key: 'Teagram.Server.LinkRefused', host: 'example.org'}));
    (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ = 'web.teagram.io';

    mount();

    expect(document.body.textContent).not.toContain('Teagram.Server.LinkRefused');
    expect(sessionStorage.getItem('teagram.server-link-refused.v1')).toBeNull();
  });

  it('logs a failed sign-in settings load', async() => {
    const failure = {type: 'NETWORK_ERROR'};
    mocks.getAppConfig.mockRejectedValue(failure);
    const input = mount();
    await vi.waitFor(() => expect(input.dataset.privateAuthAppConfigState).toBe('rejected'));

    const logged = consoleError.mock.calls.find((call: unknown[]) => call.includes(failure));
    expect(logged).toContain('loading the sign-in settings failed');
  });

  it('keeps the card as it is when the server refuses the key exchange, and asks again after "Next"', async() => {
    mocks.getAppConfig.mockRejectedValueOnce({code: -429, type: 'AUTH_KEY_RATE_LIMIT'}).mockResolvedValue({registration_mode: 'open'});
    mocks.invokeApi.mockRejectedValueOnce({code: -429, type: 'AUTH_KEY_RATE_LIMIT'});
    const input = mount();
    await vi.waitFor(() => expect(input.dataset.privateAuthAppConfigState).toBe('rejected'));
    expect(document.body.textContent).not.toContain('Unable to check whether account creation is available.');

    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    button('Next').click();

    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe('PasscodeLock.TooManyAttempts'));
    expect(input.value).toBe(USERNAME);
    await vi.waitFor(() => expect(button('Create account')).toBeTruthy());
  });

  it('keeps a restored linked server read-only, with no other choice', () => {
    setServerSelectionAction({...serverAction('cross-server.example'), locked: true});

    mount();

    const serverInput = document.querySelector<HTMLInputElement>('input[aria-label="Server address"]')!;
    expect(serverInput.readOnly).toBe(true);
    expect(footLink()).toBeUndefined();
  });

  it('opens account creation when "Create account" chose the server, with the typed username', async() => {
    sessionStorage.setItem(SERVER_REGISTER_AFTER_SELECTION_KEY, 'second-server.example');
    sessionStorage.setItem(SERVER_USERNAME_DRAFT_KEY, JSON.stringify({host: 'second-server.example', username: USERNAME}));
    setServerSelectionAction(serverAction('second-server.example'));
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});

    const input = mount();

    await vi.waitFor(() => expect(document.querySelector('input[aria-label="Display name"]')).toBeTruthy());
    expect(input.value).toBe(USERNAME);
    expect(mocks.invokeApi).not.toHaveBeenCalled();
  });

  // another tab saved its server while the field was open, so the reload came up on that one
  it('drops a "Create account" pressed for another server, and restores the guest', async() => {
    sessionStorage.setItem(SERVER_REGISTER_AFTER_SELECTION_KEY, 'chat.example');
    setServerSelectionAction(serverAction('second-server.example'));
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});

    mount();

    await vi.waitFor(() => expect(button('Create account')).toBeTruthy());
    expect(mocks.reauthenticateGuest).toHaveBeenCalledOnce();
    expect(document.querySelector('input[aria-label="Display name"]')).toBeNull();
    expect(sessionStorage.getItem(SERVER_REGISTER_AFTER_SELECTION_KEY)).toBeNull();
  });

  it.each([undefined, false, 'true', 1, null])('hides guest creation unless validated discovery is literal true (%s)', async(guestSignUp) => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'closed', demo: {guest_sign_up: true}});
    (window as any).__TEAGRAM_ACTIVE_GUEST_SIGN_UP__ = guestSignUp;
    mount();
    await flushAuthFlow();

    expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Try it as a guest')).toBe(false);
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.invokeApi).not.toHaveBeenCalled();
  });

  it('creates a guest from the validated discovery and shows the recovery limits first', async() => {
    // a sign-in for the second slot, while the tab shows the first (getCurrentAccount below)
    mocks.accountNumber = 2;
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'closed', demo: {guest_sign_up: false}});
    (window as any).__TEAGRAM_ACTIVE_GUEST_SIGN_UP__ = true;
    (window as any).__TEAGRAM_ACTIVE_TURNSTILE_SITE_KEY__ = 'validated-site-key';
    let finishCreate!: (result: unknown) => void;
    mocks.createGuest.mockImplementationOnce(() => new Promise((resolve) => { finishCreate = resolve; }));

    mount();
    await flushAuthFlow();

    expect(document.body.textContent).toContain('Your guest account is wiped weekly, is lost after you sign out or clear browser data, and is visible to the server operator.');
    const guestButton = Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Try it as a guest') as HTMLButtonElement;
    expect(guestButton).toBeDefined();
    expect(mocks.allowKeyExchange).not.toHaveBeenCalled();
    guestButton.click();

    await vi.waitFor(() => expect(guestButton.disabled).toBe(true));
    expect(mocks.allowKeyExchange).toHaveBeenCalledOnce();
    expect(guestButton.textContent).toBe('Creating a guest account…');
    expect(mocks.guestLifecycleOptions).toHaveBeenCalledWith(expect.objectContaining({
      accountNumber: 2,
      requestTurnstile: expect.any(Function),
      turnstileSiteKey: 'validated-site-key'
    }));
    await vi.waitFor(() => expect(mocks.createGuest).toHaveBeenCalledOnce());
    finishCreate({kind: 'authorized', user: {_: 'user', id: 42}});
    await vi.waitFor(() => expect(mocks.toIm).toHaveBeenCalledOnce());
  });

  it('shows the account in use, and stays on the card, when the only guest of this server is signed in on another slot', async() => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'closed', demo: {guest_sign_up: false}});
    (window as any).__TEAGRAM_ACTIVE_GUEST_SIGN_UP__ = true;
    (window as any).__TEAGRAM_ACTIVE_TURNSTILE_SITE_KEY__ = 'validated-site-key';
    mocks.createGuest.mockResolvedValueOnce({kind: 'accountInUse'});

    mount();
    await flushAuthFlow();

    const guestButton = Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Try it as a guest') as HTMLButtonElement;
    guestButton.click();

    await vi.waitFor(() => expect(document.body.textContent).toContain('This account is already in use. Sign out before creating a guest account.'));
    expect(mocks.toIm).not.toHaveBeenCalled();
  });

  it('signs a returning guest in as soon as the auth card opens', async() => {
    mocks.reauthenticateGuest.mockResolvedValueOnce({kind: 'authorized', user: {_: 'user', id: 42}});

    mount();

    await vi.waitFor(() => expect(mocks.toIm).toHaveBeenCalledOnce());
    expect(mocks.createGuest).not.toHaveBeenCalled();
    expect(mocks.invokeApi).not.toHaveBeenCalled();
  });

  it('starts one guest sign-up automatically when auto-guest mode and discovery are enabled', async() => {
    (window as any).__TEAGRAM_AUTO_GUEST__ = true;
    (window as any).__TEAGRAM_ACTIVE_GUEST_SIGN_UP__ = true;
    let disclosureVisibleWhenCreationStarts = false;
    mocks.createGuest.mockImplementationOnce(async() => {
      disclosureVisibleWhenCreationStarts = document.body.textContent?.includes(
        'Your guest account is wiped weekly, is lost after you sign out or clear browser data, and is visible to the server operator.'
      ) || false;
      return {kind: 'authorized', user: {_: 'user', id: 42}};
    });

    mount();

    await vi.waitFor(() => expect(mocks.createGuest).toHaveBeenCalledOnce());
    expect(disclosureVisibleWhenCreationStarts).toBe(true);
    expect(mocks.allowKeyExchange).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(mocks.toIm).toHaveBeenCalledOnce());
  });

  it('keeps the demo guest notice hidden when discovery does not allow guest sign-up', async() => {
    (window as any).__TEAGRAM_AUTO_GUEST__ = true;
    (window as any).__TEAGRAM_ACTIVE_GUEST_SIGN_UP__ = false;

    mount();
    await flushAuthFlow();

    expect(document.body.textContent).not.toContain('Demo server: you\'re a guest.');
    expect(mocks.createGuest).not.toHaveBeenCalled();
  });

  it('restores a returning auto guest without starting another guest sign-up', async() => {
    (window as any).__TEAGRAM_AUTO_GUEST__ = true;
    (window as any).__TEAGRAM_ACTIVE_GUEST_SIGN_UP__ = true;
    mocks.reauthenticateGuest.mockResolvedValueOnce({kind: 'authorized', user: {_: 'user', id: 42}});

    mount();

    await vi.waitFor(() => expect(mocks.toIm).toHaveBeenCalledOnce());
    expect(mocks.reauthenticateGuest).toHaveBeenCalledOnce();
    expect(mocks.createGuest).not.toHaveBeenCalled();
    expect(localStorage.getItem('teagram.auto-guest-attempted.v1')).toBe('1');
  });

  it('creates one replacement guest after a wipe and shows the reset notice after sign-in', async() => {
    (window as any).__TEAGRAM_AUTO_GUEST__ = true;
    (window as any).__TEAGRAM_ACTIVE_GUEST_SIGN_UP__ = true;
    localStorage.setItem('teagram.auto-guest-attempted.v1', '1');
    mocks.reauthenticateGuest.mockResolvedValueOnce({kind: 'wiped'});
    mocks.createGuest.mockResolvedValueOnce({kind: 'authorized', user: {_: 'user', id: 42}});

    mount();

    await vi.waitFor(() => expect(mocks.createGuest).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(mocks.toIm).toHaveBeenCalledOnce());

    expect(mocks.toastNew).toHaveBeenCalledOnce();
    expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Teagram.Demo.ResetNotice'});
    expect(localStorage.getItem('teagram.auto-guest-attempted.v1')).toBe('1');
  });

  it('offers an explicit new-guest action after auto-guest was already attempted', async() => {
    (window as any).__TEAGRAM_AUTO_GUEST__ = true;
    (window as any).__TEAGRAM_ACTIVE_GUEST_SIGN_UP__ = true;
    localStorage.setItem('teagram.auto-guest-attempted.v1', '1');

    mount();
    await flushAuthFlow();

    const button = Array.from(document.querySelectorAll('button')).find((candidate) => candidate.textContent === 'Start a new guest');
    expect(button).toBeDefined();
    expect(document.body.textContent).toContain('Demo server: you\'re a guest. Everything is wiped every week. Use your own server at web.teagram.io');
    expect(mocks.createGuest).not.toHaveBeenCalled();
  });

  it('shows the auto-sign-up error and a manual retry after automatic guest creation fails', async() => {
    (window as any).__TEAGRAM_AUTO_GUEST__ = true;
    (window as any).__TEAGRAM_ACTIVE_GUEST_SIGN_UP__ = true;
    mocks.createGuest.mockResolvedValueOnce({kind: 'error', errorType: 'NETWORK_ERROR'});

    mount();

    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent)
      .toContain('Unable to create your guest account. Check your connection and try again.'));
    expect(document.body.textContent).toContain('Demo server: you\'re a guest. Everything is wiped every week. Use your own server at web.teagram.io');
    expect(document.body.textContent).toContain('Your guest account is wiped weekly, is lost after you sign out or clear browser data, and is visible to the server operator.');
    expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Start a new guest')).toBe(true);
    expect(mocks.createGuest).toHaveBeenCalledOnce();
  });

  it('surfaces a saved-guest restore error without auto-creating a replacement', async() => {
    (window as any).__TEAGRAM_AUTO_GUEST__ = true;
    (window as any).__TEAGRAM_ACTIVE_GUEST_SIGN_UP__ = true;
    mocks.reauthenticateGuest.mockResolvedValueOnce({kind: 'error', errorType: 'GUEST_LOCK_UNAVAILABLE'});

    mount();

    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent)
      .toContain('Unable to sign you back into your guest account. Check your connection and try again.'));
    expect(mocks.createGuest).not.toHaveBeenCalled();
  });

  it('reauthenticates an existing guest result before entering the app', async() => {
    (window as any).__TEAGRAM_ACTIVE_GUEST_SIGN_UP__ = true;
    mocks.createGuest.mockResolvedValueOnce({kind: 'existing'});
    mocks.reauthenticateGuest
    .mockResolvedValueOnce({kind: 'noGuest'})
    .mockResolvedValueOnce({kind: 'authorized', user: {_: 'user', id: 42}});

    mount();
    await flushAuthFlow();
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Try it as a guest') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(mocks.toIm).toHaveBeenCalledOnce());
    expect(mocks.reauthenticateGuest).toHaveBeenCalledTimes(2);
    expect(mocks.createGuest).toHaveBeenCalledOnce();
  });

  it.each([
    [{kind: 'error', errorType: 'PHONE_NUMBER_FLOOD'}, 'Guest sign-up is temporarily limited for this network. Try again later.'],
    [{kind: 'error', errorType: 'FLOOD_WAIT_60'}, 'Try again in'],
    [{kind: 'unrecoverable', username: 'guest_aaaaaaaaaaaaaaaa'}, 'This guest account can\'t be recovered. Use a different account.'],
    [{kind: 'collisionsExhausted'}, 'Guest sign-up couldn\'t find an available username. Try again.'],
    [{kind: 'error', errorType: 'RECAPTCHA_CHECK_FAILED'}, 'The security check failed. Try again.'],
    [{kind: 'error', errorType: 'GUEST_CONTEXT_CHANGED'}, 'Your account or server changed. Start the guest sign-in again.'],
    [{kind: 'error', errorType: 'NETWORK_ERROR'}, 'Unable to create your guest account. Check your connection and try again.']
  ])('shows an actionable guest sign-up error for %s', async(result, expected) => {
    (window as any).__TEAGRAM_ACTIVE_GUEST_SIGN_UP__ = true;
    mocks.createGuest.mockResolvedValueOnce(result);
    mount();
    await flushAuthFlow();

    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Try it as a guest') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain(expected));
    expect(mocks.createGuest).toHaveBeenCalledOnce();
    expect(mocks.toIm).not.toHaveBeenCalled();
  });

  it('sends the username with an empty code and enters the existing password card', async() => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'closed', turnstile: {site_key: 'signup-only-site-key'}});
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockRejectedValueOnce({type: 'SESSION_PASSWORD_NEEDED'});
    const input = mount();
    const next = document.querySelector('button') as HTMLButtonElement;
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    next.click();
    await flushAuthFlow();

    expect(mocks.invokeApi).toHaveBeenNthCalledWith(1, 'auth.sendCode', expect.objectContaining({phone_number: USERNAME}), {
      authKeyRecovery: true
    });
    expect(mocks.invokeApi).toHaveBeenNthCalledWith(2, 'auth.signIn', {
      phone_number: USERNAME,
      phone_code_hash: 'mock-code-hash',
      phone_code: ''
    }, {ignoreErrors: true, authKeyRecovery: true});
    expect(mocks.navigate).toHaveBeenCalledWith({name: 'password'});
    expect(isPrivateUsernameLogin()).toBe(true);
    expect(input.value).toBe(USERNAME);
    expect(document.querySelector('script[src*="challenges.cloudflare.com"]')).toBeNull();
    expect(document.querySelector('[data-testid="turnstile-challenge"]')).toBeNull();
    expect(mocks.invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode', 'auth.signIn']);
    expect(mocks.pushToState.mock.calls).toEqual([['authState', {_: 'authStateSignIn'}]]);
    const hasStoredUsername = storageWrites.some((spy) =>
      spy.mock.calls.some((call: unknown[]) => call.some((value: unknown) => String(value).includes(USERNAME)))
    );
    expect(hasStoredUsername).toBe(false);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('opens the v1 invite account flow after an existing user signs in', async() => {
    const secret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    history.replaceState(history.state, '', `${location.pathname}${location.search}${encodeFragmentLink({
      type: 5,
      secret: Uint8Array.from({length: 32}, (_, index) => index)
    })}`);
    captureV1InviteSecret();
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'closed'});
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_ : 'auth.authorization', user: {_ : 'user', id: 42, first_name: 'Alice'}});

    const input = mount();
    await vi.waitFor(() => expect(mocks.getAppConfig).toHaveBeenCalledOnce());
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    (document.querySelector('button') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(mocks.handleSignedInInviteLink).toHaveBeenCalledWith(secret, 'v1'));
    expect(mocks.setUser).toHaveBeenCalledWith({_ : 'user', id: 42, first_name: 'Alice'}, false);
    expect(mocks.toIm).toHaveBeenCalledOnce();
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();
  });

  it('preserves a v1 invite when private sign-in requires a password', async() => {
    const secret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    history.replaceState(history.state, '', `${location.pathname}${location.search}${encodeFragmentLink({
      type: 5,
      secret: Uint8Array.from({length: 32}, (_, index) => index)
    })}`);
    captureV1InviteSecret();
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'closed'});
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockRejectedValueOnce({type: 'SESSION_PASSWORD_NEEDED'});

    const input = mount();
    await vi.waitFor(() => expect(mocks.getAppConfig).toHaveBeenCalledOnce());
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    (document.querySelector('button') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({name: 'password'}));
    expect(takePrivateUsernameV1InviteSecretForPassword()).toBe(secret);
    expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();
  });

  describe('an invite that names web.teagram.io, opened on another server', () => {
    const runtime = globalThis as typeof globalThis & {__TEAGRAM_ACTIVE_SERVER_ID__?: string};
    const invite = () => encodeFragmentLink({type: 5, host: 'web.teagram.io', secret: new Uint8Array(32).fill(7)});

    beforeEach(() => { runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = `custom-${'a'.repeat(64)}`; });
    afterEach(() => {
      delete runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
      getCapturedPrivateUsernameInvite(true);
      sessionStorage.removeItem('teagram.server-link-refused.v1');
    });

    it.each([
      ['second-server.example', 'Teagram.Server.LinkRefused'],
      ['server.teagram.io', 'Teagram.Server.LinkUnopened']
    ])('is refused on the open sign-in card of %s', async(host, line) => {
      (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ = host;
      setServerSelectionAction(serverAction(host));
      mount();
      await flushAuthFlow();

      capturePrivateUsernameInviteFragment(invite());

      await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toBe(line));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(document.body.textContent).not.toContain('Teagram.Registration.InvalidInvite');
      expect(document.querySelector('[role="alert"]')).toBeNull();
      expect(getCapturedPrivateUsernameInvite()).toBeUndefined();
      expect(takePrivateUsernameV1InviteFragment()).toBeUndefined();
    });

    // signed in there is no card: the toast is told through this subscription
    it.each([
      ['second-server.example', 'Teagram.Server.LinkRefused'],
      ['server.teagram.io', 'Teagram.Server.LinkUnopened']
    ])('is told on %s with no card open', async(host, key) => {
      (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ = host;
      setServerSelectionAction(serverAction(host));
      const told = vi.fn();
      const unsubscribe = subscribeToRefusedServerLink(told);

      capturePrivateUsernameInviteFragment(invite());

      await vi.waitFor(() => expect(told).toHaveBeenCalledOnce());
      unsubscribe();
      expect(getRefusedServerLink(host, true)).toBe(key);
      expect(getCapturedPrivateUsernameInvite()).toBeUndefined();
      expect(takePrivateUsernameV1InviteFragment()).toBeUndefined();
    });

    it('logs a refusal that fails', async() => {
      (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ = 'second-server.example';
      setServerSelectionAction(serverAction('second-server.example'));
      consoleError.mockImplementation(() => {});
      const failure = new Error('a listener failed');
      const unsubscribe = subscribeToRefusedServerLink(() => { throw failure; });

      capturePrivateUsernameInviteFragment(invite());

      await vi.waitFor(() => expect(consoleError).toHaveBeenCalledWith('Could not refuse the invite', failure));
      unsubscribe();
    });

    it('is left to a site locked to its server', async() => {
      (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ = 'second-server.example';
      setServerSelectionAction({...serverAction('second-server.example'), locked: true});
      const told = vi.fn();
      const unsubscribe = subscribeToRefusedServerLink(told);

      capturePrivateUsernameInviteFragment(invite());
      await new Promise((resolve) => setTimeout(resolve, 50));

      unsubscribe();
      expect(told).not.toHaveBeenCalled();
      expect(takePrivateUsernameV1InviteFragment()).toBe(invite());
    });
  });

  describe('a chat link opened while an invite is pending', () => {
    const secret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    const invite = () => encodeFragmentLink({type: 5, secret: Uint8Array.from({length: 32}, (_, index) => index)});
    const inviteField = () => document.querySelector<HTMLInputElement>('input[aria-label="Invite link or code"]');
    const formOpen = () => !!document.querySelector('input[aria-label="Display name"]');
    let url: string;

    beforeEach(() => {
      url = `${location.pathname}${location.search}`;
      vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', 'default');
    });

    afterEach(() => {
      history.replaceState(history.state, '', url);
    });

    // what a navigation the app intercepts fires, or one it does not
    function openChatLink(event: Event = new PopStateEvent('popstate')) {
      history.replaceState(history.state, '', `${url}${chatLink()}`);
      window.dispatchEvent(event);
    }

    function deferred<T>() {
      let resolve: (value: T) => void;
      const promise = new Promise<T>((_resolve) => resolve = _resolve);
      return {promise, resolve};
    }

    const links = {decodeV1InviteSecret: () => secret};

    async function expectNoInvite() {
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(formOpen()).toBe(false);
      await vi.waitFor(() => expect(button('Create account')).toBeTruthy());
      button('Create account').click();
      await vi.waitFor(() => expect(inviteField()).toBeTruthy());
      expect(inviteField().value).toBe('');
    }

    it.each([
      ['a navigation the app intercepts', () => new PopStateEvent('popstate') as Event],
      ['a change of the address', () => new HashChangeEvent('hashchange') as Event]
    ])('drops one whose decoder is still loading, on %s', async(_name, event) => {
      const decoder = deferred<typeof links>();
      mocks.loadFragmentLinks.mockReturnValueOnce(decoder.promise);
      mocks.getAppConfig.mockResolvedValue({registration_mode: 'invite'});
      mount();
      await vi.waitFor(() => expect(button('Create account')).toBeTruthy());
      restorePrivateUsernameV1InviteFragment(invite());
      await vi.waitFor(() => expect(mocks.loadFragmentLinks).toHaveBeenCalled());

      openChatLink(event());
      decoder.resolve(links);

      await expectNoInvite();
    });

    it.each([
      ['an invite link', () => { restorePrivateUsernameV1InviteFragment(invite()); }],
      ['a bare invite code', () => {
        history.replaceState(history.state, '', `${url}#${secret}`);
        captureV1InviteSecret();
      }]
    ])('drops %s that waits for the sign-in settings', async(_name, open) => {
      const config = deferred<{registration_mode: string}>();
      mocks.getAppConfig.mockReturnValue(config.promise);
      mocks.decodeV1InviteSecret.mockReturnValue(secret);
      open();
      mount();
      await flushAuthFlow();

      openChatLink();
      config.resolve({registration_mode: 'invite'});

      await expectNoInvite();
    });

    it('does not read a failed one again on "Next"', async() => {
      mocks.loadFragmentLinks.mockRejectedValueOnce(new TypeError('chunk'));
      mocks.getAppConfig.mockResolvedValue({registration_mode: 'invite'});
      mocks.invokeApi.mockResolvedValue(SENT_CODE);
      restorePrivateUsernameV1InviteFragment(invite());
      const input = mount();
      await vi.waitFor(() => expect(button('Create account')).toBeTruthy());

      openChatLink();
      input.value = USERNAME;
      input.dispatchEvent(new Event('input', {bubbles: true}));
      button('Next').click();

      await vi.waitFor(() => expect(mocks.invokeApi).toHaveBeenCalled());
      expect(mocks.loadFragmentLinks).toHaveBeenCalledOnce();
      expect(formOpen()).toBe(false);
    });

    const type = (input: HTMLInputElement) => {
      input.value = USERNAME;
      input.dispatchEvent(new Event('input', {bubbles: true}));
    };
    const onOtherServer = () => {
      vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', `custom-${'a'.repeat(64)}`);
      (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ = 'chat.example';
      setServerSelectionAction(serverAction('chat.example'));
    };
    const ownInvite = () => encodeFragmentLink({type: 5, host: 'chat.example', secret: new Uint8Array(32).fill(3)});
    const hostless = () => { capturePrivateUsernameInviteFragment(invite()); };
    const namingTeagram = () => {
      capturePrivateUsernameInviteFragment(encodeFragmentLink({type: 5, host: 'web.teagram.io', secret: new Uint8Array(32).fill(7)}));
    };
    const refusalShown = () => vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toBe('Teagram.Server.LinkRefused'));

    it.each([
      ['a chat link', () => {}, async() => openChatLink()],
      ['a refused invite', onOtherServer, async() => {
        hostless();
        await refusalShown();
      }]
    ])('takes back "Next" that waits for the key exchange, for %s', async(_name, before, open) => {
      before();
      const allowed = deferred<void>();
      mocks.allowKeyExchange.mockReturnValueOnce(allowed.promise);
      mocks.invokeApi.mockResolvedValue(SENT_CODE);
      const input = mount();
      await flushAuthFlow();
      type(input);
      button('Next').click();
      await vi.waitFor(() => expect(mocks.allowKeyExchange).toHaveBeenCalled());

      await open();
      allowed.resolve();
      await flushAuthFlow();

      expect(mocks.invokeApi).not.toHaveBeenCalled();
      expect(input.readOnly).toBe(false);
      expect(input.value).toBe(USERNAME);
    });

    // the refusal of an invite that names its host waits for the decoder
    it.each([
      ['a chat link and "Next"', () => openChatLink(), undefined],
      ['"Next" alone', () => {}, 'Teagram.Server.LinkRefused']
    ])('lets %s run when an older invite is refused late', async(_name, open, line) => {
      onOtherServer();
      const allowed = deferred<void>();
      mocks.allowKeyExchange.mockReturnValueOnce(allowed.promise);
      mocks.invokeApi.mockResolvedValue(SENT_CODE);
      const input = mount();
      await flushAuthFlow();
      type(input);

      namingTeagram();
      open();
      button('Next').click();
      // long enough for the refusal to have run
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(mocks.allowKeyExchange).toHaveBeenCalled();
      expect(document.querySelector('[role="status"]')?.textContent).toBe(line);
      allowed.resolve();

      await vi.waitFor(() => expect(mocks.invokeApi).toHaveBeenCalled());
    });

    it('drops a "Create account" carried across the reload that waits for the sign-in settings', async() => {
      sessionStorage.setItem(SERVER_REGISTER_AFTER_SELECTION_KEY, 'chat.example');
      onOtherServer();
      const config = deferred<{registration_mode: string}>();
      mocks.getAppConfig.mockReturnValue(config.promise);
      mount();
      await flushAuthFlow();

      openChatLink();
      config.resolve({registration_mode: 'open'});

      await vi.waitFor(() => expect(button('Create account')).toBeTruthy());
      expect(formOpen()).toBe(false);
    });

    it('forgets an invite that could not open "Create account", also through the password', async() => {
      mocks.decodeV1InviteSecret.mockReturnValue(secret);
      mocks.invokeApi.mockResolvedValueOnce(SENT_CODE).mockRejectedValueOnce({type: 'SESSION_PASSWORD_NEEDED'});
      restorePrivateUsernameV1InviteFragment(invite());
      const input = mount();
      await vi.waitFor(() => expect(mocks.decodeV1InviteSecret).toHaveBeenCalled());
      await vi.waitFor(() => expect(input.dataset.privateAuthAppConfigState).toBe('resolved'));
      await flushAuthFlow();

      openChatLink();
      type(input);
      button('Next').click();

      await vi.waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({name: 'password'}));
      expect(takePrivateUsernameV1InviteSecretForPassword()).toBeUndefined();
    });

    it.each([
      ['a hostless one', hostless],
      ['one that names web.teagram.io', namingTeagram]
    ])('drops the invite on the form when a newer invite is refused, %s', async(_name, refuse) => {
      onOtherServer();
      const config = deferred<{registration_mode: string}>();
      mocks.getAppConfig.mockReturnValue(config.promise);
      restorePrivateUsernameV1InviteFragment(ownInvite());
      mount();
      await new Promise((resolve) => setTimeout(resolve, 20));

      refuse();
      await refusalShown();
      config.resolve({registration_mode: 'invite'});

      await expectNoInvite();
    });

    it('keeps the form an invite has already opened', async() => {
      mocks.getAppConfig.mockResolvedValue({registration_mode: 'invite'});
      mocks.decodeV1InviteSecret.mockReturnValue(secret);
      restorePrivateUsernameV1InviteFragment(invite());
      mount();
      await vi.waitFor(() => expect(inviteField()?.value).toBe(secret));

      openChatLink();
      await flushAuthFlow();

      expect(formOpen()).toBe(true);
      expect(inviteField().value).toBe(secret);
    });
  });

  it('preserves the custom host with a captured invite when private sign-in requires a password', async() => {
    const runtime = globalThis as typeof globalThis & {__TEAGRAM_ACTIVE_SERVER_ID__?: string, __TEAGRAM_ACTIVE_SERVER_HOST__?: string};
    const previousServerId = runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
    const previousServerHost = runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
    runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = `custom-${'a'.repeat(64)}`;
    runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = 'chat.example';
    const secret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    const fragment = encodeFragmentLink({
      type: 5,
      host: 'chat.example',
      secret: Uint8Array.from({length: 32}, (_, index) => index)
    });
    expect(restorePrivateUsernameV1InviteFragment(fragment)).toBe(true);
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'closed'});
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockRejectedValueOnce({type: 'SESSION_PASSWORD_NEEDED'});

    try {
      const input = mount();
      await vi.waitFor(() => expect(mocks.getAppConfig).toHaveBeenCalledOnce());
      input.value = USERNAME;
      input.dispatchEvent(new Event('input', {bubbles: true}));
      (document.querySelector('button') as HTMLButtonElement).click();

      await vi.waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({name: 'password'}));
      expect(takePrivateUsernameV1InviteForPassword()).toEqual({secret, host: 'chat.example'});
      expect(window.sessionStorage.getItem('teagram-invite-secret')).toBeNull();
    } finally {
      if(previousServerId === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = previousServerId;
      if(previousServerHost === undefined) delete runtime.__TEAGRAM_ACTIVE_SERVER_HOST__;
      else runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = previousServerHost;
    }
  });

  it('resolves a captured v1 invite when the sign-in card mounts', async() => {
    const secret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    history.replaceState(history.state, '', '/?keep=1#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f');
    capturePrivateUsernameInviteSecretFromFragment();
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'closed'});
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_ : 'auth.authorization', user: {_ : 'user', id: 42, first_name: 'Alice'}});

    const input = mount();
    await vi.waitFor(() => expect(mocks.getAppConfig).toHaveBeenCalledOnce());
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    (document.querySelector('button') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(mocks.handleSignedInInviteLink).toHaveBeenCalledWith(secret, 'v1'));
    expect(location.hash).toBe('');
  });

  it('hands an in-page v1 invite to a mounted signed-out sign-in card', async() => {
    const secret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    const fragment = encodeFragmentLink({
      type: 5,
      secret: Uint8Array.from({length: 32}, (_, index) => index)
    });
    expect(fragment[2]).toBe('R');
    expect(decodeV1InviteSecret(fragment)).toBe(secret);
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'invite'});
    mount();
    await vi.waitFor(() => expect(mocks.getAppConfig).toHaveBeenCalledOnce());

    const controller: any = appNavigationController;
    const originalCurrentHash = controller.currentHash;
    const originalOverriddenHash = controller.overriddenHash;
    const originalOnHashChange = controller.onHashChange;
    const originalUrl = `${location.pathname}${location.search}${location.hash}`;
    controller.currentHash = '';
    controller.overriddenHash = '';
    let handler: (() => void) | undefined;
    const event = {
      destination: {
        index: 2,
        url: `${location.origin}/?debug=1${fragment}`,
        sameDocument: true,
        getState: () => 1
      },
      navigationType: 'push',
      intercept: vi.fn((options: {handler: () => void}) => {
        handler = options.handler;
      })
    } as unknown as NavigationEvent;

    try {
      controller.onNavigate(event);
      history.replaceState(history.state, '', `/?debug=1${fragment}`);
      handler?.();

      const inviteInput = await vi.waitFor(() => {
        const input = document.querySelector<HTMLInputElement>('input[aria-label="Invite link or code"]');
        expect(input?.value).toBe(secret);
        return input;
      });
      expect(inviteInput.value).toBe(secret);
      expect(location.hash).toBe('');
    } finally {
      takePrivateUsernameV1InviteFragment();
      history.replaceState(history.state, '', originalUrl);
      controller.currentHash = originalCurrentHash;
      controller.overriddenHash = originalOverriddenHash;
      controller.onHashChange = originalOnHashChange;
    }
  });

  it('uses the parsed hosted invite secret without loading general fragment link handlers', async() => {
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', `custom-${'a'.repeat(64)}`);
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_HOST__', 'second-server.example.test');
    const secret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    const fragment = encodeFragmentLink({
      type: 5,
      host: 'second-server.example.test',
      secret: Uint8Array.from({length: 32}, (_, index) => index)
    });
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'invite'});
    expect(restorePrivateUsernameV1InviteFragment(fragment)).toBe(true);

    mount();

    const invite = await vi.waitFor(() => {
      const input = document.querySelector<HTMLInputElement>('input[aria-label="Invite link or code"]');
      expect(input?.value).toBe(secret);
      return input;
    });
    expect(invite).toBeInstanceOf(HTMLInputElement);
    expect(mocks.loadFragmentLinks).not.toHaveBeenCalled();
  });

  it('uses invite registration for a v1 link when the default server also allows open registration', async() => {
    const secret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    const user = {_ : 'user', id: 46};
    let resolveAppConfig!: (config: {registration_mode: 'open'}) => void;
    let resolveFragmentLinks!: (links: {decodeV1InviteSecret: typeof mocks.decodeV1InviteSecret}) => void;
    history.replaceState(history.state, '', `/?debug=1${encodeFragmentLink({
      type: 5,
      secret: Uint8Array.from({length: 32}, (_, index) => index)
    })}`);
    captureV1InviteSecret();
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', 'default');
    mocks.getAppConfig.mockReturnValue(new Promise((resolve) => { resolveAppConfig = resolve; }));
    mocks.loadFragmentLinks.mockReturnValue(new Promise((resolve) => { resolveFragmentLinks = resolve; }));
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_ : 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockResolvedValueOnce({_ : 'auth.authorization', user});

    mount();
    await flushAuthFlow();
    expect(document.querySelector('input[aria-label="Invite link or code"]')).toBeNull();
    expect(document.querySelector('input[aria-label="Display name"]')).toBeNull();
    resolveAppConfig({registration_mode: 'open'});
    await flushAuthFlow();
    expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(false);
    resolveFragmentLinks({decodeV1InviteSecret: mocks.decodeV1InviteSecret});

    const inviteInput = await vi.waitFor(() => {
      const input = document.querySelector<HTMLInputElement>('input[aria-label="Invite link or code"]');
      expect(input?.value).toBe(secret);
      return input;
    });
    expect(inviteInput?.value).toBe(secret);
    expect(document.querySelector('input[aria-label="Display name"]')).not.toBeNull();
    expect(location.hash).toBe('');

    const fill = (label: string, value: string) => {
      const input = document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input', {bubbles: true}));
    };
    fill('Username', USERNAME);
    fill('Display name', 'New Invite User');
    fill('Password', 'StrongPassword123');
    fill('Confirm password', 'StrongPassword123');
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(mocks.setUser).toHaveBeenCalledWith(user, true));
    expect(mocks.invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode', 'auth.signIn', 'auth.signUp']);
    expect(mocks.invokeApi).toHaveBeenNthCalledWith(2, 'auth.signIn', expect.objectContaining({phone_code: secret}), expect.any(Object));
    expect(JSON.stringify(mocks.invokeApi.mock.calls[2][1])).not.toContain(secret);
  });

  it('restores open invite registration from a retained invite after a malformed v1 link', async() => {
    const secret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    const fragment = encodeFragmentLink({
      type: 5,
      secret: Uint8Array.from({length: 32}, (_, index) => index)
    });
    history.replaceState(history.state, '', `/?debug=1${fragment}`);
    captureV1InviteSecret();
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', 'default');
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    mocks.decodeV1InviteSecret.mockReturnValueOnce(secret).mockReturnValueOnce(undefined);

    mount();
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>('input[aria-label="Invite link or code"]')?.value).toBe(secret));

    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Sign in') as HTMLButtonElement).click();
    expect(document.querySelector('input[aria-label="Invite link or code"]')).toBeNull();
    expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true);

    expect(restorePrivateUsernameV1InviteFragment('#~RQmalformed')).toBe(true);
    await vi.waitFor(() => expect(mocks.decodeV1InviteSecret).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true));

    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>('input[aria-label="Invite link or code"]')?.value).toBe(secret));
  });

  it('restores a retained v1 invite when reopening registration without another link', async() => {
    const secret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    const fragment = encodeFragmentLink({
      type: 5,
      secret: Uint8Array.from({length: 32}, (_, index) => index)
    });
    history.replaceState(history.state, '', `/?debug=1${fragment}`);
    captureV1InviteSecret();
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', 'default');
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    mocks.decodeV1InviteSecret.mockReturnValue(secret);

    mount();
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>('input[aria-label="Invite link or code"]')?.value).toBe(secret));

    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Sign in') as HTMLButtonElement).click();
    expect(document.querySelector('input[aria-label="Invite link or code"]')).toBeNull();

    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(document.querySelector<HTMLInputElement>('input[aria-label="Invite link or code"]')?.value).toBe(secret);
      expect(document.getElementById('registration-invite-secret-status')?.textContent).toBe('Filled in from your invite link.');
    });
  });

  it('ignores an older invite decode while a newer v1 invite is loading', async() => {
    const firstSecret = 'a'.repeat(64);
    const secondSecret = 'b'.repeat(64);
    let resolveFirst!: (links: {decodeV1InviteSecret: typeof mocks.decodeV1InviteSecret}) => void;
    let resolveSecond!: (links: {decodeV1InviteSecret: typeof mocks.decodeV1InviteSecret}) => void;
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    mocks.loadFragmentLinks
    .mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
    .mockReturnValueOnce(new Promise((resolve) => { resolveSecond = resolve; }));
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', 'default');

    mount();
    await vi.waitFor(() => expect(mocks.getAppConfig).toHaveBeenCalledOnce());
    restorePrivateUsernameV1InviteFragment('#~RQfirst');
    restorePrivateUsernameV1InviteFragment('#~RQsecond');
    await vi.waitFor(() => expect(mocks.loadFragmentLinks).toHaveBeenCalledTimes(2));

    resolveFirst({decodeV1InviteSecret: vi.fn().mockReturnValue(firstSecret)});
    await flushAuthFlow();
    const interimState = {
      invite: document.querySelector<HTMLInputElement>('input[aria-label="Invite link or code"]')?.value,
      displayNameVisible: !!document.querySelector('input[aria-label="Display name"]')
    };

    resolveSecond({decodeV1InviteSecret: vi.fn().mockReturnValue(secondSecret)});
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>('input[aria-label="Invite link or code"]')?.value).toBe(secondSecret));
    expect(interimState).toEqual({invite: undefined, displayNameVisible: false});
  });

  it.each([
    {type: 'AUTH_KEY_UNKNOWN', code: -404, text: 'Unable to sign in. Try again.'},
    {type: 'AUTH_KEY_RATE_LIMIT', code: -429, text: 'PasscodeLock.TooManyAttempts'},
    {type: 'FLOOD_WAIT_600', code: 420, text: 'PasscodeLock.TooManyAttempts'}
  ])('shows a retryable sign-in error and re-enables submit after $type', async({type, code, text}) => {
    let rejectRequest!: (error: unknown) => void;
    mocks.invokeApi.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectRequest = reject; }));
    const input = mount();
    const next = document.querySelector('button') as HTMLButtonElement;
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    next.click();

    // busy, not greyed out: the button keeps its colour behind the spinner and ignores presses
    await vi.waitFor(() => {
      expect(next.getAttribute('aria-disabled')).toBe('true');
      expect(next.textContent).toBe('Please wait…');
      // the card is busy from the press on, before the request is there to reject
      expect(mocks.invokeApi).toHaveBeenCalledOnce();
    });
    expect(next.disabled).toBe(false);
    expect(next.querySelector('.preloader-circular')).not.toBeNull();

    rejectRequest({code, type});
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe(text));

    expect(input.value).toBe(USERNAME);
    expect(next.disabled).toBe(false);
    expect(next.textContent).toBe('Next');
    expect(mocks.invokeApi).toHaveBeenCalledOnce();
    expect(consoleError).not.toHaveBeenCalled();

    next.click();
    await vi.waitFor(() => expect(mocks.invokeApi).toHaveBeenCalledTimes(2));
  });

  it('replaces the rate-limit text when a later sign-in attempt fails for another reason', async() => {
    mocks.invokeApi
    .mockRejectedValueOnce({code: 420, type: 'FLOOD_WAIT_600'})
    .mockRejectedValueOnce(new Error('offline'));
    const input = mount();
    const next = document.querySelector('button') as HTMLButtonElement;
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    next.click();
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe('PasscodeLock.TooManyAttempts'));

    next.click();
    await vi.waitFor(() => expect(mocks.invokeApi).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe('Unable to sign in. Try again.'));
  });

  it('preserves the username when auth-key recovery exchange fails', async() => {
    mocks.invokeApi.mockRejectedValueOnce({code: -404, type: 'AUTH_KEY_UNKNOWN', authKeyRecoveryId: 17});
    mocks.recoverUnknownAuthKey.mockRejectedValueOnce({code: -500, type: 'MTPROTO_TRANSPORT_ERROR'});
    const input = mount();
    const next = document.querySelector('button') as HTMLButtonElement;
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    next.click();

    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe('Unable to sign in. Try again.'));

    expect(mocks.recoverUnknownAuthKey).toHaveBeenCalledWith(17, true);
    expect(input.value).toBe(USERNAME);
    expect(next.disabled).toBe(false);
    expect(next.textContent).toBe('Next');
  });

  it('protects username sign-in with the signin Turnstile action', async() => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'closed', turnstile: {site_key: 'test-site-key'}});
    mocks.invokeApi
    .mockRejectedValueOnce({type: 'RECAPTCHA_CHECK_signin__test-site-key'})
    .mockResolvedValueOnce(SENT_CODE)
    .mockRejectedValueOnce({type: 'SESSION_PASSWORD_NEEDED'});
    const input = mount();
    await flushAuthFlow();
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    (document.querySelector('button') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(document.querySelector('[data-testid="turnstile-challenge"]')).not.toBeNull());
    expect(turnstileCallbacks.action).toBe('signin');
    turnstileCallbacks.callback('signin-token');
    await vi.waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({name: 'password'}));

    expect(mocks.invokeApi).toHaveBeenNthCalledWith(1, 'auth.sendCode', expect.objectContaining({phone_number: USERNAME}), {
      authKeyRecovery: true
    });
    expect(mocks.invokeApi).toHaveBeenNthCalledWith(2, 'invokeWithReCaptcha', expect.objectContaining({
      token: 'signin-token',
      query: expect.objectContaining({_: 'auth.sendCode', phone_number: USERNAME})
    }), {authKeyRecovery: true});
  });

  it('finishes an authorization returned by username sign-in', async() => {
    const user = {_: 'user', id: 42};
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorization', user});
    const input = mount();
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    (document.querySelector('button') as HTMLButtonElement).click();
    await flushAuthFlow();

    expect(mocks.setUser).toHaveBeenCalledWith(user, false);
    expect(mocks.toIm).toHaveBeenCalledOnce();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('shows the same credential error for sign-up-required and never offers registration', async() => {
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}});
    const input = mount();
    input.value = USERNAME;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    (document.querySelector('button') as HTMLButtonElement).click();
    await flushAuthFlow();

    expect(document.querySelector('[role="alert"]')?.textContent).toBe('invalid username or password');
    expect(document.body.textContent).not.toMatch(/sign up|create account/i);
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode', 'auth.signIn']);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('shows a create-account path when the server allows open registration', async() => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    mount();
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true));

    expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true);
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    expect(document.querySelector('input[aria-label="Display name"]')).not.toBeNull();
    expect(document.querySelector('input[aria-label="Password"]')).not.toBeNull();
    expect(document.querySelector('input[aria-label="Confirm password"]')).not.toBeNull();
    expect(document.querySelector('input[aria-label="Invite link or code"]')).toBeNull();
  });

  it('asks for an invite secret in invite registration mode', async() => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'invite'});
    mount();
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true));
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    const inviteSecret = document.querySelector('input[aria-label="Invite link or code"]') as HTMLInputElement;
    expect(inviteSecret).not.toBeNull();
    expect(inviteSecret.getAttribute('aria-describedby')).toBe('registration-invite-secret-status');
    expect(document.getElementById('registration-invite-secret-status')?.textContent).toBe('Paste the invite link or code you were sent.');
  });

  it('accepts a pasted default-server v1 invite link and sends only its secret through invite auth', async() => {
    const secret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    const fragment = encodeFragmentLink({
      type: 5,
      secret: Uint8Array.from({length: 32}, (_, index) => index)
    });
    expect(await parsePrivateUsernameInviteSecret(`https://web.teagram.io/${fragment}`)).toBe(secret);
    const user = {_ : 'user', id: 45};
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'invite'});
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_ : 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockResolvedValueOnce({_ : 'auth.authorization', user});

    mount();
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true));
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    const fill = (label: string, value: string) => {
      const input = document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input', {bubbles: true}));
    };
    fill('Username', USERNAME);
    fill('Display name', 'Alice Example');
    fill('Password', 'StrongPassword123');
    fill('Confirm password', 'StrongPassword123');
    fill('Invite link or code', `https://web.teagram.io/${fragment}`);
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(mocks.setUser).toHaveBeenCalledWith(user, true));
    expect(mocks.invokeApi).toHaveBeenNthCalledWith(2, 'auth.signIn', {
      phone_number: USERNAME,
      phone_code_hash: 'mock-code-hash',
      phone_code: secret
    }, {ignoreErrors: true, authKeyRecovery: true});
    expect(mocks.invokeApi).toHaveBeenNthCalledWith(3, 'auth.signUp', expect.objectContaining({
      phone_number: USERNAME,
      phone_code_hash: 'mock-code-hash',
      first_name: 'Alice Example'
    }), {authKeyRecovery: true});
  });

  it('accepts a pasted v1 invite only on the custom server named by the code', async() => {
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', `custom-${'a'.repeat(64)}`);
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_HOST__', 'second-server.example.test');
    const secret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    const fragment = encodeFragmentLink({
      type: 5,
      host: 'second-server.example.test',
      secret: Uint8Array.from({length: 32}, (_, index) => index)
    });
    const user = {_ : 'user', id: 46};
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'invite'});
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_ : 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockResolvedValueOnce({_ : 'auth.authorization', user});

    mount();
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true));
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    const fill = (label: string, value: string) => {
      const input = document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input', {bubbles: true}));
    };
    fill('Username', USERNAME);
    fill('Display name', 'Alice Example');
    fill('Password', 'StrongPassword123');
    fill('Confirm password', 'StrongPassword123');
    fill('Invite link or code', `https://web.teagram.io/${fragment}`);
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(mocks.setUser).toHaveBeenCalledWith(user, true));
    expect(mocks.invokeApi).toHaveBeenNthCalledWith(2, 'auth.signIn', {
      phone_number: USERNAME,
      phone_code_hash: 'mock-code-hash',
      phone_code: secret
    }, {ignoreErrors: true, authKeyRecovery: true});
    expect(mocks.invokeApi).toHaveBeenNthCalledWith(3, 'auth.signUp', expect.objectContaining({
      phone_number: USERNAME,
      phone_code_hash: 'mock-code-hash',
      first_name: 'Alice Example'
    }), {authKeyRecovery: true});
  });

  it('explains which server a pasted v1 invite belongs to before making an auth request', async() => {
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', `custom-${'a'.repeat(64)}`);
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_HOST__', 'second-server.example.test');
    const fragment = encodeFragmentLink({
      type: 5,
      host: 'other-server.example.test',
      secret: Uint8Array.from({length: 32}, (_, index) => index)
    });
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'invite'});

    mount();
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true));
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    const fill = (label: string, value: string) => {
      const input = document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input', {bubbles: true}));
    };
    fill('Username', USERNAME);
    fill('Display name', 'Alice Example');
    fill('Password', 'StrongPassword123');
    fill('Confirm password', 'StrongPassword123');
    fill('Invite link or code', `https://web.teagram.io/${fragment}`);
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe('This invite is for other-server.example.test; use that server instead.'));
    expect(mocks.invokeApi).not.toHaveBeenCalled();
  });

  it('rejects a pasted hostless v1 invite instead of inheriting the host of a loaded invite', async() => {
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', `custom-${'a'.repeat(64)}`);
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_HOST__', 'chat.example');
    const secretBytes = Uint8Array.from({length: 32}, (_, index) => index);
    const secret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    const hostedFragment = encodeFragmentLink({type: 5, host: 'chat.example', secret: secretBytes});
    const hostlessFragment = encodeFragmentLink({type: 5, secret: secretBytes});
    expect(restorePrivateUsernameV1InviteFragment(hostedFragment)).toBe(true);
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'invite'});

    mount();
    const inviteInput = await vi.waitFor(() => {
      const input = document.querySelector<HTMLInputElement>('input[aria-label="Invite link or code"]');
      expect(input?.value).toBe(secret);
      return input;
    });
    const fill = (label: string, value: string) => {
      const input = document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input', {bubbles: true}));
    };
    fill('Username', USERNAME);
    fill('Display name', 'Alice Example');
    fill('Password', 'StrongPassword123');
    fill('Confirm password', 'StrongPassword123');
    inviteInput.value = hostlessFragment;
    inviteInput.dispatchEvent(new Event('input', {bubbles: true}));
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('This invite can\'t be used.'));
    expect(mocks.invokeApi).not.toHaveBeenCalled();
  });

  it('neither fills in nor sends an invite stored on another server', async() => {
    (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ = 'web.teagram.io';
    storePrivateUsernameInviteSecretForAccountSwitch('f'.repeat(64));
    (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ = 'example.org';
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'invite'});

    mount();
    await vi.waitFor(() => expect(button('Create account')).toBeDefined());
    button('Create account').click();

    expect(document.querySelector<HTMLInputElement>('input[aria-label="Invite link or code"]').value).toBe('');
    expect(sessionStorage.getItem('teagram-invite-secret')).toBeNull();
    expect(mocks.invokeApi).not.toHaveBeenCalled();
  });

  it('prefers a fresh v1 invite over a stale legacy invite in session storage', async() => {
    const secret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    storePrivateUsernameInviteSecretForAccountSwitch('f'.repeat(64));
    history.replaceState(history.state, '', `${location.pathname}${location.search}${encodeFragmentLink({
      type: 5,
      secret: Uint8Array.from({length: 32}, (_, index) => index)
    })}`);
    captureV1InviteSecret();
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'invite'});

    mount();
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true));
    await vi.waitFor(() => expect(mocks.decodeV1InviteSecret).toHaveBeenCalled());
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    expect((document.querySelector('input[aria-label="Invite link or code"]') as HTMLInputElement).value).toBe(secret);
    expect(sessionStorage.getItem('teagram-invite-secret')).toBeNull();
  });

  it('keeps registration fields and allows a retry after an expired or rejected Turnstile token', async() => {
    const user = {_: 'user', id: 44};
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockRejectedValueOnce({type: 'RECAPTCHA_CHECK_signup__test-site-key'})
    .mockRejectedValueOnce({type: 'RECAPTCHA_CHECK_signup__test-site-key'})
    .mockResolvedValueOnce({_: 'auth.authorization', user});
    mocks.updatePasswordSettings.mockResolvedValue(true);
    mount();
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true));
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    const fill = (label: string, value: string) => {
      const input = document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input', {bubbles: true}));
    };
    fill('Username', USERNAME);
    fill('Display name', 'Alice Example');
    fill('Password', 'StrongPassword123');
    fill('Confirm password', 'StrongPassword123');
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(document.querySelector('[data-testid="turnstile-challenge"]')).not.toBeNull());
    expect(turnstileCallbacks.action).toBe('signup');
    expect((document.querySelector('input[aria-label="Display name"]') as HTMLInputElement).value).toBe('Alice Example');
    expect((document.querySelector('[data-testid="turnstile-challenge"]') as HTMLElement).dataset.sitekey).toBe('test-site-key');

    turnstileCallbacks['expired-callback']();
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Try again')).toBe(true));
    expect((document.querySelector('input[aria-label="Display name"]') as HTMLInputElement).value).toBe('Alice Example');

    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Try again') as HTMLButtonElement).click();
    expect(turnstileReset).toHaveBeenCalledWith('test-widget');
    turnstileCallbacks.callback('rejected-token');
    await vi.waitFor(() => expect(mocks.invokeApi).toHaveBeenCalledTimes(4));
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Try again')).toBe(true));
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Try again') as HTMLButtonElement).click();
    turnstileCallbacks.callback('fresh-token');
    await vi.waitFor(() => expect(mocks.toIm).toHaveBeenCalledOnce());

    expect(mocks.invokeApi).toHaveBeenNthCalledWith(4, 'invokeWithReCaptcha', expect.objectContaining({token: 'rejected-token'}), {
      authKeyRecovery: true
    });
    expect(mocks.invokeApi).toHaveBeenNthCalledWith(5, 'invokeWithReCaptcha', expect.objectContaining({token: 'fresh-token'}), {
      authKeyRecovery: true
    });
  });

  it('lets the user sign in with the same username after registration reports it is taken', async() => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockRejectedValueOnce({type: 'USERNAME_OCCUPIED'})
    .mockResolvedValueOnce(SENT_CODE)
    .mockRejectedValueOnce({type: 'SESSION_PASSWORD_NEEDED'});
    const input = mount();
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true));
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    const fill = (label: string, value: string) => {
      const field = document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
      field.value = value;
      field.dispatchEvent(new Event('input', {bubbles: true}));
    };
    fill('Username', USERNAME);
    fill('Display name', 'Alice Example');
    fill('Password', 'StrongPassword123');
    fill('Confirm password', 'StrongPassword123');
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe('That username is taken.'));

    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Sign in') as HTMLButtonElement).click();
    const next = Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Next') as HTMLButtonElement;
    expect(input.value).toBe(USERNAME);
    expect(next.disabled).toBe(false);
    next.click();
    await vi.waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({name: 'password'}));

    expect(mocks.invokeApi.mock.calls.map(([method]) => method)).toEqual([
      'auth.sendCode',
      'auth.signIn',
      'auth.signUp',
      'auth.sendCode',
      'auth.signIn'
    ]);
    expect(mocks.invokeApi).toHaveBeenNthCalledWith(4, 'auth.sendCode', expect.objectContaining({phone_number: USERNAME}), {
      authKeyRecovery: true
    });
  });

  it('re-enables sign-in when the server closes registration during sign-up', async() => {
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockRejectedValueOnce({type: 'INPUT_REQUEST_INVALID'});
    const input = mount();
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true));
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    const fill = (label: string, value: string) => {
      const field = document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
      field.value = value;
      field.dispatchEvent(new Event('input', {bubbles: true}));
    };
    fill('Username', USERNAME);
    fill('Display name', 'Alice Example');
    fill('Password', 'StrongPassword123');
    fill('Confirm password', 'StrongPassword123');
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe('Account creation is closed on this server.'));

    const next = Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Next') as HTMLButtonElement;
    expect(input.value).toBe(USERNAME);
    expect(next.disabled).toBe(false);
  });

  it('sets the password before opening the new account', async() => {
    const user = {_: 'user', id: 42};
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockResolvedValueOnce({_: 'auth.authorization', user});
    mocks.updatePasswordSettings.mockResolvedValue(true);
    mount();
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true));
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    const fill = (label: string, value: string) => {
      const input = document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input', {bubbles: true}));
    };
    fill('Username', USERNAME);
    fill('Display name', 'Alice Example');
    fill('Password', 'StrongPassword123');
    fill('Confirm password', 'StrongPassword123');
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(mocks.toIm).toHaveBeenCalledOnce());

    expect(mocks.invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode', 'auth.signIn', 'auth.signUp']);
    expect(mocks.updatePasswordSettings).toHaveBeenCalledWith({newPassword: 'StrongPassword123'});
    expect(mocks.setUser).toHaveBeenCalledWith(user, true);
  });

  it('keeps a provisional account in the registration form when password verifier setup fails and lets the user retry', async() => {
    const user = {_: 'user', id: 43};
    mocks.getAppConfig.mockResolvedValue({registration_mode: 'open'});
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockResolvedValueOnce({_: 'auth.authorizationSignUpRequired', terms_of_service: {}})
    .mockResolvedValueOnce({_: 'auth.authorization', user});
    mocks.updatePasswordSettings.mockRejectedValueOnce({type: 'NEW_PASSWORD_BAD'}).mockResolvedValueOnce(true);
    mount();
    await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Create account')).toBe(true));
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();

    const fill = (label: string, value: string) => {
      const input = document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input', {bubbles: true}));
    };
    fill('Username', USERNAME);
    fill('Display name', 'Alice Example');
    fill('Password', 'StrongPassword123');
    fill('Confirm password', 'StrongPassword123');
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe('Unable to set your password. Try again.'));

    expect(mocks.setUser).not.toHaveBeenCalled();
    expect(mocks.toIm).not.toHaveBeenCalled();
    expect(document.querySelector('input[aria-label="Password"]')).not.toBeNull();

    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Create account') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(mocks.toIm).toHaveBeenCalledOnce());
    expect(mocks.invokeApi).toHaveBeenCalledTimes(3);
    expect(mocks.updatePasswordSettings).toHaveBeenCalledTimes(2);
    expect(mocks.setUser).toHaveBeenCalledWith(user, true);
  });
});
