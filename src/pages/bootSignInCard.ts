import {putPreloader} from '@components/putPreloader';
import {getBootShell, type BootShellString} from '@config/bootShell';
import Modes from '@config/modes';
import themeController from '@helpers/themeController';
import {setAppSettingsSilent} from '@stores/appSettings';
import {SETTINGS_INIT} from '@config/state';
import IS_TOUCH_SUPPORTED from '@environment/touchSupport';
import {isPrivateUsername} from '@/pages/privateUsernameAuth';
import {createServerFoot} from '@/pages/serverFoot';
import {createCarriedInputEvent} from '@helpers/serverUsername';
import {dismissRefusedServerLink} from '@helpers/refusedServerLink';
import {createBootWallpaper} from '@/pages/bootWallpaper';
import styles from '@/pages/authFlow.module.scss';
// with this chunk, not after it: the server is asked for only once the card's strings are there
import langBoot from '@/langBoot';

export type BootText = (key: BootShellString, ...args: (string | Node)[]) => (string | Node)[];

export type BootCardLine = {key: BootShellString, args?: (string | Node)[]};

export type BootCardState = {
  // no server field on Teagram's server
  field?: 'entry' | 'readOnly',
  hideUsername?: boolean,
  usernameReadOnly?: boolean,
  busy?: 'Teagram.Server.Checking' | 'Teagram.Server.Connecting' | 'pleaseWait',
  // the server field, the buttons and the foot link all wait
  locked?: boolean,
  retry?: boolean,
  error?: BootCardLine,
  fieldError?: BootCardLine,
  createAccount?: boolean,
  cancel?: boolean,
  foot?: 'Teagram.Server.UseAnother' | 'Teagram.Server.UseTeagram',
  serverLine?: string,
  refused?: BootCardLine
};

export type BootCardHandlers = {
  submit: () => void,
  createAccount?: () => void,
  cancel?: () => void,
  foot?: () => void,
  hostInput?: () => void
};

// The saved strings of the language the app last used, else the built-in English ones. The server
// strings, the key warnings among them, are always built in: any server a visitor has used can
// write the saved ones
export async function loadBootText(): Promise<BootText> {
  const english: Record<string, string> = langBoot;
  const saved = getBootShell().strings;
  return (key, ...args) => {
    const template = (!key.startsWith('Teagram.Server.') && saved?.[key]) || english[key];
    return template.split(/%(?:\d+\$)?s/).flatMap((part, index) => index && args.length ? [args.shift(), part] : [part]);
  };
}

// A string the saved pack lacks is English, also on a right-to-left card: each keeps its own direction
export function isolate(content: (string | Node)[]) {
  const element = document.createElement('bdi');
  element.append(...content);
  return element;
}

function applyBootTheme() {
  const {cssText, night, rtl} = getBootShell();
  const root = document.documentElement;
  if(rtl || Modes.rtl) {
    root.dir = 'rtl';
    root.classList.add('is-rtl');
  }
  // as the app does once it loads: the focus rings hang on the class, and pinch zoom comes back
  if(Modes.a11y) {
    root.classList.add('a11y');
    const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    if(viewport) viewport.content = viewport.content.replace(/,(maximum-scale=1|user-scalable=no)/g, '');
  }

  if(cssText) {
    root.style.cssText = cssText;
    root.classList.toggle('night', !!night);
  } else {
    // nothing saved: the default settings, which follow the system's colour scheme
    setAppSettingsSilent(SETTINGS_INIT);
    themeController.setThemeListener();
  }
}

function createInput(label: (string | Node)[] | string, attributes: Record<string, string>) {
  const container = document.createElement('div');
  container.className = 'input-field';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'input-field-input is-empty';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.required = true;
  Object.entries(attributes).forEach(([name, value]) => input.setAttribute(name, value));
  const border = document.createElement('div');
  border.className = 'input-field-border';
  const labelElement = document.createElement('label');
  labelElement.append(...(typeof label === 'string' ? [label] : label));
  input.addEventListener('input', () => input.classList.toggle('is-empty', !input.value));
  container.append(input, border, labelElement);
  return {container, input};
}

function createElement<T extends keyof HTMLElementTagNameMap>(tag: T, className: string) {
  const element = document.createElement(tag);
  element.className = className;
  return element;
}

