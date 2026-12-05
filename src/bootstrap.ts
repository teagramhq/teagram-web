import './serverPicker.scss';
import {fetchTeagramDeploymentConfig} from '@config/deploymentConfig';
import {CROSS_SERVER_PROFILE_CONTEXT_KEY, hasCrossServerProfileContext} from '@config/serverHost';
import type {CrossServerProfileContext} from '@lib/crossServerFragment';
import {
  ACTIVE_SERVER_ID_KEY,
  DEFAULT_SERVER_HOST,
  SERVER_CHOICE_KEY,
  SERVER_TARGET_KEY,
  DiscoveredServer,
  cleanServerHost,
  forgetServer,
  formatServerKeyId,
  formatSPKIFingerprint,
  getSavedServerTarget,
  getServerConnectSources,
  getServerPin,
  getServerProfileId,
  isServerSelectionOrigin,
  normalizeServerHost,
  pinMatches,
  resolveServerProfile,
  setServerSelectionAction,
  storeSavedServerTarget,
  websocketConnectionFailureMessage,
  writeServerPin
} from '@config/serverSelection';
import type {ServerSelectionAction, ServerSelectionState} from '@config/serverSelection';
import type {MtprotoTarget} from '@config/mtprotoTarget';
import type {FormatterArguments, LangPackKey} from '@lib/langPack';
import {i18n} from '@lib/langPack';
import focusWhenSettled from '@helpers/dom/focusWhenSettled';

import styles from '@/pages/authFlow.module.scss';
import '@/materialize.scss';
import '@/scss/style.scss';
import {putPreloader} from '@components/putPreloader';
import {createServerEndpointBlock} from '@components/serverEndpointDetails';
import {getBootShell, type BootShell} from '@config/bootShell';
import {getCapturedPrivateUsernameInvite, PRIVATE_USERNAME_INVITE_HANDOFF_NAME_PREFIX} from '@helpers/capturePrivateUsernameInvite';
import type {PrivateUsernameInviteAccountProfileContext} from '@helpers/privateUsernameInviteAccountHandoff';

declare const __MTPROTO_TARGET__: MtprotoTarget | undefined;

const SERVER_READY_KEY = 'teagram.server-ready.v1';
const SERVER_CHANGE_KEY = 'teagram.server-change.v1';
const SERVER_RESTORE_FOCUS_KEY = 'teagram.server-restore-focus.v1';
let keepDefaultInviteInDocument = false;
const runtime = window as any;
const buildTarget = typeof __MTPROTO_TARGET__ === 'undefined' ? undefined : __MTPROTO_TARGET__;
const pageHost = location.hostname.toLowerCase().replace(/\.+$/, '');

function hasPrivateUsernameInviteAccountHandoff() {
  return window.name.startsWith(PRIVATE_USERNAME_INVITE_HANDOFF_NAME_PREFIX) && new URLSearchParams(location.search).has('account');
}

function hasDeferredPrivateUsernameInviteAccountHandoff() {
  const params = new URLSearchParams(location.search);
  return window.name.startsWith(PRIVATE_USERNAME_INVITE_HANDOFF_NAME_PREFIX) &&
    params.get('__tg_cross_server_profile') !== '1' && params.has('account');
}

async function startPrivateUsernameInviteHandoff() {
  const {startPrivateUsernameInviteHandoff: start} = await import('@helpers/privateUsernameInviteAccountHandoff');
  return start();
}

async function rejectPendingPrivateUsernameInviteHandoff(
  reason?: 'server-identity-mismatch' | 'server-identity-unavailable' | 'invite-for-other-server'
) {
  const {rejectPendingPrivateUsernameInviteHandoff: reject} = await import('@helpers/privateUsernameInviteAccountHandoff');
  return reject(reason);
}

type CrossServerRouter = {route: (fragment: string, allowCaptured?: boolean) => Promise<boolean>, listen: (target?: Window) => () => void};
let crossServerRouter: CrossServerRouter | undefined;
let crossServerRouterPromise: Promise<CrossServerRouter> | undefined;

runtime.__TEAGRAM_ROUTE_CROSS_SERVER_FRAGMENT__ = routeCrossServerFragmentFromBootstrap;

function setActiveContext(id: string, host: string, target: MtprotoTarget, discovered?: DiscoveredServer, autoGuest = false) {
  runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = id;
  runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = host;
  runtime.__TEAGRAM_ACTIVE_SERVER_PIN__ = discovered?.pin;
  runtime.__TEAGRAM_ACTIVE_MTPROTO_TARGET__ = target;
  runtime.__TEAGRAM_ACTIVE_GUEST_SIGN_UP__ = discovered?.guestSignUpEnabled === true;
  runtime.__TEAGRAM_ACTIVE_TURNSTILE_SITE_KEY__ = discovered?.turnstileSiteKey;
  runtime.__TEAGRAM_ACTIVE_DEMO_WIPE_GENERATION__ = discovered?.wipeGeneration;
  runtime.__TEAGRAM_AUTO_GUEST__ = autoGuest === true;
}

function setConnectPolicy(host: string, target?: MtprotoTarget, enforceInCurrentDocument?: boolean) {
  setConnectPolicyContent(getServerConnectSources(host, target).join(' '), enforceInCurrentDocument);
}

function setServerSelectionPolicy() {
  setConnectPolicyContent('\'self\' https: wss:');
}

function focusChangeServerButtonWhenMounted() {
  const focusButton = (observer: MutationObserver) => {
    const button = document.querySelector<HTMLButtonElement>('[aria-label="Change server"]');
    if(button) {
      observer.disconnect();
      // the card focuses its own input once its entrance settles; this has to land after it
      focusWhenSettled(button, () => button.isConnected);
      return true;
    }
    return false;
  };
  const observer = new MutationObserver((_, currentObserver) => {
    if(!focusButton(currentObserver) && !document.body.classList.contains('has-auth-pages')) {
      currentObserver.disconnect();
    }
  });
  observer.observe(document.body, {childList: true, subtree: true, attributes: true, attributeFilter: ['class']});
  focusButton(observer);
}

