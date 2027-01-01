import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';

const mocks = vi.hoisted(() => ({
  getState: vi.fn(),
  getInputCheckPassword: vi.fn(),
  check: vi.fn(),
  getAppConfig: vi.fn(),
  invokeApi: vi.fn(),
  allowKeyExchange: vi.fn(),
  setUser: vi.fn(),
  requestRecovery: vi.fn(),
  deleteAccount: vi.fn(),
  pushToState: vi.fn(),
  navigate: vi.fn(),
  toIm: vi.fn(),
  showConfirmation: vi.fn(),
  anchorCallback: vi.fn(),
  toastNew: vi.fn(),
  handleSignedInInviteLink: vi.fn(),
  loadFragmentLinks: vi.fn()
}));

vi.mock('@helpers/loadFragmentLinks', async(importOriginal) => ({
  ...await importOriginal<typeof import('@helpers/loadFragmentLinks')>(),
  loadFragmentLinks: mocks.loadFragmentLinks
}));

vi.mock('@/pages/authFlow', () => ({
  useAuthFlow: () => ({
    managers: {
      passwordManager: {
        getState: mocks.getState,
        getInputCheckPassword: mocks.getInputCheckPassword,
        check: mocks.check,
        requestRecovery: mocks.requestRecovery
      },
      apiManager: {getAppConfig: mocks.getAppConfig, invokeApi: mocks.invokeApi, setUser: mocks.setUser, allowKeyExchange: mocks.allowKeyExchange},
      appAccountManager: {deleteAccount: mocks.deleteAccount},
      appStateManager: {pushToState: mocks.pushToState}
    },
    navigate: mocks.navigate,
    toIm: mocks.toIm,
    isLeaving: () => false
  })
}));

vi.mock('@components/buttonTsx', () => ({
  default: (props: any) => (
    <button class={props.class} disabled={props.disabled} onClick={props.onClick}>
      {props.children ?? props.text}
    </button>
  )
}));

vi.mock('@components/mediaHeader', () => {
  const Header = (props: any) => <header>{props.children}</header>;
  Header.Sticker = (props: any) => <div>{props.element}</div>;
  Header.Title = (props: any) => <h1>{props.children}</h1>;
  Header.Subtitle = (props: any) => <p>{props.children}</p>;
  return {default: Header};
});

vi.mock('@components/monkeys/password', () => ({
  default: class {
    container = document.createElement('div');
    load() {
      return Promise.resolve();
    }
    remove() {}
  }
}));

vi.mock('@components/passwordInputField', () => ({
  default: class {
    container = document.createElement('div');
    input = document.createElement('input');
    helpers = {};
    label = document.createElement('label');
    constructor(options: {label?: string}) {
      this.input.type = 'password';
      this.input.setAttribute('aria-label', options.label ?? 'Password');
      this.container.append(this.input);
    }
    setValueSilently(value: string) {
      this.input.value = value;
    }
    setLabel() {}
  }
}));

vi.mock('@components/popups/simpleConfirmation', () => ({
  default: mocks.showConfirmation,
  SimpleConfirmationPopup: {show: mocks.showConfirmation}
}));
vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));
vi.mock('@/pages/privateUsernameInviteFlow', () => ({handleSignedInInviteLink: mocks.handleSignedInInviteLink}));
vi.mock('@components/wrappers/wrapDuration', () => ({wrapFormattedDuration: vi.fn()}));
vi.mock('@helpers/dom/anchorCallback', () => ({default: mocks.anchorCallback}));
vi.mock('@helpers/dom/focusWhenConnected', () => ({default: vi.fn(() => () => {})}));
vi.mock('@helpers/dom/htmlToSpan', () => ({default: vi.fn()}));
vi.mock('@helpers/formatDuration', () => ({default: vi.fn()}));
vi.mock('@helpers/mediaSizes', () => ({default: {isMobile: false}}));
vi.mock('@lib/langPack', () => ({
  i18n: (key: string) => {
    const element = document.createElement('span');
    element.textContent = key;
    return element;
  }
}));
vi.mock('@lib/richTextProcessor/wrapEmojiText', () => ({default: vi.fn()}));
vi.mock('@lib/customEmoji/renderer', () => ({CustomEmojiRendererElement: {create: vi.fn()}}));
vi.mock('@lib/richTextProcessor/wrapRichText', () => ({
  createCustomFiller: vi.fn(),
  insertCustomFillers: vi.fn(),
  default: vi.fn()
}));

