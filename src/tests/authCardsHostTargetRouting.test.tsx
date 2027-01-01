import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import deferred from './helpers/deferred';

const mocks = vi.hoisted(() => ({
  privateTarget: false,
  renderRealQrCard: false,
  currentAccount: 1,
  reload: vi.fn(),
  invokeApi: vi.fn(),
  getAppConfig: vi.fn(),
  setBaseDcId: vi.fn(),
  setUser: vi.fn(),
  pushToState: vi.fn(),
  getServerTimeOffset: vi.fn(),
  getUserIds: vi.fn(),
  paintQrCode: vi.fn(),
  getPasswordState: vi.fn(),
  getInputCheckPassword: vi.fn(),
  requestRecovery: vi.fn(),
  deleteAccount: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  sessionGet: vi.fn(),
  sessionSet: vi.fn(),
  sessionDelete: vi.fn(),
  navigateCard: vi.fn(),
  bootstrapIm: vi.fn(),
  privateCardImportError: undefined as Error | undefined,
  passwordCardLoads: undefined as Promise<void> | undefined
}));

vi.mock('@config/mtprotoTarget', () => ({
  isPrivateMtprotoTarget: () => mocks.privateTarget
}));

vi.mock('@config/app', () => ({default: {id: 1, hash: 'test'}}));

vi.mock('@components/scrollable2', () => ({
  default: (props: any) => <div class={props.class}>{props.children}</div>
}));
vi.mock('@components/appNavigationController', () => ({default: {reload: mocks.reload}}));

vi.mock('@components/buttonTsx', () => {
  const Button = (props: any) => (
    <button ref={props.ref} class={props.class} disabled={props.disabled} onClick={props.onClick}>
      {props.children ?? ({
        'Login.QR.Cancel': mocks.privateTarget ? 'Sign in with username' : 'Log in by phone number >',
        'Login.QR.Retry': 'Try again',
        'BotWebViewReloadPage': 'Reload Page',
        'Login.QR.Username': 'Sign in with username'
      } as Record<string, string>)[props.text] ?? props.text}
    </button>
  );
  Button.Icon = (props: any) => (
    <button aria-label={props.icon} class={props.class} onClick={props.onClick}>
      {props.icon}
    </button>
  );
  return {default: Button};
});

vi.mock('@components/inputField', () => ({
  default: class {
    container = document.createElement('div');
    input = document.createElement('input');

    constructor(options: {labelText: string}) {
      this.input.type = 'text';
      this.input.setAttribute('aria-label', options.labelText);
      this.container.append(this.input);
    }

    get value() {
      return this.input.value;
    }

    setValueSilently(value: string) {
      this.input.value = value;
    }
  }
}));

vi.mock('@components/languageChangeButton', () => ({default: (): null => null}));
vi.mock('@components/iconTsx', () => ({IconTsx: (props: any) => <span>{props.icon}</span>}));
vi.mock('@components/passkeyLoginButton', () => ({default: (): null => null}));
vi.mock('@components/putPreloader', () => ({
  putPreloader: (host: HTMLElement) => {
    const element = document.createElement('div');
    element.className = 'preloader';
    host.appendChild(element);
    return element;
  }
}));