function setConnectPolicyContent(sources: string, enforceInCurrentDocument = false) {
  const content = `connect-src ${sources};`;
  let policy = document.querySelector<HTMLMetaElement>('meta[http-equiv="Content-Security-Policy"][data-server-policy]');
  if(!policy) {
    policy = document.createElement('meta');
    policy.httpEquiv = 'Content-Security-Policy';
    policy.dataset.serverPolicy = 'true';
  }
  policy.content = content;
  if(!policy.isConnected) document.head.append(policy);
  if(enforceInCurrentDocument) {
    let enforcementPolicy = document.querySelector<HTMLMetaElement>('meta[http-equiv="Content-Security-Policy"][data-server-policy-enforcement]');
    if(!enforcementPolicy) {
      enforcementPolicy = document.createElement('meta');
      enforcementPolicy.httpEquiv = 'Content-Security-Policy';
      enforcementPolicy.dataset.serverPolicyEnforcement = 'true';
    }
    enforcementPolicy.content = content;
    if(!enforcementPolicy.isConnected) document.head.append(enforcementPolicy);
  }
}

function createButton(label: string, onClick: () => void | Promise<void>, secondary = false) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  if(secondary) button.classList.add('server-picker__secondary');
  button.addEventListener('click', () => { void onClick(); });
  return button;
}

function showPanel(title: string, description?: string) {
  document.querySelector('.server-picker')?.remove();
  const shell = document.createElement('main');
  shell.className = 'server-picker';
  shell.setAttribute('role', 'dialog');
  shell.setAttribute('aria-modal', 'true');
  const card = document.createElement('section');
  card.className = 'server-picker__card';
  const heading = document.createElement('h1');
  heading.id = 'server-picker-title';
  heading.textContent = title;
  shell.setAttribute('aria-labelledby', heading.id);
  card.append(heading);
  if(description) {
    const body = document.createElement('p');
    body.textContent = description;
    card.append(body);
  }
  shell.append(card);
  document.body.append(shell);
  return {shell, card};
}

function addError(card: HTMLElement, message: string) {
  const error = document.createElement('p');
  error.className = 'server-picker__error';
  error.setAttribute('role', 'alert');
  error.textContent = message;
  card.append(error);
}

function serverDiscoveryErrorMessage(host: string, error: unknown) {
  const message = error instanceof Error ? error.message : '';
  return /not a Teagram server/i.test(message) ? message :
    `Could not reach ${host}. Check that it is online and publishes Teagram discovery.`;
}

async function unregisterServiceWorkers(serverId?: string): Promise<void> {
  if(!('serviceWorker' in navigator)) return;
  const registrations = await navigator.serviceWorker.getRegistrations();
  await Promise.all(registrations.map(async(registration) => {
    const worker = registration.active || registration.waiting || registration.installing;
    if(serverId && worker) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const channel = new MessageChannel();
        function finish() {
          if(settled) return;
          settled = true;
          clearTimeout(timeout);
          channel.port1.close();
          resolve();
        }
        const timeout = setTimeout(finish, 3000);
        channel.port1.onmessage = finish;
        try {
          worker.postMessage({type: 'teagram:close-server-databases', serverId}, [channel.port2]);
        } catch{
          finish();
        }
      });
    }
    await registration.unregister();
  }));
}

async function activateServer(
  host: string,
  id: string,
  target: MtprotoTarget,
  rememberChoice: string,
  probeConnection = false,
  discovered?: DiscoveredServer,
  autoGuest = false,
  beforeApp?: () => Promise<unknown>
) {
  if(probeConnection && target.mode === 'private') {
    const connected = await probeWebSocket(target.endpoint);
    if(!connected) {
      const {card} = showPanel('Could not connect to this server');
      addError(card, websocketConnectionFailureMessage(host));
      card.append(createButton('Back', () => showServerPicker(), true));
      return;
    }
  }

  setConnectPolicy(host, target, true);
  const previousId = localStorage.getItem(ACTIVE_SERVER_ID_KEY) || 'default';
  try {
    localStorage.setItem(SERVER_CHOICE_KEY, rememberChoice);
    localStorage.setItem(ACTIVE_SERVER_ID_KEY, id);
  } catch{
    const {card} = showPanel('Browser storage is unavailable');
    addError(card, 'Allow browser storage to choose and remember a server.');
    return;
  }

  if(previousId !== id) {
    await unregisterServiceWorkers();
    if(host !== DEFAULT_SERVER_HOST || !keepDefaultInviteInDocument) {
      location.reload();
      return;
    }
  }

  setActiveContext(id, host, target, discovered, autoGuest);
  document.querySelector('.server-picker')?.remove();
  const receivePrivateInvite = beforeApp ||
    (hasDeferredPrivateUsernameInviteAccountHandoff() ? startPrivateUsernameInviteHandoff : undefined);
  await receivePrivateInvite?.();
  await import('./index');
}

function probeWebSocket(endpoint: string, signal = new AbortController().signal) {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let socket: WebSocket;
    const finish = (connected: boolean) => {
      if(settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if(socket) {
        socket.removeEventListener('open', onOpen);
        socket.removeEventListener('error', onError);
        socket.removeEventListener('close', onError);
        if(socket.readyState < WebSocket.CLOSING) socket.close();
      }
      resolve(connected);
    };
    const onOpen = () => finish(true);
    const onError = () => finish(false);
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(false), 8000);
    if(signal.aborted) {
      finish(false);
      return;
    }
    signal.addEventListener('abort', onAbort, {once: true});
    try {
      socket = new WebSocket(endpoint, 'binary');
      socket.addEventListener('open', onOpen);
      socket.addEventListener('error', onError);
      socket.addEventListener('close', onError);
    } catch{
      finish(false);
    }
  });
}

async function getCrossServerFragmentRouter() {
  if(crossServerRouter) return crossServerRouter;
  if(!crossServerRouterPromise) {
    crossServerRouterPromise = import('@lib/crossServerFragmentBoot').then(({createBootCrossServerRouter}) => {
      crossServerRouter = createBootCrossServerRouter(DEFAULT_SERVER_HOST, {showPanel, createButton, addError});
      return crossServerRouter;
    });
  }
  try {
    return await crossServerRouterPromise;
  } catch(error) {
    crossServerRouterPromise = undefined;
    throw error;
  }
}

async function routeCrossServerFragmentFromBootstrap(fragment: string, allowCaptured = getCapturedPrivateUsernameInvite() === fragment) {
  const router = await getCrossServerFragmentRouter();
  return router.route(fragment, allowCaptured);
}