import {getRefusedServerLink, refuseServerLink} from '@helpers/refusedServerLink';
import PrivatePasswordCard from '@/pages/cards/PrivatePasswordCard';
import StandardPasswordCard from '@/pages/cards/PasswordCard';
import {clearPrivateUsernameLogin, isPrivateUsernameLogin, markPrivateUsernameLogin} from '@/pages/privateUsernameLoginState';
import {decodeV1InviteSecret, takePrivateUsernameV1InviteSecretFromFragment} from '@/lib/fragmentLink';
import {storePrivateUsernameV1InviteSecretForPassword, takePrivateUsernameV1InviteSecretForPassword} from '@/pages/privateUsernameInvitePasswordHandoff';

describe('password cards', () => {
  let dispose: VoidFunction;

  beforeEach(() => {
    mocks.getState.mockReset().mockResolvedValue({hint: ''});
    mocks.getInputCheckPassword.mockReset().mockResolvedValue({_ : 'inputCheckPasswordSRP', srp_id: '1', A: new Uint8Array([1]), M1: new Uint8Array([2])});
    mocks.check.mockReset().mockImplementation((...args: unknown[]) => args.some((arg) => typeof arg === 'function') ?
      Promise.reject(new DOMException('manager arguments must be structured-cloneable', 'DataCloneError')) :
      Promise.reject({type: 'PASSWORD_HASH_INVALID'}));
    mocks.getAppConfig.mockReset().mockResolvedValue({});
    mocks.invokeApi.mockReset().mockRejectedValue({type: 'PASSWORD_HASH_INVALID'});
    mocks.allowKeyExchange.mockReset();
    mocks.setUser.mockReset().mockResolvedValue(undefined);
    mocks.requestRecovery.mockReset().mockResolvedValue({email_pattern: 'a***@example.test'});
    mocks.deleteAccount.mockReset().mockResolvedValue(undefined);
    mocks.pushToState.mockReset();
    mocks.navigate.mockReset();
    mocks.toIm.mockReset();
    mocks.showConfirmation.mockReset().mockResolvedValue(undefined);
    mocks.anchorCallback.mockReset().mockImplementation(() => vi.fn());
    mocks.toastNew.mockReset();
    mocks.handleSignedInInviteLink.mockReset();
    mocks.loadFragmentLinks.mockReset().mockResolvedValue({
      handleSignedInInviteLink: mocks.handleSignedInInviteLink,
      restorePrivateUsernameV1InviteSecretForRetry: vi.fn().mockReturnValue(true)
    });
    clearPrivateUsernameLogin();
    takePrivateUsernameV1InviteSecretFromFragment();
    takePrivateUsernameV1InviteSecretForPassword();
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    clearPrivateUsernameLogin();
    takePrivateUsernameV1InviteSecretForPassword();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  async function mount() {
    dispose = render(() => <PrivatePasswordCard spec={{name: 'password'}}/>, document.body);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return document.querySelector('input[aria-label="LoginPassword"]') as HTMLInputElement;
  }

  async function mountStandard() {
    dispose = render(() => <StandardPasswordCard spec={{name: 'password'}}/>, document.body);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return document.querySelector('input[aria-label="LoginPassword"]') as HTMLInputElement;
  }

  it('shows one generic error for a wrong password after username sign-in', async() => {
    markPrivateUsernameLogin();
    const input = await mount();
    input.value = 'mock-password';
    (document.querySelector('button') as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.querySelector('[role="alert"]')?.textContent).toBe('invalid username or password');
    expect(document.body.textContent).not.toContain('PASSWORD_HASH_INVALID');
    expect(mocks.getInputCheckPassword).toHaveBeenCalledWith('mock-password', {hint: ''});
    expect(mocks.pushToState).toHaveBeenCalledWith('authState', {_: 'authStatePassword'});
  });

  it('sends no password, and can be submitted again, when a key exchange cannot be allowed', async() => {
    mocks.allowKeyExchange.mockRejectedValueOnce(new Error('worker gone'));
    const input = await mount();
    input.value = 'mock-password';
    const next = document.querySelector('button') as HTMLButtonElement;

    next.click();

    await vi.waitFor(() => expect(next.textContent).toContain('Error.AnError'));
    expect(next.disabled).toBe(false);
    expect(input.disabled).toBe(false);
    expect(mocks.invokeApi).not.toHaveBeenCalled();

    next.click();
    await vi.waitFor(() => expect(mocks.invokeApi).toHaveBeenCalledOnce());
  });

  it('tells a link refused on this card at once, and leaves no toast for later', async() => {
    const host = 'chat.example';
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_HOST__', host);
    await mount();

    refuseServerLink('Teagram.Server.LinkRefused', host);

    expect(document.querySelector('[role="status"]')?.textContent).toBe('Teagram.Server.LinkRefused');
    expect(getRefusedServerLink(host)).toBeUndefined();
  });

  it.each([
    ['an edit of the password', (input: HTMLInputElement) => input.dispatchEvent(new Event('input', {bubbles: true}))],
    ['"Next"', () => (document.querySelector('button') as HTMLButtonElement).click()]
  ])('takes the line about a refused link away on %s', async(_name, act) => {
    const host = 'chat.example';
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_HOST__', host);
    const input = await mount();
    refuseServerLink('Teagram.Server.LinkRefused', host);
    expect(document.querySelector('[role="status"]')).not.toBeNull();

    act(input);

    expect(document.querySelector('[role="status"]')).toBeNull();
  });

  it('lets a failed key exchange start again when the password is submitted', async() => {
    const input = await mount();
    input.value = 'mock-password';
    expect(mocks.allowKeyExchange).not.toHaveBeenCalled();

    (document.querySelector('button') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(mocks.invokeApi).toHaveBeenCalled());
    expect(mocks.allowKeyExchange).toHaveBeenCalledOnce();
  });

  it('retains the existing password error for a different sign-in method', async() => {
    const input = await mount();
    input.value = 'mock-password';
    (document.querySelector('button') as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.querySelector('button')?.textContent).toBe('PASSWORD_HASH_INVALID');
  });

  it('shows the rate-limit text for FLOOD_WAIT after username sign-in, not INCORRECT PASSWORD', async() => {
    markPrivateUsernameLogin();
    mocks.invokeApi.mockRejectedValue({type: 'FLOOD_WAIT_359'});
    const input = await mount();
    input.value = 'mock-password';
    (document.querySelector('button') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.querySelector('button')?.textContent).toBe('PasscodeLock.TooManyAttempts'));

    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.textContent).not.toContain('PASSWORD_HASH_INVALID');
    expect(input.disabled).toBe(false);
  });

  it('shows the generic error for a failure that is not a wrong password on the private password card', async() => {
    markPrivateUsernameLogin();
    mocks.invokeApi.mockRejectedValue(new TypeError('network down'));
    const input = await mount();
    input.value = 'mock-password';
    (document.querySelector('button') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.querySelector('button')?.textContent).toBe('Error.AnError'));

    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.textContent).not.toContain('PASSWORD_HASH_INVALID');
    expect(input.disabled).toBe(false);
  });

  it('shows the credential error after a rate limit, not the rate-limit text left over from before', async() => {
    markPrivateUsernameLogin();
    mocks.invokeApi
    .mockRejectedValueOnce({type: 'FLOOD_WAIT_359'})
    .mockRejectedValueOnce({type: 'PASSWORD_HASH_INVALID'});
    const input = await mount();
    input.value = 'mock-password';
    const submit = document.querySelector('button') as HTMLButtonElement;
    submit.click();
    await vi.waitFor(() => expect(submit.textContent).toBe('PasscodeLock.TooManyAttempts'));

    submit.click();
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe('invalid username or password'));

    expect(submit.textContent).toBe('Login.Next');
    expect(document.body.textContent).not.toContain('PasscodeLock.TooManyAttempts');
  });

  it('shows INCORRECT PASSWORD for a wrong password without username sign-in after a rate limit', async() => {
    mocks.invokeApi
    .mockRejectedValueOnce({type: 'FLOOD_WAIT_359'})
    .mockRejectedValueOnce({type: 'PASSWORD_HASH_INVALID'});
    const input = await mount();
    input.value = 'mock-password';
    const submit = document.querySelector('button') as HTMLButtonElement;
    submit.click();
    await vi.waitFor(() => expect(submit.textContent).toBe('PasscodeLock.TooManyAttempts'));

    submit.click();
    await vi.waitFor(() => expect(submit.textContent).toBe('PASSWORD_HASH_INVALID'));

    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it('keeps the existing SRP success path', async() => {
    const user = {_: 'user', id: 42};
    mocks.invokeApi.mockResolvedValue({_: 'auth.authorization', user});
    const input = await mount();
    input.value = 'mock-password';
    (document.querySelector('button') as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mocks.setUser).toHaveBeenCalledWith(user);
    expect(mocks.toIm).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it('resumes a v1 invite after private password authorization', async() => {
    const secret = decodeV1InviteSecret('#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f')!;
    const user = {_: 'user', id: 42};
    storePrivateUsernameV1InviteSecretForPassword(secret);
    mocks.invokeApi.mockResolvedValue({_ : 'auth.authorization', user});

    const input = await mount();
    input.value = 'mock-password';
    (document.querySelector('button') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(mocks.handleSignedInInviteLink).toHaveBeenCalledWith(secret, 'v1'));
    expect(mocks.setUser).toHaveBeenCalledWith(user);
    expect(mocks.toIm).toHaveBeenCalledOnce();
  });

  it.each([
    ['private', mount] as const,
    ['standard', mountStandard] as const
  ])('generates a fresh SRP proof for each Turnstile retry in the %s password card', async(_card, mountCard) => {
    mocks.getAppConfig.mockResolvedValue({turnstile: {site_key: 'test-site-key'}});
    const proofs = [1, 2, 3].map((value) => ({
      _: 'inputCheckPasswordSRP',
      srp_id: `${value}`,
      A: new Uint8Array([value]),
      M1: new Uint8Array([value + 10])
    }));
    mocks.getInputCheckPassword
    .mockResolvedValueOnce(proofs[0])
    .mockResolvedValueOnce(proofs[1])
    .mockResolvedValueOnce(proofs[2]);
    mocks.invokeApi
    .mockRejectedValueOnce({type: 'RECAPTCHA_CHECK_signin__test-site-key'})
    .mockRejectedValueOnce({type: 'RECAPTCHA_CHECK_signin__test-site-key'})
    .mockResolvedValueOnce({_: 'auth.authorization', user: {_: 'user', id: 42}});
    let callbacks: {action: 'signin' | 'signup', callback: (token: string) => void} | undefined;
    vi.stubGlobal('turnstile', {
      render: vi.fn((_container: HTMLElement, config: {action: 'signin' | 'signup', callback: (token: string) => void}) => {
        callbacks = config;
        return 'test-widget';
      }),
      reset: vi.fn(),
      remove: vi.fn()
    });

    const input = await mountCard();
    input.value = 'mock-password';
    (document.querySelector('button') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.querySelector('[data-testid="turnstile-challenge"]')).not.toBeNull());
    expect(callbacks?.action).toBe('signin');
    callbacks?.callback('first-signin-token');
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')).not.toBeNull());
    (document.querySelector('[data-testid="turnstile-challenge"] button') as HTMLButtonElement).click();
    callbacks?.callback('retry-signin-token');
    await vi.waitFor(() => expect(mocks.toIm).toHaveBeenCalledOnce());

    expect(mocks.check).not.toHaveBeenCalled();
    expect(mocks.getInputCheckPassword).toHaveBeenCalledTimes(3);
    expect(mocks.invokeApi).toHaveBeenNthCalledWith(1, 'auth.checkPassword', {
      password: proofs[0]
    });
    expect(mocks.invokeApi).toHaveBeenNthCalledWith(2, 'invokeWithReCaptcha', {
      token: 'first-signin-token',
      query: {_: 'auth.checkPassword', password: proofs[1]}
    });
    expect(mocks.invokeApi).toHaveBeenNthCalledWith(3, 'invokeWithReCaptcha', {
      token: 'retry-signin-token',
      query: {_: 'auth.checkPassword', password: proofs[2]}
    });
    expect(mocks.setUser).toHaveBeenCalledWith({_: 'user', id: 42});
  });

  it.each([
    ['private', mount, markPrivateUsernameLogin] as const,
    ['standard', mountStandard, () => {}] as const
  ])('explains unavailable recovery on the %s password card', async(_card, mountCard, setup) => {
    setup();
    await mountCard();
    mocks.requestRecovery.mockRejectedValue({type: 'PASSWORD_RECOVERY_NA'});
    const onForgotPassword = mocks.anchorCallback.mock.calls[0]?.[0] as (() => void) | undefined;

    expect(onForgotPassword).toBeTypeOf('function');
    onForgotPassword!();
    if(_card === 'standard') {
      await vi.waitFor(() => expect(mocks.showConfirmation).toHaveBeenCalledTimes(2));
      expect(mocks.showConfirmation).toHaveBeenNthCalledWith(1, {
        titleLangKey: 'Login.ResetPassword.Title',
        descriptionLangKey: 'Login.ResetPassword.NoEmailText',
        button: {langKey: 'Login.ResetPassword.ResetAccount', isDanger: true}
      });
      expect(mocks.showConfirmation).toHaveBeenNthCalledWith(2, {
        titleLangKey: 'Login.ResetAccount.Title',
        descriptionLangKey: 'Login.ResetAccount.Text',
        button: {langKey: 'Login.ResetPassword.ResetAccount', isDanger: true}
      });
      expect(mocks.deleteAccount).toHaveBeenCalledWith('Forgot password');
      expect(mocks.navigate).toHaveBeenCalledWith({name: 'signIn'});
    } else {
      await vi.waitFor(() => expect(mocks.showConfirmation).toHaveBeenCalledOnce());
      expect(mocks.showConfirmation).toHaveBeenCalledWith({
        titleLangKey: 'Teagram.PasswordRecovery.Title',
        descriptionLangKey: 'Teagram.PasswordRecovery.Unavailable',
        button: {langKey: 'OK', isCancel: true}
      });
      expect(mocks.deleteAccount).not.toHaveBeenCalled();
      expect(mocks.navigate).not.toHaveBeenCalled();
    }
    expect(mocks.toastNew).not.toHaveBeenCalled();
  });

  it.each([
    ['private', mount, markPrivateUsernameLogin] as const,
    ['standard', mountStandard, () => {}] as const
  ])('handles dismissing unavailable recovery on the %s password card', async(_card, mountCard, setup) => {
    setup();
    await mountCard();
    mocks.requestRecovery.mockRejectedValueOnce({type: 'PASSWORD_RECOVERY_NA'});
    mocks.showConfirmation.mockRejectedValueOnce(undefined);
    const onForgotPassword = mocks.anchorCallback.mock.calls[0]?.[0] as (() => void) | undefined;
    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandledRejection);

    try {
      onForgotPassword!();
      await vi.waitFor(() => expect(mocks.showConfirmation).toHaveBeenCalledOnce());
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(unhandled).toEqual([]);

      onForgotPassword!();
      await vi.waitFor(() => expect(mocks.requestRecovery).toHaveBeenCalledTimes(2));
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });

  it.each([
    ['private', mount, markPrivateUsernameLogin] as const,
    ['standard', mountStandard, () => {}] as const
  ])('surfaces unexpected recovery popup errors on the %s password card', async(_card, mountCard, setup) => {
    setup();
    await mountCard();
    mocks.requestRecovery.mockRejectedValueOnce({type: 'PASSWORD_RECOVERY_NA'});
    mocks.showConfirmation.mockRejectedValueOnce(new Error('popup failed'));
    const onForgotPassword = mocks.anchorCallback.mock.calls[0]?.[0] as (() => void) | undefined;
    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandledRejection);

    try {
      onForgotPassword!();
      await vi.waitFor(() => expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'}));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(unhandled).toEqual([]);

      onForgotPassword!();
      await vi.waitFor(() => expect(mocks.requestRecovery).toHaveBeenCalledTimes(2));
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });

  it('clears the transient username-flow marker when password card is cancelled', async() => {
    markPrivateUsernameLogin();
    await mount();

    dispose();
    dispose = undefined;

    expect(isPrivateUsernameLogin()).toBe(false);
  });
});