vi.mock('@components/mediaHeader', () => {
  const Header = (props: any) => <header>{props.children}</header>;
  Header.Sticker = (props: any) => <div ref={props.ref}>{props.element}</div>;
  Header.Title = (props: any) => <h1 class="media-header__title">{props.children}</h1>;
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

vi.mock('@components/popups/simpleConfirmation', () => ({SimpleConfirmationPopup: {show: vi.fn()}}));
vi.mock('@components/toast', () => ({toastNew: vi.fn()}));
vi.mock('@components/wrappers/wrapDuration', () => ({wrapFormattedDuration: vi.fn()}));
vi.mock('@environment/touchSupport', () => ({default: true}));
vi.mock('@environment/userAgent', () => ({IS_FIREFOX: false, IS_MOBILE_SAFARI: false, IS_SAFARI: false}));
vi.mock('@helpers/dom/anchorCallback', () => ({default: vi.fn(() => document.createElement('a'))}));
vi.mock('@helpers/dom/cancelEvent', () => ({default: (event?: Event) => event?.preventDefault()}));
vi.mock('@helpers/dom/focusWhenConnected', () => ({default: vi.fn(() => () => {})}));
vi.mock('@helpers/dom/htmlToSpan', () => ({default: vi.fn(() => document.createElement('span'))}));
vi.mock('@helpers/dom/loadFonts', () => ({default: vi.fn(() => Promise.resolve())}));
vi.mock('@helpers/dom/replaceContent', () => ({default: vi.fn()}));
vi.mock('@helpers/bytes/bytesCmp', () => ({default: (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length && Array.from(a).every((byte, i) => byte === b[i])}));
vi.mock('@helpers/bytes/bytesToBase64', () => ({default: () => 'c2VjcmV0LXRva2Vu'}));
vi.mock('@helpers/fixBase64String', () => ({default: (value: string) => value}));
vi.mock('@helpers/qrCode/paintQrCode', () => ({paintQrCode: mocks.paintQrCode}));
vi.mock('@helpers/formatDuration', () => ({default: vi.fn()}));
vi.mock('@helpers/mediaSizes', () => ({default: {isMobile: false}}));
vi.mock('@helpers/schedulers', () => ({doubleRaf: vi.fn(() => Promise.resolve())}));
vi.mock('@helpers/schedulers/pause', () => ({default: vi.fn(() => Promise.resolve())}));
vi.mock('qr-code-styling', async() => ({
  default: class {
    append(host: HTMLElement) {
      host.appendChild(document.createElement('canvas'));
    }
  }
}));
vi.mock('@helpers/string/classNames', () => ({
  default: (...values: Array<string | undefined | false>) => values.filter(Boolean).join(' ')
}));
vi.mock('@helpers/themeController', () => ({default: {isNight: () => false, switchTheme: vi.fn()}}));
vi.mock('@lib/accounts/changeAccount', () => ({changeAccount: vi.fn()}));
vi.mock('@lib/accounts/accountController', () => ({default: {getUserIds: mocks.getUserIds}}));
vi.mock('@lib/accounts/getCurrentAccount', () => ({getCurrentAccount: () => mocks.currentAccount}));
vi.mock('@lib/accounts/getValidatedAccount', () => ({getValidatedAccount: (value: number) => value}));
vi.mock('@lib/langPack', () => ({
  i18n: (key: string) => {
    const element = document.createElement('span');
    element.textContent = ({
      'Login.QR.Title': 'Log in by QR Code',
      'Login.QR.Subtitle': 'Scan with Telegram app on your phone',
      'Login.QR.Help1': 'Open Telegram on your phone',
      'Login.QR.Help2': 'Go to Settings > Devices > Add Device',
      'Login.QR.Help3': 'Point your phone at this screen to confirm login',
      'Login.QR.Unsupported.Title': 'QR code sign-in unavailable',
      'Login.QR.Unsupported.Text': 'This server doesn\'t support QR code sign-in.'
    } as Record<string, string>)[key] || key;
    return element;
  }
}));
vi.mock('@lib/richTextProcessor/wrapEmojiText', () => ({default: vi.fn()}));
vi.mock('@lib/rootScope', () => ({
  default: {
    managers: {
      apiManager: {
        invokeApi: mocks.invokeApi,
        getAppConfig: mocks.getAppConfig,
        setBaseDcId: mocks.setBaseDcId,
        setUser: mocks.setUser,
        allowKeyExchange: vi.fn()
      },
      appStateManager: {pushToState: mocks.pushToState},
      timeManager: {getServerTimeOffset: mocks.getServerTimeOffset},
      passwordManager: {
        getState: mocks.getPasswordState,
        getInputCheckPassword: mocks.getInputCheckPassword,
        requestRecovery: mocks.requestRecovery
      },
      appAccountManager: {deleteAccount: mocks.deleteAccount}
    },
    addEventListener: mocks.addEventListener,
    removeEventListener: mocks.removeEventListener
  }
}));
vi.mock('@lib/guestAccountLifecycle', () => ({
  createCurrentGuestAccountLifecycle: () => ({
    reauthenticate: async() => ({kind: 'noGuest'}),
    create: async() => ({kind: 'noGuest'})
  })
}));
vi.mock('@lib/sessionStorage', () => ({
  default: {get: mocks.sessionGet, set: mocks.sessionSet, delete: mocks.sessionDelete}
}));
vi.mock('@vendor/solid-transition-group', async() => {
  const {children} = await import('solid-js');
  return {
    Transition: (props: any) => {
      const child = children(() => props.children);
      return <>{child()}</>;
    }
  };
});

vi.mock('@/pages/AuthCard', () => ({
  default: (props: any) => <section class={props.class}>{props.header}{props.children}</section>
}));
vi.mock('@/pages/authFlow', async() => {
  const {createContext, createSignal, useContext} = await import('solid-js');
  const [currentCard, setCurrentCard] = createSignal<any>(null);
  const AuthFlowContext = createContext<any>();
  return {
    AuthFlowContext,
    currentCard,
    matchCard: (name: string) => currentCard()?.name === name ? currentCard() : null,
    navigateAuth: (spec: any) => {
      mocks.navigateCard(spec);
      setCurrentCard(spec);
    },
    useAuthFlow: () => useContext(AuthFlowContext)
  };
});
vi.mock('@/pages/authFlow.module.scss', () => ({
  default: {
    host: 'host',
    hostExit: 'host-exit',
    hostExiting: 'host-exiting',
    hostEnter: 'host-enter',
    hostEntering: 'host-entering',
    leaving: 'leaving',
    closeButton: 'close-button',
    themeButton: 'theme-button',
    scrollable: 'scrollable',
    placeholder: 'placeholder',
    placeholderTop: 'placeholder-top',
    cardsContainer: 'cards-container',
    cardEnterActive: 'card-enter-active',
    cardExitActive: 'card-exit-active',
    cardEnter: 'card-enter',
    cardEnterTo: 'card-enter-to',
    cardExit: 'card-exit',
    cardExitTo: 'card-exit-to',
    pageSignIn: 'page-sign-in',
    logoContainer: 'logo-container',
    logo: 'logo',
    pagePassword: 'page-password',
    errorLabel: 'error-label',
    forgotLink: 'forgot-link'
  }
}));
vi.mock('@/pages/bootstrapIm', () => ({bootstrapIm: mocks.bootstrapIm}));
// the real card, whose chunk a test can hold back
vi.mock('@/pages/cards/PrivatePasswordCard', async(importOriginal) => {
  const {default: Card} = await importOriginal<typeof import('@/pages/cards/PrivatePasswordCard')>();
  const {createComponent, lazy} = await import('solid-js');
  return {
    default: (props: any) => createComponent(mocks.passwordCardLoads ?
      lazy(() => mocks.passwordCardLoads.then(() => ({default: Card}))) : Card, props)
  };
});
vi.mock('@/pages/cards/SignInCard', () => ({
  default: () => <div data-card="official-signIn"/>
}));
vi.mock('@/pages/cards/AuthCodeCard', () => ({
  default: () => <div data-card="official-authCode"/>
}));
vi.mock('@/pages/cards/PasswordCard', () => ({
  default: () => <div data-card="official-password"/>
}));
vi.mock('@/pages/cards/SignUpCard', () => ({
  default: () => <div data-card="official-signUp"/>
}));
vi.mock('@/pages/cards/EmailRecoverCard', () => ({
  default: () => <div data-card="emailRecover"/>
}));
vi.mock('@/pages/cards/SignQRCard', async(importOriginal) => {
  const {default: SignQRCard} = await importOriginal<typeof import('@/pages/cards/SignQRCard')>();
  return {
    default: (props: any) => mocks.privateTarget && mocks.renderRealQrCard ?
      <SignQRCard {...props}/> :
      mocks.privateTarget ?
        <button>Sign in with username</button> :
        <div data-card="official-signQR"/>
  };
});
vi.mock('@/pages/cards/SignImportCard', () => ({
  default: () => <div data-card="signImport"/>
}));
const SENT_CODE = {
  _: 'auth.sentCode',
  phone_code_hash: 'mock-code-hash',
  type: {_ : 'auth.sentCodeTypeApp', length: 5},
  timeout: 60
};

const SRP_PASSWORD = {_: 'inputCheckPasswordSRP', srp_id: '1', A: new Uint8Array([1]), M1: new Uint8Array([2])};

const USERNAME = 'Alice_123';
const AUTH_CODE = {
  _: 'auth.sentCode',
  phone_code_hash: 'mock-code-hash',
  type: {_ : 'auth.sentCodeTypeApp', length: 5},
  timeout: 60
} as const;
const SIGN_UP = {phone_number: '+12025550123', phone_code_hash: 'mock-code-hash'} as const;

type CardSpec = import('@/pages/authFlow').CardSpec;

describe('AuthCardsHost target-specific routing', () => {
  let dispose: VoidFunction;
  let consoleSpies: ReturnType<typeof vi.spyOn>[];

  beforeEach(() => {
    mocks.privateTarget = false;
    mocks.passwordCardLoads = undefined;
    mocks.renderRealQrCard = false;
    mocks.currentAccount = 1;
    mocks.reload.mockClear();
    mocks.invokeApi.mockReset();
    mocks.getAppConfig.mockReset().mockResolvedValue({registration_mode: 'closed'});
    mocks.setUser.mockReset();
    mocks.pushToState.mockReset();
    mocks.getPasswordState.mockReset().mockResolvedValue({hint: ''});
    mocks.getInputCheckPassword.mockReset().mockResolvedValue(SRP_PASSWORD);
    mocks.requestRecovery.mockReset().mockResolvedValue({email_pattern: 'a***@example.test'});
    mocks.deleteAccount.mockReset().mockResolvedValue(undefined);
    mocks.addEventListener.mockReset();
    mocks.removeEventListener.mockReset();
    mocks.sessionGet.mockReset().mockResolvedValue(undefined);
    mocks.sessionSet.mockReset().mockResolvedValue(undefined);
    mocks.sessionDelete.mockReset().mockResolvedValue(undefined);
    mocks.setBaseDcId.mockReset().mockResolvedValue(undefined);
    mocks.navigateCard.mockReset();
    mocks.bootstrapIm.mockReset();
    mocks.getServerTimeOffset.mockReset().mockResolvedValue(0);
    mocks.getUserIds.mockReset().mockResolvedValue([]);
    mocks.paintQrCode.mockReset();
    consoleSpies = [];
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    consoleSpies.forEach((spy) => spy.mockRestore());
    document.body.replaceChildren();
  });

  async function mount(privateTarget: boolean, spec: CardSpec, currentAccount = 1) {
    mocks.privateTarget = privateTarget;
    mocks.currentAccount = currentAccount;
    const authFlow = await import('@/pages/authFlow');
    const {default: AuthCardsHost} = privateTarget ?
      // @ts-expect-error Vite query IDs keep the module-level target isolated per build mode
      await import('@/pages/AuthCardsHost?private-target-test') :
      // @ts-expect-error Vite query IDs keep the module-level target isolated per build mode
      await import('@/pages/AuthCardsHost?official-target-test');
    authFlow.navigateAuth(spec);
    mocks.navigateCard.mockClear();
    // * a back handler, so the back button is shown: which slots get one is backToPreviousAccount's test
    dispose = render(() => <AuthCardsHost back={async() => {}}/>, document.body);
    return authFlow.navigateAuth;
  }

  async function waitForSelector(selector: string) {
    await vi.waitFor(() => expect(document.querySelector(selector)).not.toBeNull(), {timeout: 5000});
  }

  async function waitForUsername() {
    await waitForSelector('input[aria-label="Username"]');
  }

  async function submitUsernameAndNavigateToQr(pendingSignIn: Promise<unknown>) {
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockReturnValueOnce(pendingSignIn);
    const navigateAuth = await mount(true, {name: 'signIn'});
    await waitForUsername();

    const username = document.querySelector('input[aria-label="Username"]') as HTMLInputElement;
    username.value = USERNAME;
    username.dispatchEvent(new Event('input', {bubbles: true}));
    Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Next')!.click();
    await vi.waitFor(() => expect(mocks.invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode', 'auth.signIn']));

    navigateAuth({name: 'signQR'});
    await vi.waitFor(() => expect(document.body.textContent).toContain('Sign in with your username'));
    mocks.navigateCard.mockClear();
  }

  it('shows the username form from private sign-in without requesting a phone code', async() => {
    await mount(true, {name: 'signIn'}, 2);
    await waitForUsername();

    expect(document.querySelector('input[aria-label="Username"]')).not.toBeNull();
    expect(document.querySelector('input[type="tel"]')).toBeNull();
    expect(Array.from(document.querySelectorAll('button')).some((button) => button.textContent === 'Next')).toBe(true);
    expect(document.querySelector('button[aria-label="back"]')).not.toBeNull();
    expect(mocks.invokeApi).not.toHaveBeenCalled();
  });

  it.each([
    ['authCode', {name: 'authCode', payload: AUTH_CODE} as CardSpec],
    ['signUp', {name: 'signUp', payload: SIGN_UP} as CardSpec]
  ])('replaces restored private %s state with the username form', async(_name, spec) => {
    await mount(true, spec);
    await waitForUsername();

    expect(document.querySelector('input[type="tel"]')).toBeNull();
    expect(mocks.invokeApi).not.toHaveBeenCalled();
  });

  it('routes username sign-in through the private password step and redacts credential errors', async() => {
    const rawPasswordError = {type: 'PASSWORD_HASH_INVALID', message: 'server rejected ' + USERNAME};
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockRejectedValueOnce({type: 'SESSION_PASSWORD_NEEDED'})
    .mockRejectedValueOnce(rawPasswordError);
    consoleSpies = ['debug', 'info', 'log', 'warn', 'error'].map((key) => vi.spyOn(console, key as any));
    await mount(true, {name: 'signIn'});
    await waitForUsername();

    const username = document.querySelector('input[aria-label="Username"]') as HTMLInputElement;
    username.value = USERNAME;
    username.dispatchEvent(new Event('input', {bubbles: true}));
    Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Next')!.click();
    await waitForSelector('input[aria-label="LoginPassword"]');

    expect(document.querySelector('[data-card="official-password"]')).toBeNull();
    expect(mocks.invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode', 'auth.signIn']);
    expect(mocks.navigateCard).toHaveBeenCalledWith({name: 'password'});

    const password = document.querySelector('input[aria-label="LoginPassword"]') as HTMLInputElement;
    password.value = 'mock-password';
    Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Login.Next')!.click();
    await waitForSelector('[role="alert"]');

    expect(document.querySelector('[role="alert"]')?.textContent).toBe('invalid username or password');
    expect(mocks.getInputCheckPassword).toHaveBeenCalledWith('mock-password', {hint: ''});
    expect(mocks.invokeApi).toHaveBeenLastCalledWith('auth.checkPassword', {password: SRP_PASSWORD});
    const attributes = Array.from(document.body.querySelectorAll('*'))
    .flatMap((element) => Array.from(element.attributes).map((attribute) => attribute.value))
    .join('\n');
    expect(document.body.innerHTML).not.toContain(USERNAME);
    expect(document.body.innerHTML).not.toContain(rawPasswordError.message);
    expect(attributes).not.toContain(USERNAME);
    expect(attributes).not.toContain(rawPasswordError.message);
    expect(location.href).not.toContain(USERNAME);
    const logs = JSON.stringify(consoleSpies.flatMap((spy) => spy.mock.calls));
    expect(logs).not.toContain(USERNAME);
    expect(logs).not.toContain(rawPasswordError.message);
  });

  it('keeps the sent name locked on the outgoing card while the password card loads', async() => {
    const loading = deferred<void>();
    mocks.passwordCardLoads = loading.promise;
    mocks.invokeApi
    .mockResolvedValueOnce(SENT_CODE)
    .mockRejectedValueOnce({type: 'SESSION_PASSWORD_NEEDED'});
    await mount(true, {name: 'signIn'});
    await waitForUsername();

    const username = document.querySelector('input[aria-label="Username"]') as HTMLInputElement;
    username.value = USERNAME;
    username.dispatchEvent(new Event('input', {bubbles: true}));
    Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Next')!.click();
    await vi.waitFor(() => expect(mocks.navigateCard).toHaveBeenCalledWith({name: 'password'}));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(username.isConnected).toBe(true);
    expect(document.body.textContent).toContain('Please wait…');
    expect(username.value).toBe(USERNAME);
    expect(username.readOnly).toBe(true);

    loading.resolve();
    await waitForSelector('input[aria-label="LoginPassword"]');
    expect(username.isConnected).toBe(false);
  });

  it('keeps pending username work from changing the host after navigating away', async() => {
    let resolveSendCode!: (value: typeof SENT_CODE) => void;
    mocks.invokeApi.mockReturnValueOnce(new Promise((resolve) => {
      resolveSendCode = resolve;
    }));
    const navigateAuth = await mount(true, {name: 'signIn'});
    await waitForUsername();

    const username = document.querySelector('input[aria-label="Username"]') as HTMLInputElement;
    username.value = USERNAME;
    username.dispatchEvent(new Event('input', {bubbles: true}));
    Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'Next')!.click();
    await vi.waitFor(() => expect(mocks.invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode']));
    navigateAuth({name: 'signQR'});
    await vi.waitFor(() => expect(document.body.textContent).toContain('Sign in with your username'));
    mocks.navigateCard.mockClear();

    resolveSendCode(SENT_CODE);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mocks.invokeApi.mock.calls.map(([method]) => method)).toEqual(['auth.sendCode']);
    expect(mocks.navigateCard).not.toHaveBeenCalled();
    expect(mocks.setUser).not.toHaveBeenCalled();
    expect(mocks.bootstrapIm).not.toHaveBeenCalled();
    expect(document.querySelector('input[aria-label="Username"]')).not.toBeNull();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.textContent).toContain('Sign in with your username');
  });

  it('does not authorize or enter the IM when auth.signIn succeeds after navigating away', async() => {
    const pendingSignIn = deferred<unknown>();
    await submitUsernameAndNavigateToQr(pendingSignIn.promise);

    pendingSignIn.resolve({_: 'auth.authorization', user: {_: 'user', id: 42}});
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mocks.setUser).not.toHaveBeenCalled();
    expect(mocks.bootstrapIm).not.toHaveBeenCalled();
    expect(mocks.navigateCard).not.toHaveBeenCalled();
    expect(document.querySelector('input[aria-label="Username"]')).not.toBeNull();
    expect(document.querySelector('input[aria-label="LoginPassword"]')).toBeNull();
    expect(document.body.textContent).toContain('Sign in with your username');
  });

  it('does not navigate to password when auth.signIn requires it after navigating away', async() => {
    const pendingSignIn = deferred<unknown>();
    await submitUsernameAndNavigateToQr(pendingSignIn.promise);

    pendingSignIn.reject({type: 'SESSION_PASSWORD_NEEDED'});
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mocks.setUser).not.toHaveBeenCalled();
    expect(mocks.bootstrapIm).not.toHaveBeenCalled();
    expect(mocks.navigateCard).not.toHaveBeenCalledWith({name: 'password'});
    expect(document.querySelector('input[aria-label="Username"]')).not.toBeNull();
    expect(document.querySelector('input[aria-label="LoginPassword"]')).toBeNull();
    expect(document.body.textContent).toContain('Sign in with your username');
  });

  it('routes private QR navigation directly to username sign-in', async() => {
    await mount(true, {name: 'signQR'});
    await waitForUsername();

    expect(document.body.textContent).toContain('Sign in with your username');
    expect(document.body.textContent).not.toMatch(/QR code|phone number/i);
    expect(document.querySelector('input[type="tel"]')).toBeNull();
    expect(document.querySelector('canvas')).toBeNull();
    expect(mocks.invokeApi).not.toHaveBeenCalled();
  });

  it('routes private web-token import state to username sign-in', async() => {
    await mount(true, {
      name: 'signImport',
      payload: {token: 'synthetic-token', userId: 1, dcId: 1, isTest: false, tgAddr: ''}
    });
    await waitForUsername();

    expect(document.body.textContent).toContain('Sign in with your username');
    expect(document.querySelector('[data-card="signImport"]')).toBeNull();
    expect(mocks.invokeApi).not.toHaveBeenCalled();
  });

  it('retains every official phone-sign-in card mapping', async() => {
    const cases: Array<[CardSpec, string]> = [
      [{name: 'signIn'}, '[data-card="official-signIn"]'],
      [{name: 'authCode', payload: AUTH_CODE}, '[data-card="official-authCode"]'],
      [{name: 'signUp', payload: SIGN_UP}, '[data-card="official-signUp"]'],
      [{name: 'password'}, '[data-card="official-password"]'],
      [{name: 'signQR'}, '[data-card="official-signQR"]']
    ];

    for(const [spec, selector] of cases) {
      await mount(false, spec);
      await waitForSelector(selector);
      expect(document.querySelector(selector)).not.toBeNull();
      dispose();
      dispose = undefined;
      document.body.replaceChildren();
    }
  });

  it('reports a rejected private card import after the host has mounted', async() => {
    mocks.privateCardImportError = new Error('private sign-in card chunk failed');
    vi.doMock('@/pages/cards/PrivateSignInCard', async() => { throw mocks.privateCardImportError; });
    vi.resetModules();
    mocks.privateTarget = true;
    const onCardLoadError = vi.fn();

    try {
      const authFlow = await import('@/pages/authFlow');
      authFlow.navigateAuth({name: 'signIn'});
      // @ts-expect-error Vite query IDs keep the failing lazy import isolated from other target tests
      const {default: Host} = await import('@/pages/AuthCardsHost?private-card-import-failure');
      dispose = render(() => <Host back={async() => {}} onCardLoadError={onCardLoadError}/>, document.body);
      expect(onCardLoadError).not.toHaveBeenCalled();
      await vi.waitFor(() => {
        expect(onCardLoadError).toHaveBeenCalledOnce();
        expect(onCardLoadError.mock.calls[0][0]).toMatchObject({cause: mocks.privateCardImportError});
      });
    } finally {
      dispose?.();
      dispose = undefined;
      vi.doUnmock('@/pages/cards/PrivateSignInCard');
      mocks.privateCardImportError = undefined;
      vi.resetModules();
    }
  });

  it('tells a waiting startup card that the sign-in card did not load', async() => {
    vi.doMock('@/pages/cards/PrivateSignInCard', async() => { throw new Error('chunk'); });
    vi.resetModules();
    mocks.privateTarget = true;
    const failed = vi.fn();
    window.addEventListener('teagram-auth-card-failed', failed);
    consoleSpies.push(vi.spyOn(console, 'error').mockImplementation(() => {}));

    try {
      const authFlow = await import('@/pages/authFlow');
      authFlow.navigateAuth({name: 'signIn'});
      // @ts-expect-error Vite query IDs keep the failing lazy import isolated from other target tests
      const {default: Host} = await import('@/pages/AuthCardsHost?private-card-import-told');
      dispose = render(() => <Host back={async() => {}}/>, document.body);

      await vi.waitFor(() => expect(failed).toHaveBeenCalled());
    } finally {
      window.removeEventListener('teagram-auth-card-failed', failed);
      dispose?.();
      dispose = undefined;
      vi.doUnmock('@/pages/cards/PrivateSignInCard');
      vi.resetModules();
    }
  });

  it('leaves its reload button to a startup card that says so itself', async() => {
    vi.doMock('@/pages/cards/PrivateSignInCard', async() => { throw new Error('chunk'); });
    vi.resetModules();
    mocks.privateTarget = true;
    const claim = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener('teagram-auth-card-failed', claim);
    consoleSpies.push(vi.spyOn(console, 'error').mockImplementation(() => {}));

    try {
      const authFlow = await import('@/pages/authFlow');
      authFlow.navigateAuth({name: 'signIn'});
      // @ts-expect-error Vite query IDs keep the failing lazy import isolated from other target tests
      const {default: Host} = await import('@/pages/AuthCardsHost?private-card-import-claimed');
      dispose = render(() => <Host back={async() => {}}/>, document.body);

      await vi.waitFor(() => expect(claim).toHaveBeenCalled());
      expect(document.body.textContent).not.toContain('Reload Page');
      expect(document.body.textContent).not.toContain('BotWebViewReloadPage');
    } finally {
      window.removeEventListener('teagram-auth-card-failed', claim);
      dispose?.();
      dispose = undefined;
      vi.doUnmock('@/pages/cards/PrivateSignInCard');
      vi.resetModules();
    }
  });

  it('logs a rejected card import when the host has no load-error handler', async() => {
    mocks.privateCardImportError = new Error('private sign-in card chunk failed');
    vi.doMock('@/pages/cards/PrivateSignInCard', async() => { throw mocks.privateCardImportError; });
    vi.resetModules();
    mocks.privateTarget = true;
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    consoleSpies.push(consoleError);

    try {
      const authFlow = await import('@/pages/authFlow');
      authFlow.navigateAuth({name: 'signIn'});
      // @ts-expect-error Vite query IDs keep the failing lazy import isolated from other target tests
      const {default: Host} = await import('@/pages/AuthCardsHost?private-card-import-no-handler');
      dispose = render(() => <Host back={async() => {}}/>, document.body);

      await vi.waitFor(() => expect(consoleError).toHaveBeenCalledWith(
        'auth card failed to load',
        expect.objectContaining({cause: mocks.privateCardImportError})
      ));
      const reloadButton = Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Reload Page');
      expect(reloadButton).toBeDefined();
      reloadButton!.click();
      expect(mocks.reload).toHaveBeenCalledOnce();
    } finally {
      dispose?.();
      dispose = undefined;
      vi.doUnmock('@/pages/cards/PrivateSignInCard');
      mocks.privateCardImportError = undefined;
      vi.resetModules();
    }
  });
});