async function showServerPicker(initialError?: string) {
  let savedChoice = '';
  try {
    savedChoice = localStorage.getItem(SERVER_CHOICE_KEY) || '';
  } catch{}

  const {card} = showPanel(
    'Choose your server',
    'The server operator can read all non-secret chats. Choose a server you trust. Your account and stored data stay with the server you select.'
  );
  if(initialError) addError(card, initialError);
  const form = document.createElement('form');
  const label = document.createElement('label');
  label.textContent = 'Server host';
  const input = document.createElement('input');
  input.autocomplete = 'off';
  input.inputMode = 'url';
  input.spellcheck = false;
  input.value = savedChoice;
  input.placeholder = 'your.server.host';
  label.append(input);
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.textContent = 'Continue';
  form.append(label, submit);
  card.append(form);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submit.disabled = true;
    void chooseHost(input.value).finally(() => { submit.disabled = false; });
  });

  async function chooseHost(value: string) {
    let host: string;
    try {
      host = normalizeServerHost(value);
    } catch(error) {
      addError(card, error instanceof Error ? error.message : 'Enter a valid server host');
      return;
    }

    let profile: Awaited<ReturnType<typeof resolveServerProfile>>;
    try {
      profile = await resolveServerProfile(host);
    } catch(error) {
      addError(card, serverDiscoveryErrorMessage(host, error));
      return;
    }

    const {server: discovered, pin, pinState, id} = profile;
    if(pinState === 'mismatch') {
      void runtime.__TEAGRAM_REJECT_PRIVATE_USERNAME_INVITE_HANDOFF__?.('server-identity-mismatch');
      showServerIdentityChanged(discovered, pin!, id);
      return;
    }

    if(pinState === 'match') {
      await activateServer(host, id, discovered.target, host, true, discovered);
      return;
    }

    showFirstUseConfirmation(discovered);
  }
}

function discoveryErrorKey(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  const status = /Server discovery failed \((\d+)\)/.exec(message);
  if(status) return Number(status[1]) >= 500 ? 'Teagram.Server.Unreachable' : 'Teagram.Server.Unsupported';
  if(/not a Teagram server/i.test(message)) return 'Teagram.Server.Unsupported';
  return 'Teagram.Server.Unreachable';
}

function localizedHost(host: string) {
  const strong = document.createElement('strong');
  strong.textContent = host;
  return strong;
}

function fingerprintBlock(labelKey: LangPackKey, fingerprint: string) {
  const block = document.createElement('div');
  const label = document.createElement('p');
  label.className = styles.serverSelectionFingerprintLabel;
  label.append(i18n(labelKey));
  const value = document.createElement('p');
  value.className = styles.serverSelectionFingerprint;
  value.dir = 'ltr';
  const groups = formatServerKeyId(fingerprint).split('-');
  for(let index = 0; index < groups.length; index += 4) {
    const line = document.createElement('span');
    line.className = styles.serverSelectionFingerprintGroup;
    line.textContent = groups.slice(index, index + 4).join('-') + (index + 4 < groups.length ? '-' : '');
    value.append(line);
    if(index + 4 < groups.length) value.append(document.createElement('wbr'));
  }
  block.append(label, value);
  return block;
}

function popupContent(...children: Node[]) {
  const content = document.createElement('div');
  content.className = styles.serverSelectionPopupContent;
  content.append(...children);
  return content;
}

function popupParagraph(key: LangPackKey, args?: FormatterArguments) {
  const paragraph = document.createElement('p');
  paragraph.className = styles.serverSelectionPopupParagraph;
  paragraph.append(i18n(key, args));
  return paragraph;
}

function selectionError(error: unknown) {
  const code = error instanceof Error ? error.message : '';
  if(/without a port/i.test(code)) return 'Teagram.Server.AddressPort';
  if(/not allowed/i.test(code)) return 'Teagram.Server.AddressNotAllowed';
  if(/valid server host/i.test(code)) return 'Teagram.Server.AddressInvalid';
  return 'Teagram.Server.SaveFailed';
}