// The sign-in card as the app draws it, without the app: its workers are bound to a server, so
// nothing of it loads until one is verified and connected.
export function createBootSignInCard(text: BootText, handlers: BootCardHandlers) {
  applyBootTheme();
  let state: BootCardState = {};

  const shell = document.createElement('main');
  shell.id = 'auth-pages';
  shell.className = `whole ${styles.host}`;
  shell.innerHTML = `<div class="scrollable scrollable-y no-scrollbar ${styles.scrollable}">
  <div class="${styles.placeholder} ${styles.placeholderTop}"></div>
  <div class="${styles.cardsContainer}"><div class="${styles.card}">
    <div>
      <div class="media-header__sticker ${styles.logoContainer}" style="--sticker-size: 120px;"><img class="${styles.logo}" src="/assets/img/logo.svg" alt="" aria-hidden="true"></div>
      <div class="media-header__title text-center text-overflow-wrap">Teagram</div>
      <div class="media-header__subtitle text-center secondary">Sign in with your username</div>
    </div>
    <div class="input-wrapper"></div>
  </div></div>
  <div class="${styles.placeholder}"></div>
</div>`;
  // drawn as the card is first shown: most starts never show it, and the app draws its own
  let wallpaper: ReturnType<typeof createBootWallpaper>;
  function drawWallpaper() {
    // jsdom and a browser without a 2d canvas draw no wallpaper, and still the card
    try {
      wallpaper = createBootWallpaper(document.documentElement.classList.contains('night'));
      shell.prepend(wallpaper.layer);
    } catch(error) {
      console.warn('Could not draw the wallpaper', error);
    }
  }
  const card = shell.querySelector<HTMLElement>(`.${styles.card}`);
  const wrapper = shell.querySelector<HTMLElement>('.input-wrapper');

  const serverLine = createElement('div', styles.activeServer);
  card.prepend(serverLine);

  const body = createElement('div', styles.serverSelection);
  const fieldBlock = createElement('div', styles.serverSelectionHostRow);
  const server = createInput(text('Teagram.Server.Address'), {
    'id': 'server-address',
    'dir': 'ltr',
    'inputmode': 'url',
    'autocapitalize': 'none',
    'maxlength': '253',
    'aria-label': text('Teagram.Server.Address').join('')
  });
  // as the app's field draws it: inside the box while the label rests on the border
  const placeholder = createElement('span', 'input-field-placeholder');
  placeholder.append(...text('Teagram.Server.Placeholder'));
  server.input.after(placeholder);
  fieldBlock.append(server.container);
  const fieldError = createElement('div', styles.serverSelectionError);
  fieldError.id = 'server-selection-error';
  fieldError.setAttribute('role', 'alert');

  const username = createInput('Username', {'dir': 'auto', 'aria-label': 'Username', 'autocapitalize': 'none'});

  const error = createElement('div', styles.errorLabel);
  error.setAttribute('role', 'alert');
  const refused = createElement('div', styles.registrationConfigError);
  refused.setAttribute('role', 'status');

  const actions = createElement('div', styles.registrationActions);
  // the next edit or action takes a refused link's line with it
  const dismissRefused = () => {
    if(!state.refused) return;
    state = {...state, refused: undefined};
    dismissRefusedServerLink();
    render();
  };
  const act = (handler?: () => void) => {
    dismissRefused();
    handler?.();
  };
  const button = (className: string, onClick: () => void) => {
    const element = createElement('button', className);
    element.type = 'button';
    element.addEventListener('click', onClick);
    return element;
  };
  const primary = button('btn-primary btn-color-primary', () => {
    if(!state.busy) act(handlers.submit);
  });
  primary.dataset.handOver = 'next';
  const createAccount = button('btn-secondary', () => act(handlers.createAccount));
  createAccount.append(...text('Teagram.Registration.CreateAccount'));
  const cancel = button('btn-primary btn-secondary btn-primary-transparent primary', () => act(handlers.cancel));
  cancel.append(...text('Cancel'));
  actions.append(primary, createAccount, cancel);

  const live = createElement('span', styles.serverSelectionVisuallyHidden);
  live.setAttribute('aria-live', 'polite');

  const foot = createServerFoot(() => act(handlers.foot));
  body.append(fieldBlock, fieldError, username.container, error, refused, actions, live, foot.element);
  // the control of this card that had the focus last
  let lastFocused: HTMLElement;
  shell.addEventListener('focusin', (event) => lastFocused = event.target as HTMLElement);
  wrapper.append(body);

  // the app's field shows its placeholder only while it is empty, by this class
  const syncPlaceholder = () => placeholder.classList.toggle('is-empty', !server.input.value);

  function renderPrimary() {
    syncPlaceholder();
    const label = state.busy === 'pleaseWait' ? ['Please wait…'] : state.busy ? text(state.busy) :
      state.retry ? text('Teagram.Server.TryAgain') : ['Next'];
    primary.replaceChildren(...label);
    primary.classList.toggle(styles.serverSelectionProgress, !!state.busy);
    if(state.busy) {
      primary.setAttribute('aria-disabled', 'true');
      putPreloader(primary);
      primary.prepend(primary.lastElementChild);
      primary.firstElementChild.setAttribute('aria-hidden', 'true');
    } else {
      primary.removeAttribute('aria-disabled');
    }
    primary.disabled = !state.busy && (!!state.locked || !state.retry &&
      (state.field === 'entry' ? !server.input.value.trim() : !!state.hideUsername || !isPrivateUsername(username.input.value)));
    live.textContent = state.busy ? label.join('') : '';
  }

  function render() {
    const line = (element: HTMLElement, content?: BootCardLine) => {
      element.hidden = !content;
      element.replaceChildren(...(content ? [isolate(text(content.key, ...content.args?.slice() || []))] : []));
    };

    serverLine.hidden = !state.serverLine;
    serverLine.textContent = state.serverLine ? 'Server: ' + state.serverLine : '';
    fieldBlock.hidden = !state.field;
    fieldBlock.className = state.field === 'readOnly' ? styles.serverSelectionReadOnly : styles.serverSelectionHostRow;
    server.input.readOnly = state.field === 'readOnly' || !!state.locked;
    server.input.title = server.input.value;
    server.input.classList.toggle('error', !!state.fieldError);
    if(state.fieldError) {
      server.input.setAttribute('aria-invalid', 'true');
      server.input.setAttribute('aria-describedby', fieldError.id);
    } else {
      server.input.removeAttribute('aria-invalid');
      server.input.removeAttribute('aria-describedby');
    }
    line(fieldError, state.fieldError);
    line(error, state.error);
    line(refused, state.refused);
    username.container.hidden = !!state.hideUsername;
    username.input.readOnly = !!state.usernameReadOnly;
    actions.hidden = false;
    createAccount.hidden = state.createAccount === undefined;
    createAccount.disabled = !state.createAccount || !!state.locked || !!state.busy;
    cancel.hidden = !state.cancel;
    cancel.disabled = !!state.locked;
    foot.element.hidden = !state.foot;
    foot.button.disabled = !!state.locked;
    if(state.foot) foot.button.replaceChildren(...text(state.foot));
    renderPrimary();
  }

  username.input.addEventListener('input', () => {
    dismissRefused();
    renderPrimary();
  });
  server.input.addEventListener('input', () => {
    act(handlers.hostInput);
    renderPrimary();
  });
  [username.input, server.input].forEach((input) => input.addEventListener('keydown', (event) => {
    if(event.key === 'Enter') {
      event.preventDefault();
      if(!primary.disabled && !state.busy) act(handlers.submit);
    }
  }));
  server.input.addEventListener('keydown', (event) => {
    if(event.key !== 'Escape') return;
    event.preventDefault();
    if(state.locked) return;
    if(state.cancel) act(handlers.cancel);
    else if(state.foot) act(handlers.foot);
  });

  // The app's own card takes over in the task it becomes visible: same pixels, the typed
  // text and the focus kept. A name submitted here is submitted there.
  let observer: MutationObserver;
  let showTimeout: number;
  let removed = false;
  // taken off the page by the app's passcode lock, while the card still waits for the app's
  let lockedAway = false;
  let stopWaitingForApp: () => void;
  function detach() {
    shell.remove();
    // its renderers hold the canvas for as long as the tab lives, unless told
    wallpaper?.cleanup();
    wallpaper?.layer.remove();
    wallpaper = undefined;
  }
  function remove() {
    // a delayed card must not appear over what already replaced it
    removed = true;
    clearTimeout(showTimeout);
    stopWaitingForApp?.();
    detach();
  }

  // `failed` when the app's card does not load, which leaves nothing to hand over to. Without it this
  // card only gets out of the way of what the app shows for that
  function handOver(submit: () => boolean, failed: () => void = remove) {
    // the check passed: a card still waiting out its delay has nothing left to say
    clearTimeout(showTimeout);
    stopWaitingForApp?.();
    const takeOver = () => {
      // the app opens on its passcode lock: there is no card of its to hand over to yet, and this one
      // still waits for it, to say that it did not load
      if(!document.body.classList.contains('has-auth-pages')) return remove();
      if(document.querySelector('.passcode-lock-screen')) {
        // a field left under the lock would take what is typed into it. One that never came on screen
        // holds none
        if(shell.isConnected) {
          detach();
          lockedAway = true;
        }
        return;
      }
      const app = [...document.querySelectorAll<HTMLElement>('#auth-pages')].find((host) => host !== shell);
      if(!app || app.style.opacity === '0' || !app.querySelector('input')) return;
      const input = app.querySelector<HTMLInputElement>('input[aria-label="Username"]');
      // one the lock took, or one that only stood by with no name, has nothing to hand over
      const carries = !lockedAway && (shell.isConnected || !!username.input.value);
      // the app's deferred focus can run while its card is still fading in under this one
      const held = carries && (document.activeElement === lastFocused || app.contains(document.activeElement)) ?
        lastFocused : undefined;
      const {selectionStart, selectionEnd} = username.input;
      remove();
      const takes = carries && !!input && !input.disabled && !input.readOnly;
      if(takes) {
        if(input.value !== username.input.value) {
          input.value = username.input.value;
          input.dispatchEvent(createCarriedInputEvent());
        }
        if(held === username.input) {
          input.focus();
          input.setSelectionRange(selectionStart, selectionEnd);
        }
      }
      // after the name, which is what enables "Next". This also calls off a deferred focus yet to run
      const control = held?.dataset.handOver;
      if(control) app.querySelector<HTMLElement>(`[data-hand-over="${control}"]`)?.focus();
      if(takes && submit()) input.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}));
    };
    const onFailure = (event: Event) => {
      // this card says so: nothing else has to
      event.preventDefault();
      stopWaitingForApp();
      failed();
    };
    observer = new MutationObserver(takeOver);
    stopWaitingForApp = () => {
      observer.disconnect();
      window.removeEventListener('teagram-auth-card-failed', onFailure);
    };
    window.addEventListener('teagram-auth-card-failed', onFailure);
    observer.observe(document.body, {childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style']});
    takeOver();
  }

  function show(delay = 0) {
    clearTimeout(showTimeout);
    if(removed || shell.isConnected) return;
    if(delay) {
      showTimeout = window.setTimeout(show, delay);
      return;
    }
    lockedAway = false;
    drawWallpaper();
    document.body.prepend(shell);
    if(!IS_TOUCH_SUPPORTED) (state.field === 'entry' ? server.input : username.input).focus();
  }

  return {
    show,
    update(next: BootCardState) {
      state = next;
      render();
    },
    patch(changes: Partial<BootCardState>) {
      state = {...state, ...changes};
      render();
    },
    get state() {
      return state;
    },
    // replaced by the app's card, or behind its passcode lock
    get gone() {
      return removed || lockedAway;
    },
    // replaced for good: one behind the lock still waits for the app's card
    get replaced() {
      return removed;
    },
    get username() {
      return username.input.value;
    },
    set username(value: string) {
      username.input.value = value;
      username.input.classList.toggle('is-empty', !value);
      renderPrimary();
    },
    get host() {
      return server.input.value;
    },
    set host(value: string) {
      server.input.value = value;
      server.input.classList.toggle('is-empty', !value);
      renderPrimary();
    },
    hostInput: server.input,
    focusHost(select?: boolean) {
      server.input.focus();
      if(select) server.input.select();
    },
    focusFoot() {
      foot.button.focus();
    },
    handOver
  };
}

export type BootSignInCard = ReturnType<typeof createBootSignInCard>;