function createServerSelectionAction(
  initial: ServerSelectionState,
  initialActiveHost?: string,
  keepDefaultInviteInDocument = false,
  onSelected?: (host: string, id: string, server: DiscoveredServer, signal: AbortSignal) => Promise<void>
): ServerSelectionAction {
  let current = initial;
  let sequence = 0;
  const activeHost = initialActiveHost;
  let blockedServer: DiscoveredServer | undefined;
  let blockedPin: ReturnType<typeof getServerPin>;
  let focusReturnTarget: HTMLElement | undefined;
  const listeners = new Set<(state: ServerSelectionState) => void>();

  const publish = (state: ServerSelectionState) => {
    current = state;
    listeners.forEach((listener) => listener(current));
  };

  const setFailure = (errorKey: string, host: string, retryable = false) => {
    publish({phase: 'selecting', host, changing: current.changing, errorKey, retryable});
  };

  const isCurrentRun = (run: number, signal: AbortSignal) => !signal.aborted && run === sequence;

  function restoreActiveServer() {
    const host = activeHost || current.host;
    try {
      sessionStorage.removeItem(SERVER_CHANGE_KEY);
      sessionStorage.setItem(SERVER_READY_KEY, host);
    } catch(error) {
      console.error('Could not prepare server restore', error);
      setFailure('Teagram.Server.SaveFailed', host);
      return;
    }
    try {
      sessionStorage.setItem(SERVER_RESTORE_FOCUS_KEY, '1');
    } catch(error) {
      console.error('Could not preserve focus while restoring the server', error);
    }
    const target = host === DEFAULT_SERVER_HOST && !isServerSelectionOrigin(pageHost) ? buildTarget : getSavedServerTarget(host)?.target;
    if(target) setConnectPolicy(host, target, true);
    publish({phase: 'connected', host, changing: false});
    location.reload();
  }

  async function showFirstUseConfirmation(
    discovered: DiscoveredServer,
    target: HTMLElement | undefined,
    isCurrent: () => boolean = () => true
  ) {
    const extraContent = () => popupContent(
      createServerEndpointBlock('Advertised WSS endpoint', discovered.target.endpoint),
      fingerprintBlock('Teagram.Server.Fingerprint', discovered.spkiFingerprint),
      popupParagraph('Teagram.Server.ConfirmNote')
    );
    const {SimpleConfirmationPopup} = await import('@components/popups/simpleConfirmation');
    await SimpleConfirmationPopup.show({
      titleLangKey: 'Teagram.Server.ConfirmTitle',
      descriptionLangKey: 'Teagram.Server.ConfirmText',
      descriptionArgs: [localizedHost(discovered.host)],
      button: {langKey: 'Teagram.Server.Confirm'},
      cancelLangKey: 'Cancel',
      focusTrap: true,
      disableTextEnterConfirm: true,
      scrollable: true,
      extraContent,
      focusReturnTarget: target
    });
    if(!isCurrent()) return false;
    try {
      await writeServerPin(discovered);
    } catch(error) {
      console.error('Could not safely pin server fingerprint', error);
      throw new Error(typeof navigator !== 'undefined' && !navigator.locks ? 'Teagram.Server.PinUnavailable' : 'Teagram.Server.SaveFailed');
    }
    return true;
  }

  async function showIdentityConfirmation(
    discovered: DiscoveredServer,
    pin: NonNullable<ReturnType<typeof getServerPin>>,
    signal: AbortSignal,
    isCurrent: () => boolean = () => !signal.aborted
  ) {
    const extraContent = () => popupContent(
      createServerEndpointBlock('Pinned WSS endpoint', pin.endpoint),
      createServerEndpointBlock('Current WSS endpoint', discovered.target.endpoint),
      fingerprintBlock('Teagram.Server.PinnedFingerprint', pin.key_fingerprint),
      fingerprintBlock('Teagram.Server.PresentedFingerprint', discovered.spkiFingerprint),
      popupParagraph('Teagram.Server.IdentityBlocked'),
      popupParagraph('Teagram.Server.IdentityCancel')
    );
    const profileId = getServerProfileId(discovered.host, discovered.id);
    let SimpleConfirmationPopup: typeof import('@components/popups/simpleConfirmation').SimpleConfirmationPopup;
    try {
      ({SimpleConfirmationPopup} = await import('@components/popups/simpleConfirmation'));
    } catch(error) {
      console.error('Could not load server identity confirmation', error);
      if(isCurrent()) setFailure('Teagram.Server.KeyMismatch', discovered.host);
      return;
    }
    try {
      await SimpleConfirmationPopup.show({
        titleLangKey: 'Teagram.Server.IdentityTitle',
        descriptionLangKey: 'Teagram.Server.IdentityChanged',
        descriptionArgs: [localizedHost(discovered.host)],
        button: {langKey: 'Teagram.Server.IdentityContinue'},
        cancelLangKey: 'Cancel',
        focusTrap: true,
        disableTextEnterConfirm: true,
        scrollable: true,
        verticalButtons: true,
        extraContent,
        focusReturnTarget
      });
    } catch{
      if(!signal.aborted && isCurrent()) setFailure('Teagram.Server.KeyMismatch', discovered.host);
      return;
    }
    if(signal.aborted || !isCurrent()) return;

    try {
      await SimpleConfirmationPopup.show({
        titleLangKey: 'Teagram.Server.DeleteTitle',
        descriptionLangKey: 'Teagram.Server.DeleteText',
        descriptionArgs: [localizedHost(discovered.host)],
        button: {langKey: 'Teagram.Server.DeleteConfirm', isDanger: true},
        cancelLangKey: 'Cancel',
        focusTrap: true,
        disableTextEnterConfirm: true,
        scrollable: true,
        verticalButtons: true,
        focusReturnTarget
      });
    } catch{
      if(!signal.aborted && isCurrent()) setFailure('Teagram.Server.KeyMismatch', discovered.host);
      return;
    }
    if(signal.aborted || !isCurrent()) return;

    const run = ++sequence;
    publish({phase: 'checking', host: discovered.host, changing: current.changing, locked: true});
    try {
      await unregisterServiceWorkers(profileId);
      await forgetServer(discovered.host, profileId);
      if(signal.aborted || run !== sequence) return;
      blockedServer = undefined;
      blockedPin = undefined;
      await selectHost(discovered.host, signal, run, false);
    } catch(error) {
      console.error('Could not delete saved server data', error);
      if(!signal.aborted && run === sequence) setFailure('Teagram.Server.DeleteFailed', discovered.host);
    }
  }

  async function saveAndReload(host: string, signal: AbortSignal, run: number, server?: DiscoveredServer) {
    if(!isCurrentRun(run, signal)) return;
    const id = getServerProfileId(host, server?.id);
    let previousId = 'default';
    try {
      previousId = localStorage.getItem(ACTIVE_SERVER_ID_KEY) || 'default';
    } catch(error) {
      console.error('Could not read the active server', error);
      setFailure('Teagram.Server.SaveFailed', host);
      return;
    }
    if(previousId !== id) {
      try {
        await unregisterServiceWorkers();
      } catch(error) {
        if(!isCurrentRun(run, signal)) return;
        console.error('Could not close the previous server session', error);
        setFailure('Teagram.Server.SaveFailed', host);
        return;
      }
      if(!isCurrentRun(run, signal)) return;
    }

    if(!isCurrentRun(run, signal)) return;
    try {
      localStorage.setItem(SERVER_CHOICE_KEY, host);
      localStorage.setItem(ACTIVE_SERVER_ID_KEY, id);
      if(server) storeSavedServerTarget(server);
      else localStorage.removeItem(SERVER_TARGET_KEY);
      sessionStorage.setItem(SERVER_READY_KEY, host);
    } catch(error) {
      if(!isCurrentRun(run, signal)) return;
      console.error('Could not save server choice', error);
      setFailure('Teagram.Server.SaveFailed', host);
      return;
    }
    if(!isCurrentRun(run, signal)) return;
    if(keepDefaultInviteInDocument && host === DEFAULT_SERVER_HOST && server) {
      setActiveContext(id, host, server.target, server);
      setConnectPolicy(host, server.target, true);
      publish({phase: 'connected', host});
      return;
    }
    location.reload();
  }

  async function selectHost(hostInput: string, signal: AbortSignal, run: number, changing: boolean) {
    const cleaned = cleanServerHost(hostInput);
    let host: string;
    try {
      host = normalizeServerHost(cleaned);
    } catch(error) {
      if(run === sequence) setFailure(selectionError(error), cleaned, false);
      return;
    }

    if(changing && activeHost === host) {
      restoreActiveServer();
      return;
    }

    publish({phase: 'checking', host, changing, locked: !!current.locked && !changing});
    let profile: Awaited<ReturnType<typeof resolveServerProfile>>;
    try {
      profile = await resolveServerProfile(host, fetch, signal);
    } catch(error) {
      if(signal.aborted || run !== sequence) return;
      console.error('Server discovery failed', error);
      setFailure(discoveryErrorKey(error), host, discoveryErrorKey(error) === 'Teagram.Server.Unreachable');
      return;
    }
    if(signal.aborted || run !== sequence) return;

    const {server: discovered, pin, pinState} = profile;
    if(pinState === 'mismatch') {
      void runtime.__TEAGRAM_REJECT_PRIVATE_USERNAME_INVITE_HANDOFF__?.('server-identity-mismatch');
      blockedServer = discovered;
      blockedPin = pin;
      publish({phase: 'checking', host, changing, locked: true});
      await showIdentityConfirmation(discovered, pin, signal, () => isCurrentRun(run, signal));
      return;
    }

    if(pinState === 'first-use') {
      if(typeof navigator === 'undefined' || !navigator.locks) {
        setFailure('Teagram.Server.PinUnavailable', host);
        return;
      }
      try {
        const confirmed = await showFirstUseConfirmation(discovered, focusReturnTarget, () => isCurrentRun(run, signal));
        if(!confirmed) return;
      } catch(error) {
        if(run !== sequence) return;
        if(error === undefined) {
          publish({phase: 'selecting', host, changing});
          return;
        }
        console.error('Could not confirm server fingerprint', error);
        setFailure(error instanceof Error && error.message === 'Teagram.Server.PinUnavailable' ?
          'Teagram.Server.PinUnavailable' : 'Teagram.Server.SaveFailed', host);
        return;
      }
    }

    if(signal.aborted || run !== sequence) return;
    if(discovered.target.mode !== 'private') {
      setFailure('Teagram.Server.Unsupported', host);
      return;
    }
    publish({phase: 'connecting', host, changing, locked: true});
    const connected = await probeWebSocket(discovered.target.endpoint, signal);
    if(!isCurrentRun(run, signal)) return;
    if(!connected) {
      setFailure('Teagram.Server.WebSocketFailed', host, true);
      return;
    }
    if(onSelected) await onSelected(host, getServerProfileId(host, discovered.id), discovered, signal);
    else await saveAndReload(host, signal, run, discovered);
  }

  const action: ServerSelectionAction = {
    getState: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setHost(host) {
      sequence++;
      publish({
        phase: current.changing ? 'selecting' : current.phase === 'connected' ? 'connected' : 'selecting',
        host,
        changing: current.changing,
        retryable: false
      });
    },
    async select(host, signal, returnTarget) {
      sequence++;
      focusReturnTarget = returnTarget || document.querySelector<HTMLElement>('#server-address') || undefined;
      await selectHost(host, signal, sequence, !!current.changing);
    },
    change() {
      if(current.phase !== 'connected') return;
      const host = activeHost || current.host;
      try {
        sessionStorage.setItem(SERVER_READY_KEY, host);
        sessionStorage.setItem(SERVER_CHANGE_KEY, host);
      } catch(error) {
        console.error('Could not prepare server change', error);
        publish({...current, errorKey: 'Teagram.Server.SaveFailed'});
        return;
      }
      location.reload();
    },
    cancelChange() {
      if(!current.changing) return;
      sequence++;
      restoreActiveServer();
    },
    async continueBlocked() {
      if(blockedServer && blockedPin) {
        const run = sequence;
        await showIdentityConfirmation(blockedServer, blockedPin, new AbortController().signal, () => run === sequence);
      }
    }
  };

  return action;
}

function showServerIdentityChanged(
  discovered: DiscoveredServer,
  pin: NonNullable<ReturnType<typeof getServerPin>>,
  profileId: string,
  {allowForget = true, allowChooseAnother = true}: {allowForget?: boolean, allowChooseAnother?: boolean} = {}
) {
  const mismatch = showPanel('Server identity changed', 'This server no longer matches the identity you pinned. Teagram will not connect with the changed key.');
  const hostLine = document.createElement('p');
  hostLine.textContent = `Server: ${discovered.host}`;
  const oldFingerprint = document.createElement('p');
  oldFingerprint.className = 'server-picker__fingerprint';
  oldFingerprint.textContent = `Pinned SPKI SHA-256: ${formatSPKIFingerprint(pin.key_fingerprint)}`;
  const newFingerprint = document.createElement('p');
  newFingerprint.className = 'server-picker__fingerprint';
  newFingerprint.textContent = `Current SPKI SHA-256: ${formatSPKIFingerprint(discovered.spkiFingerprint)}`;
  mismatch.card.append(
    hostLine,
    createServerEndpointBlock('Pinned WSS endpoint', pin.endpoint),
    createServerEndpointBlock('Current WSS endpoint', discovered.target.endpoint),
    oldFingerprint,
    newFingerprint
  );
  if(allowChooseAnother) {
    mismatch.card.append(createButton('Choose another server', async() => {
      try {
        localStorage.removeItem(SERVER_CHOICE_KEY);
        await showServerPicker();
      } catch{
        addError(mismatch.card, 'Browser storage is unavailable');
      }
    }));
  }
  if(allowForget) {
    mismatch.card.append(createButton('Forget this server', async() => {
      try {
        await unregisterServiceWorkers(profileId);
        await forgetServer(discovered.host, profileId);
        if(discovered.host === DEFAULT_SERVER_HOST && keepDefaultInviteInDocument) {
          await showServerPicker();
        } else {
          location.reload();
        }
      } catch(error) {
        addError(mismatch.card, error instanceof Error ? error.message : 'Could not remove this server data');
      }
    }, true));
  }
}

async function bootConfiguredServer(config: {server: string, autoGuest: boolean}, beforeApp?: () => Promise<unknown>) {
  setConnectPolicy(config.server);
  const {server: discovered, pin, pinState, id} = await resolveServerProfile(config.server);
  if(pinState === 'mismatch') {
    if(beforeApp) await rejectPendingPrivateUsernameInviteHandoff('server-identity-mismatch');
    showServerIdentityChanged(discovered, pin!, id, {allowForget: false, allowChooseAnother: false});
    return;
  }

  if(pinState === 'first-use') await writeServerPin(discovered);
  await activateServer(config.server, id, discovered.target, config.server, true, discovered, config.autoGuest, beforeApp);
}

async function bootReservedInviteAccountProfile(profile: PrivateUsernameInviteAccountProfileContext, persistProfileForAccountTab = false) {
  setServerSelectionPolicy();
  const startAccountTab = async() => {
    const accountHandoff = await import('@helpers/privateUsernameInviteAccountHandoff');
    if(persistProfileForAccountTab) accountHandoff.storePrivateUsernameInviteAccountProfileContext(profile);
    await startPrivateUsernameInviteHandoff();
    await import('./index');
  };
  const reject = async(reason: 'server-identity-mismatch' | 'server-identity-unavailable' | 'invite-for-other-server', message: string, mismatch?: {
    discovered: DiscoveredServer,
    pin: NonNullable<PrivateUsernameInviteAccountProfileContext['pin']>,
    id: string
  }) => {
    await rejectPendingPrivateUsernameInviteHandoff(reason);
    if(mismatch) {
      showServerIdentityChanged(mismatch.discovered, mismatch.pin, mismatch.id, {allowForget: false, allowChooseAnother: false});
    } else {
      const {card} = showPanel('Could not verify this server profile');
      addError(card, message);
    }
  };

  const {getReservedInviteAccountProfileRejection} = await import('@helpers/privateUsernameInviteAccountHandoff');
  const profileRejection = getReservedInviteAccountProfileRejection(profile, buildTarget, pageHost);
  if(profileRejection) {
    await reject(profileRejection.reason, profileRejection.message);
    return;
  }

  if(profile.id === 'default' && !profile.pin && buildTarget) {
    const host = buildTarget.mode === 'private' ? new URL(buildTarget.endpoint).hostname : pageHost;
    setActiveContext('default', host, buildTarget);
    setConnectPolicy(host, buildTarget, true);
    await startAccountTab();
    return;
  }

  if(!profile.pin) {
    await reject('server-identity-unavailable', `The confirmed profile for ${profile.host} is no longer available.`);
    return;
  }

  let resolved: Awaited<ReturnType<typeof resolveServerProfile>>;
  try {
    resolved = await resolveServerProfile(profile.host);
  } catch(error) {
    console.error('Could not restore the reserved account server profile', error);
    const {card} = showPanel('Could not connect to this server');
    addError(card, serverDiscoveryErrorMessage(profile.host, error));
    return;
  }
  if(resolved.pinState === 'mismatch') {
    await reject('server-identity-mismatch', '', {discovered: resolved.server, pin: resolved.pin!, id: resolved.id});
    return;
  }
  if(resolved.id !== profile.id || !pinMatches(resolved.server, profile.pin)) {
    const mismatch = !pinMatches(resolved.server, profile.pin) ?
      {discovered: resolved.server, pin: profile.pin, id: profile.id} : undefined;
    await reject('server-identity-mismatch', `The confirmed profile for ${profile.host} changed.`, mismatch);
    return;
  }
  if(!await probeWebSocket(resolved.server.target.endpoint)) {
    const {card} = showPanel('Could not connect to this server');
    addError(card, websocketConnectionFailureMessage(profile.host));
    return;
  }

  setActiveContext(resolved.id, profile.host, resolved.server.target, resolved.server);
  setConnectPolicy(profile.host, resolved.server.target, true);
  setServerSelectionAction(createServerSelectionAction({phase: 'connected', host: profile.host, locked: true}, profile.host));
  await startAccountTab();
}

function showFirstUseConfirmation(discovered: DiscoveredServer) {
  const {card} = showPanel(
    'Confirm this server',
    'The operator of this server can read all non-secret chats. Continue only if you trust this operator.'
  );
  const host = document.createElement('p');
  host.textContent = `Server: ${discovered.host}`;
  const fingerprint = document.createElement('p');
  fingerprint.className = 'server-picker__fingerprint';
  fingerprint.textContent = `SPKI SHA-256: ${formatSPKIFingerprint(discovered.spkiFingerprint)}`;
  card.append(
    host,
    createServerEndpointBlock('Advertised WSS endpoint', discovered.target.endpoint),
    fingerprint
  );
  card.append(createButton('Confirm and use this server', async() => {
    try {
      await writeServerPin(discovered);
      await activateServer(discovered.host, getServerProfileId(discovered.host, discovered.id), discovered.target, discovered.host, true, discovered);
    } catch(error) {
      addError(card, error instanceof Error ? error.message : 'Could not save this server pin');
    }
  }));
  card.append(createButton('Back', () => showServerPicker(), true));
}

async function startSelectionApp(action: ServerSelectionAction) {
  setServerSelectionAction(action);
  setServerSelectionPolicy();
  if(buildTarget) setActiveContext('server-selection', pageHost, buildTarget);
  await import('./index');
}

// The checking state of the sign-in card, drawn before the app loads: its components and the
// workers they start are bound to a server, so they wait until the saved one is verified.
function showServerCheckShell(host: string) {
  const bootShell = getBootShell();
  if(!bootShell) return () => {};

  const root = document.documentElement;
  root.style.cssText = bootShell.cssText;
  root.classList.toggle('night', bootShell.night);

  const shell = document.createElement('div');
  shell.id = 'auth-pages';
  shell.className = `whole ${styles.host}`;
  shell.innerHTML = `<div class="scrollable scrollable-y no-scrollbar ${styles.scrollable}">
  <div class="${styles.placeholder} ${styles.placeholderTop}"></div>
  <div class="${styles.cardsContainer}"><div class="${styles.card}">
    <div>
      <div class="media-header__sticker ${styles.logoContainer}" style="--sticker-size: 120px;"><img class="${styles.logo}" src="/assets/img/logo.svg" alt="" aria-hidden="true"></div>
      <div class="media-header__title text-center text-overflow-wrap">Teagram</div>
      <div class="media-header__subtitle text-center secondary" data-text="Teagram.Server.Subtitle"></div>
    </div>
    <div class="input-wrapper"><div class="${styles.serverSelection}">
      <div class="${styles.serverSelectionHostRow}"><div class="input-field">
        <input type="text" class="input-field-input" dir="ltr" id="server-address" readonly required>
        <span class="input-field-placeholder" data-text="Teagram.Server.Placeholder"></span>
        <div class="input-field-border"></div><label><span data-text="Teagram.Server.Address"></span></label>
      </div></div>
      <div class="input-field ${styles.serverSelectionDisabledField}">
        <input type="text" class="input-field-input is-empty" dir="auto" aria-label="Username" disabled aria-disabled="true" tabindex="-1" required>
        <div class="input-field-border"></div><label dir="auto">Username</label>
      </div>
      <div class="${styles.serverSelectionActions}"><button class="btn-primary btn-color-primary ${styles.serverSelectionProgress}" aria-disabled="true"><span data-text="Teagram.Server.Checking"></span></button></div>
      <span aria-live="polite" class="${styles.serverSelectionVisuallyHidden}" data-text="Teagram.Server.Checking"></span>
    </div></div>
  </div></div>
  <div class="${styles.placeholder}"></div>
</div>`;
  shell.querySelectorAll<HTMLElement>('[data-text]').forEach((element) => {
    element.textContent = bootShell.strings[element.dataset.text as keyof BootShell['strings']];
  });
  const input = shell.querySelector<HTMLInputElement>('#server-address');
  input.value = input.title = host;
  input.setAttribute('aria-label', bootShell.strings['Teagram.Server.Address']);
  const button = shell.querySelector('button');
  putPreloader(button);
  const preloader = button.lastElementChild;
  preloader.setAttribute('aria-hidden', 'true');
  button.prepend(preloader);
  document.body.prepend(shell);

  // The app's own sign-in card or chat list replaces the shell in the same task it appears.
  const observer = new MutationObserver(() => {
    const authPages = document.querySelectorAll('#auth-pages');
    if(authPages.length > 1 || !document.body.classList.contains('has-auth-pages')) remove();
  });
  function remove() {
    observer.disconnect();
    shell.remove();
  }
  observer.observe(document.body, {childList: true, subtree: true, attributes: true, attributeFilter: ['class']});
  return remove;
}

// A new tab on a pinned, already active server connects in place. Reloading would give the
// page a new client id and drop what the service worker holds for it, such as a share target.
async function connectSavedServer(savedChoice: string, beforeApp?: () => Promise<unknown>) {
  let host: string;
  let previousId: string;
  try {
    host = normalizeServerHost(savedChoice);
    previousId = localStorage.getItem(ACTIVE_SERVER_ID_KEY) || 'default';
  } catch{
    return false;
  }

  setServerSelectionPolicy();
  let id = 'default';
  let target: MtprotoTarget | undefined;
  let discovered: DiscoveredServer | undefined;
  // A check that settles within a second goes straight to the sign-in card.
  let removeShell = () => {};
  const shellTimeout = window.setTimeout(() => removeShell = showServerCheckShell(host), 1000);
  try {
    const profile = await resolveServerProfile(host);
    discovered = profile.server;
    if(profile.pinState !== 'match' || discovered.target.mode !== 'private') throw undefined;
    if(!await probeWebSocket(discovered.target.endpoint)) throw undefined;
    if(previousId !== profile.id) throw undefined;
    storeSavedServerTarget(discovered);
    id = profile.id;
    target = discovered.target;
  } catch{
    removeShell();
    return false;
  } finally {
    clearTimeout(shellTimeout);
  }
  if(!target || previousId !== id) return false;

  setActiveContext(id, host, target, discovered);
  setConnectPolicy(host, target, true);
  setServerSelectionAction(createServerSelectionAction({phase: 'connected', host}, host));
  await beforeApp?.();
  await import('./index');
  return true;
}

function isDefaultServerChoice(choice: string) {
  try {
    return normalizeServerHost(choice) === DEFAULT_SERVER_HOST;
  } catch{
    return false;
  }
}

async function bootCrossServerProfile(context: CrossServerProfileContext) {
  const {host} = context;
  const {bootCrossServerProfile: boot} = await import('@lib/crossServerFragmentBoot');
  await boot(context, {
    showPanel,
    createButton,
    addError,
    setPolicy: setServerSelectionPolicy,
    async restore() {
      try {
        const profile = await resolveServerProfile(host);
        if(profile.pinState === 'mismatch') {
          void runtime.__TEAGRAM_REJECT_PRIVATE_USERNAME_INVITE_HANDOFF__?.('server-identity-mismatch');
          return false;
        }
        if(profile.pinState === 'match' && await probeWebSocket(profile.server.target.endpoint)) {
          setActiveContext(profile.id, host, profile.server.target, profile.server);
          setConnectPolicy(host, profile.server.target, true);
          setServerSelectionAction(createServerSelectionAction({phase: 'connected', host, locked: true}, host));
          await startPrivateUsernameInviteHandoff();
          await import('./index');
          return true;
        }
      } catch(error) {
        console.error('Could not restore the linked server profile', error);
      }
      return false;
    },
    async startSelection(onSelected) {
      const action = createServerSelectionAction({phase: 'checking', host, locked: true}, undefined, false, onSelected);
      await startSelectionApp(action);
      return action.select;
    }
  });
}

export async function bootWithoutTarget(deferredPrivateInviteAccountHandoff: boolean) {
  setServerSelectionAction(undefined);
  if(deferredPrivateInviteAccountHandoff) {
    await rejectPendingPrivateUsernameInviteHandoff('server-identity-unavailable');
  }
  await import('./index');
}

async function boot() {
  if(hasPrivateUsernameInviteAccountHandoff()) {
    const {takePrivateUsernameInviteAccountProfileContext} = await import('@helpers/privateUsernameInviteAccountHandoff');
    const profile = takePrivateUsernameInviteAccountProfileContext();
    if(!profile) {
      await rejectPendingPrivateUsernameInviteHandoff('server-identity-unavailable');
      const {card} = showPanel('Could not verify the invite server');
      addError(card, 'The account tab could not confirm which server to use.');
      return;
    }
    await bootReservedInviteAccountProfile(profile, true);
    return;
  }

  const accountProfile = new URLSearchParams(location.search).has('account') ?
    (await import('@helpers/privateUsernameInviteAccountHandoff')).readPrivateUsernameInviteAccountProfileContext() : undefined;
  if(accountProfile) {
    await bootReservedInviteAccountProfile(accountProfile);
    return;
  }

  if(hasCrossServerProfileContext()) {
    const {
      clearCrossServerProfileFragment,
      readCrossServerProfileContext: readValidatedCrossServerProfileContext
    } = await import('@lib/crossServerFragment');
    const crossServerContext = readValidatedCrossServerProfileContext();
    if(crossServerContext) {
      runtime.__TEAGRAM_CLEAR_CROSS_SERVER_PROFILE_FRAGMENT__ = clearCrossServerProfileFragment;
      await bootCrossServerProfile(crossServerContext);
      return;
    }
    try {
      sessionStorage.removeItem(CROSS_SERVER_PROFILE_CONTEXT_KEY);
    } catch{}
  }

  const deferredPrivateInviteAccountHandoff = hasDeferredPrivateUsernameInviteAccountHandoff();
  if(deferredPrivateInviteAccountHandoff) {
    let savedChoice = '';
    try {
      savedChoice = localStorage.getItem(SERVER_CHOICE_KEY) || '';
    } catch{}
    if(savedChoice && !isDefaultServerChoice(savedChoice)) {
      if(await connectSavedServer(savedChoice, startPrivateUsernameInviteHandoff)) return;
    }
  }

  const config = await fetchTeagramDeploymentConfig();
  const capturedFragment = getCapturedPrivateUsernameInvite();
  const startupFragment = location.hash.startsWith('#~') ? location.hash :
    capturedFragment?.startsWith('#~') ? capturedFragment : undefined;
  let rejectedStartupFragment = false;
  if(startupFragment) {
    const {clearIfCurrent, isDefaultServerV1Invite, validateStartupFragment} = await import('@helpers/validateFragmentLink');
    keepDefaultInviteInDocument = await isDefaultServerV1Invite(capturedFragment || '');
    const validation = validateStartupFragment(startupFragment, config, pageHost);
    const valid = await validation;
    rejectedStartupFragment = !valid;
    await clearIfCurrent(startupFragment, Promise.resolve(valid));
    // A rejected fragment never auto-connects to a saved custom server; the default server keeps its normal startup.
    // Rejected links follow the same configured or unconfigured startup as an empty hash.
    if(valid && !deferredPrivateInviteAccountHandoff &&
      (location.hash === startupFragment || capturedFragment === startupFragment)) {
      const {routeHostedStartupFragment} = await import('@lib/crossServerFragmentBoot');
      await routeHostedStartupFragment(startupFragment, DEFAULT_SERVER_HOST, (fragment) =>
        routeCrossServerFragmentFromBootstrap(fragment, fragment === capturedFragment)
      );
    }
  }

  if(config) {
    await bootConfiguredServer(config, deferredPrivateInviteAccountHandoff ? startPrivateUsernameInviteHandoff : undefined);
    return;
  }

  if(isServerSelectionOrigin(pageHost)) {
    let savedChoice = '';
    let readyChoice = '';
    let changeChoice = '';
    try {
      savedChoice = localStorage.getItem(SERVER_CHOICE_KEY) || '';
      readyChoice = sessionStorage.getItem(SERVER_READY_KEY) || '';
      changeChoice = sessionStorage.getItem(SERVER_CHANGE_KEY) || '';
    } catch{}

    if(rejectedStartupFragment && keepDefaultInviteInDocument &&
      (!savedChoice || !isDefaultServerChoice(savedChoice))) {
      await showServerPicker();
      return;
    }

    if(rejectedStartupFragment && savedChoice && !isDefaultServerChoice(savedChoice)) {
      await showServerPicker();
      return;
    }

    if(savedChoice && readyChoice === savedChoice) {
      let host: string;
      try {
        host = normalizeServerHost(savedChoice);
      } catch{
        host = '';
      }
      const discovered = host ? getSavedServerTarget(host) : undefined;
      const target = discovered?.target;
      if(host && target) {
        const changing = changeChoice === savedChoice;
        let restoreFocus = false;
        try {
          sessionStorage.removeItem(SERVER_CHANGE_KEY);
          if(!changing) sessionStorage.removeItem(SERVER_READY_KEY);
          restoreFocus = sessionStorage.getItem(SERVER_RESTORE_FOCUS_KEY) === '1';
          sessionStorage.removeItem(SERVER_RESTORE_FOCUS_KEY);
        } catch{}
        const action = createServerSelectionAction(changing ?
          {phase: 'selecting', host, changing: true} : {phase: 'connected', host}, host);
        setActiveContext(localStorage.getItem(ACTIVE_SERVER_ID_KEY) || getServerProfileId(host, discovered?.id), host, target, discovered);
        if(changing) setServerSelectionPolicy();
        else setConnectPolicy(host, target, true);
        setServerSelectionAction(action);
        if(hasDeferredPrivateUsernameInviteAccountHandoff()) await startPrivateUsernameInviteHandoff();
        await import('./index');
        if(restoreFocus) focusChangeServerButtonWhenMounted();
        return;
      }
    }

    if(changeChoice) {
      try { sessionStorage.removeItem(SERVER_CHANGE_KEY); } catch{}
    } else if(savedChoice && await connectSavedServer(
      savedChoice,
      deferredPrivateInviteAccountHandoff ? startPrivateUsernameInviteHandoff : undefined
    )) {
      return;
    }

    if(savedChoice && keepDefaultInviteInDocument && isDefaultServerChoice(savedChoice)) {
      await showServerPicker();
      return;
    }

    const initialState: ServerSelectionState = savedChoice ?
      {phase: 'checking', host: savedChoice, locked: true} :
      {phase: 'selecting', host: ''};
    const action = createServerSelectionAction(initialState, undefined, keepDefaultInviteInDocument);
    await startSelectionApp(action);
    if(savedChoice) {
      const controller = new AbortController();
      void action.select(savedChoice, controller.signal);
    }
    return;
  }

  if(!buildTarget) {
    await bootWithoutTarget(deferredPrivateInviteAccountHandoff);
    return;
  }
  const endpointHost = buildTarget.mode === 'private' ? new URL(buildTarget.endpoint).hostname : pageHost;
  setActiveContext('default', endpointHost, buildTarget);
  setConnectPolicy(endpointHost, buildTarget);
  if(deferredPrivateInviteAccountHandoff) await startPrivateUsernameInviteHandoff();
  await import('./index');
}

export async function startBootstrap() {
  try {
    await boot();
  } catch(error) {
    console.error('Could not start Teagram Web', error);
    setServerSelectionAction(undefined);
    const {card} = showPanel('Could not start Teagram Web');
    addError(card, error instanceof Error ? error.message : String(error));
  }
}
