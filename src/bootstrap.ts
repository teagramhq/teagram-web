import './serverPicker.scss';
import {fetchTeagramDeploymentConfig} from '@config/deploymentConfig';
import {HOSTLESS_LINK_HOST, hasCrossServerProfileContext, hasPrivateUsernameInviteAccountProfileContext} from '@config/serverHost';
import {
  ACTIVE_SERVER_ID_KEY,
  DEFAULT_SERVER_HOST,
  SERVER_CHANGE_KEY,
  SERVER_CHOICE_KEY,
  SERVER_READY_KEY,
  DiscoveredServer,
  getSavedServerTarget,
  getServerConnectSources,
  getServerProfileId,
  isOwnServerHost,
  isServerSelectionOrigin,
  normalizeServerHost,
  pinMatches,
  resolveServerProfile,
  setServerSelectionAction,
  writeServerPin
} from '@config/serverSelection';
import type {ServerSelectionAction} from '@config/serverSelection';
import type {MtprotoTarget} from '@config/mtprotoTarget';
import {setActiveServerContext as setActiveContext} from '@config/activeServer';
import pause from '@helpers/schedulers/pause';
import privatePostFragmentType from '@helpers/privatePostFragmentType';
// Its database is named as it loads. Loaded here, before a server is set, so that the page of any server
// keeps its passcode record, language and notification keys in `tweb-common`
import '@lib/commonStateStorage';
import '@/materialize.scss';
import '@/scss/style.scss';
import {
  discardPrivateUsernameInviteHandoff,
  getCapturedPrivateUsernameInvite,
  getPrivateUsernameInviteCaptureCount,
  PRIVATE_USERNAME_INVITE_HANDOFF_NAME_PREFIX,
  subscribeToCapturedPrivateUsernameInviteFragment
} from '@helpers/capturePrivateUsernameInvite';
import type {PrivateUsernameInviteAccountProfileContext} from '@helpers/privateUsernameInviteAccountHandoff';
import {dropWaitingLink, isUnreadableLink, opensWithoutHost, refuseOpenedLinks, refuseServerLink} from '@helpers/refusedServerLink';
import {cancelCarriedPress, storeUsernameDraft, takeUsernameDraft} from '@helpers/serverUsername';
import {hotListen} from '@helpers/hotModule';
import {getCurrentAccount} from '@lib/accounts/getCurrentAccount';
import type {ChangedIdentity, ServerCard} from './bootstrapServerCard';
import type {BootShellString} from '@config/bootShell';

// Never called, and nothing here may call it: this popup starts the app's workers. A lazy import of it
// from the entry is what lets the bundler keep the modules it shares with the app in one chunk.
// Without one each is a request of its own on the way to the chat list, which the performance gate counts.
(globalThis as any).__TEAGRAM_CHUNK_ANCHOR__ = () => import('@components/popups/simpleConfirmation');

declare const __MTPROTO_TARGET__: MtprotoTarget | undefined;

const runtime = window as any;
const buildTarget = typeof __MTPROTO_TARGET__ === 'undefined' ? undefined : __MTPROTO_TARGET__;
const pageHost = location.hostname.toLowerCase().replace(/\.+$/, '');

// A link opened from here on is newer than a "Next" or "Create account" carried across a reload,
// which it takes back. Nothing of the link is kept
hotListen(import.meta.hot, window, 'hashchange', () => {
  if(!location.hash.startsWith('#~')) return;
  let choice = '';
  try {
    choice = localStorage.getItem(SERVER_CHOICE_KEY) || '';
  } catch(error) {
    console.error('Could not read the saved server', error);
  }
  cancelCarriedPress(normalizeChoice(choice));
});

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
  return start(openedLinkSinceStartup);
}

async function rejectPendingPrivateUsernameInviteHandoff(
  reason?: 'server-identity-mismatch' | 'server-identity-unavailable' | 'invite-for-other-server'
) {
  const {rejectPendingPrivateUsernameInviteHandoff: reject} = await import('@helpers/privateUsernameInviteAccountHandoff');
  return reject(reason);
}

type CrossServerRouter = {route: (fragment: string, allowCaptured?: boolean) => Promise<boolean>, listen: (target?: Window) => () => void, handedOver: () => Promise<boolean>};
let crossServerRouter: CrossServerRouter | undefined;
let crossServerRouterPromise: Promise<CrossServerRouter> | undefined;

runtime.__TEAGRAM_ROUTE_CROSS_SERVER_FRAGMENT__ = routeCrossServerFragmentFromBootstrap;

function setConnectPolicy(host: string, target?: MtprotoTarget, enforceInCurrentDocument?: boolean) {
  setConnectPolicyContent(getServerConnectSources(host, target).join(' '), enforceInCurrentDocument);
}

function setServerSelectionPolicy() {
  setConnectPolicyContent('\'self\' https: wss:');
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
  discovered: DiscoveredServer,
  autoGuest: boolean,
  beforeApp: (() => Promise<unknown>) | undefined,
  onUnreachable: () => Promise<void>
) {
  const {target} = discovered;
  if(!await probeWebSocket(target.endpoint)) {
    await onUnreachable();
    return;
  }

  setConnectPolicy(host, target, true);
  const previousId = localStorage.getItem(ACTIVE_SERVER_ID_KEY) || 'default';
  try {
    localStorage.setItem(SERVER_CHOICE_KEY, host);
    localStorage.setItem(ACTIVE_SERVER_ID_KEY, id);
  } catch{
    const {card} = showPanel('Browser storage is unavailable');
    addError(card, 'Allow browser storage to choose and remember a server.');
    return;
  }

  if(previousId !== id) {
    await unregisterServiceWorkers();
    location.reload();
    return;
  }

  setActiveContext(id, host, target, discovered, autoGuest);
  await releaseServerCard();
  const receivePrivateInvite = beforeApp ||
    (hasDeferredPrivateUsernameInviteAccountHandoff() ? startPrivateUsernameInviteHandoff : undefined);
  await receivePrivateInvite?.();
  await importFixedApp();
}

// The app, for a server that is fixed. A card released to it says when it does not load: checking the
// server again would only ask for the same missing file
async function importFixedApp() {
  try {
    await import('./index');
  } catch(error) {
    if(!serverCard) throw error;
    console.error('Could not load the app', error);
    window.dispatchEvent(new Event('teagram-auth-card-failed'));
  }
}

// "Use another server": the server field opens before the app, on the reloaded page. The saved
// server and its accounts stay until another one is connected.
function createAppAction(host: string, locked?: boolean): ServerSelectionAction {
  return {
    host,
    locked,
    change(username = '') {
      if(!storeUsernameDraft(host, username)) return false;
      try {
        sessionStorage.setItem(SERVER_CHANGE_KEY, host);
      } catch(error) {
        console.error('Could not prepare server change', error);
        return false;
      }
      location.reload();
      return true;
    }
  };
}

async function startServerApp(host: string, id: string, discovered: DiscoveredServer) {
  setActiveContext(id, host, discovered.target, discovered);
  setConnectPolicy(host, discovered.target, true);
  setServerSelectionAction(createAppAction(host));
  // before the app listens for links
  if(host !== DEFAULT_SERVER_HOST) refuseOpenedLinks(host);
  if(hasDeferredPrivateUsernameInviteAccountHandoff()) await startPrivateUsernameInviteHandoff();
  await import('./index');
}

let serverCard: Promise<ServerCard>;
// the captures startup has read, so that the card asks about no invite twice
let startupCaptures: number;
// What arrives once startup has begun is newer than the page, also a link that arrives while the
// configuration loads, which startup then reads with the rest
let linkOpened = false;
let capturesAtStart: number;
const noteOpenedLink = () => {
  linkOpened ||= location.hash.startsWith('#~');
  timePrivatePost();
};

// * a private post (type 3, no host) has 15 seconds from its opening, every wait of the start included: the
// * app counts them from this time
const linkClock = globalThis as {__TEAGRAM_LINK_ASKED_AT__?: number};
const isPrivatePost = (fragment: string) => privatePostFragmentType(fragment) === 'Q';
// * the link the time is kept for: the passcode lock takes it out of the address and puts it back
let timedPost: string;
const timePrivatePost = () => {
  const {hash} = location;
  const askedAt = linkClock.__TEAGRAM_LINK_ASKED_AT__;
  if(!isPrivatePost(hash)) {
    // * another link takes the timed one's place, and its time goes with it. The passcode lock leaves none
    if(hash && askedAt) delete linkClock.__TEAGRAM_LINK_ASKED_AT__;
    return;
  }

  // * 0: a sign-in card has been up, and the app times what waits behind it
  if(askedAt === 0 || askedAt && hash === timedPost) return;
  timedPost = hash;
  const now = linkClock.__TEAGRAM_LINK_ASKED_AT__ = Date.now();
  setTimeout(tellLatePost, 15000, hash, now);
};

// * the app has not taken the link, so a post that is late is told of here, and -1 has the app leave it alone.
// * Not over a server card, which says what it waits for, nor to a visitor who has yet to sign in
function tellLatePost(link: string, askedAt: number) {
  if(linkClock.__TEAGRAM_LINK_ASKED_AT__ !== askedAt || location.hash !== link || serverCard || !hasSignedInAccount('')) return;
  linkClock.__TEAGRAM_LINK_ASKED_AT__ = -1;
  // before the language pack, as the other failures of the start are
  const toasts = document.createElement('div');
  toasts.className = 'toasts-container';
  toasts.setAttribute('role', 'alert');
  const toast = document.createElement('div');
  toast.className = 'toast is-visible';
  toast.textContent = 'An error occurred. Please try again later.';
  toasts.append(toast);
  document.body.append(toasts);
  setTimeout(() => toasts.remove(), 3000);
}

const openedLinkSinceStartup = () => linkOpened || getPrivateUsernameInviteCaptureCount() > capturesAtStart;

// The sender of an invite holds it for this tab until a check of its server passes. A link opened
// before that is newer: the sender drops its invite at once, so no reload is handed it and its
// timeout does not close this tab. No tab is opened for a handoff with a link of its own, so one that
// is in the address already is newer too
function leaveOlderInviteForNewerLink() {
  if(!window.name.startsWith(PRIVATE_USERNAME_INVITE_HANDOFF_NAME_PREFIX)) return;
  // an invite the page was opened with left the address for memory before startup counted captures
  linkOpened ||= !!getCapturedPrivateUsernameInvite();
  const onLink = (): void => {
    // does nothing once the name is off the window
    if(openedLinkSinceStartup() || location.hash.startsWith('#~')) discardPrivateUsernameInviteHandoff();
  };
  window.addEventListener('hashchange', onLink);
  subscribeToCapturedPrivateUsernameInviteFragment(onLink);
  onLink();
}

function getServerCard() {
  return serverCard ||= import('./bootstrapServerCard').then(({createServerCard}) => createServerCard({
    startupCaptures,
    openedLinkSinceStartup,
    setServerSelectionPolicy,
    probeWebSocket,
    unregisterServiceWorkers,
    routeLink: routeCrossServerFragmentFromBootstrap,
    inviteHandedOver: () => crossServerRouter?.handedOver() ?? Promise.resolve(true),
    dropWaitingLink,
    addingAccount: () => getCurrentAccount() !== 1,
    startApp: startServerApp
  }));
}

// a "Try again" that worked leaves its card to the app's
async function releaseServerCard() {
  (await serverCard)?.release();
}

// as above, for a tab that takes an invite: a card is there for it also when none was shown
async function standByServerCard(host: string) {
  await (await getServerCard()).standBy(host);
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
    } catch(error) {
      // a CSP `connect-src` block or a bad URL, which the card would only call unreachable
      console.error('Could not open the WebSocket', error);
      finish(false);
    }
  });
}

async function getCrossServerFragmentRouter() {
  if(crossServerRouter) return crossServerRouter;
  if(!crossServerRouterPromise) {
    crossServerRouterPromise = import('@lib/crossServerFragmentBoot').then(({createBootCrossServerRouter}) => {
      // the card reads an opened link too; one that did not load reads none
      crossServerRouter = createBootCrossServerRouter(DEFAULT_SERVER_HOST, {showPanel, createButton, addError},
        async() => serverCard?.then((card) => card.linksRead(), () => {}));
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

// A site locked to one server: its card carries the reason and "Try again", and leads to no choice.
async function bootConfiguredServer(config: {server: string, autoGuest: boolean}, beforeApp?: () => Promise<unknown>) {
  setConnectPolicy(config.server);
  const block = async(error?: unknown, reason?: BootShellString, changed?: ChangedIdentity) => {
    if(error) console.error('Could not connect to the configured server', error);
    const card = await getServerCard();
    const {lockedServerErrorKey} = await import('@config/serverFailureKeys');
    await card.blocked(
      config.server,
      reason || lockedServerErrorKey(config.server, error),
      // detached from startup: what it throws is told on the card
      () => void bootConfiguredServer(config, beforeApp).catch(block),
      changed
    );
  };

  let profile: Awaited<ReturnType<typeof resolveServerProfile>>;
  try {
    profile = await resolveServerProfile(config.server);
  } catch(error) {
    await block(error);
    return;
  }

  const {server: discovered, pin, pinState, id} = profile;
  if(pinState === 'mismatch') {
    if(beforeApp) await rejectPendingPrivateUsernameInviteHandoff('server-identity-mismatch');
    await block(undefined, 'Teagram.Server.KeyMismatch', {server: discovered, pin});
    return;
  }

  if(pinState === 'first-use') {
    try {
      await writeServerPin(discovered);
    } catch(error) {
      await block(error, 'Teagram.Server.SaveFailed');
      return;
    }
  }
  await activateServer(config.server, id, discovered, config.autoGuest, beforeApp,
    () => block(undefined, 'Teagram.Server.LockedUnreachable'));
}

async function bootReservedInviteAccountProfile(profile: PrivateUsernameInviteAccountProfileContext, persistProfileForAccountTab = false) {
  const {bootReservedInviteAccountProfile: boot} = await import('./bootstrapPrivateUsernameInviteAccount');
  await boot(profile, persistProfileForAccountTab, {
    buildTarget,
    pageHost,
    pinMatches,
    resolveServerProfile,
    setServerSelectionPolicy,
    setActiveContext,
    setConnectPolicy,
    setServerSelectionAction,
    createAppAction,
    probeWebSocket,
    showPanel,
    addError,
    async showBlocked(...args) {
      await (await getServerCard()).blocked(...args);
    },
    releaseBlocked: standByServerCard,
    startPrivateUsernameInviteHandoff,
    rejectPendingPrivateUsernameInviteHandoff,
    importApp: importFixedApp
  });
}

function normalizeChoice(choice: string) {
  try {
    return choice ? normalizeServerHost(choice) : '';
  } catch(error) {
    console.error('Could not read the saved server address', error);
    return '';
  }
}

// a signed-in user's reload must not flash the sign-in card while the server answers
function hasSignedInAccount(host: string) {
  try {
    const id = localStorage.getItem(ACTIVE_SERVER_ID_KEY) || 'default';
    const prefix = host === DEFAULT_SERVER_HOST || id === 'default' ? '' : `teagram-${id}:`;
    // a signed-out visit stores a count of "0"
    return Number(localStorage.getItem(prefix + 'number_of_accounts')) > 0 ||
      [1, 2, 3, 4].some((account) => !!JSON.parse(localStorage.getItem(`${prefix}account${account}`) || 'null')?.userId);
  } catch(error) {
    // the name of the error only: a parse message quotes what was stored
    console.error('Could not look for a signed-in account', (error as Error).name);
    return false;
  }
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
    // the profile is told apart by this, which a newer link takes off the window, also while the
    // chunk below is on its way
    const transferId = window.name.slice(PRIVATE_USERNAME_INVITE_HANDOFF_NAME_PREFIX.length);
    leaveOlderInviteForNewerLink();
    const {takePrivateUsernameInviteAccountProfileContext} = await import('@helpers/privateUsernameInviteAccountHandoff');
    const profile = takePrivateUsernameInviteAccountProfileContext(transferId);
    if(!profile) {
      await rejectPendingPrivateUsernameInviteHandoff('server-identity-unavailable');
      const {card} = showPanel('Could not verify the invite server');
      addError(card, 'The account tab could not confirm which server to use.');
      return;
    }
    await bootReservedInviteAccountProfile(profile, true);
    return;
  }

  leaveOlderInviteForNewerLink();

  const accountProfile = hasPrivateUsernameInviteAccountProfileContext() ?
    (await import('@helpers/privateUsernameInviteAccountHandoff')).readPrivateUsernameInviteAccountProfileContext() : undefined;
  if(accountProfile) {
    await bootReservedInviteAccountProfile(accountProfile);
    return;
  }

  if(hasCrossServerProfileContext()) {
    const {bootCrossServerProfileContext: boot} = await import('./bootstrapCrossServerProfile');
    if(await boot({
      showPanel,
      createButton,
      addError,
      setServerSelectionPolicy,
      resolveServerProfile,
      probeWebSocket,
      setActiveContext,
      setConnectPolicy,
      setServerSelectionAction,
      createAppAction,
      startPrivateUsernameInviteHandoff,
      rejectPendingPrivateUsernameInviteHandoff,
      standBy: standByServerCard,
      openedLinkSinceStartup,
      importApp: importFixedApp,
      startLinkedSelection: async(...args) => (await getServerCard()).linked(...args)
    })) return;
  }

  const deferredPrivateInviteAccountHandoff = hasDeferredPrivateUsernameInviteAccountHandoff();

  const config = await fetchTeagramDeploymentConfig();
  let address = location.hash;
  // an invite leaves the address as it is captured: a link still there is newer, and replaces it
  if(address.startsWith('#~')) getCapturedPrivateUsernameInvite(true);
  let capturedFragment = getCapturedPrivateUsernameInvite();
  startupCaptures = getPrivateUsernameInviteCaptureCount();
  let startupFragment = address.startsWith('#~') ? address :
    capturedFragment?.startsWith('#~') ? capturedFragment : undefined;
  // the latest link wins: one replaced while it is read is left, and startup begins with the newer one
  const replaced = () => {
    const invite = getCapturedPrivateUsernameInvite();
    return location.hash.startsWith('#~') && location.hash !== address ||
      invite !== undefined && invite !== capturedFragment;
  };
  let rejectedStartupFragment = false;
  let unreadStartupFragment = false;
  if(startupFragment) {
    // * this check is part of a private post's 15 seconds: one that stalls or fails does not hold the start past
    // * them, and leaves the link unread
    const privatePost = isPrivatePost(startupFragment);
    const read = async() => {
      const {clearIfCurrent, validateStartupFragment} = await import('@helpers/validateFragmentLink');
      return {clearIfCurrent, valid: await validateStartupFragment(startupFragment, config, pageHost)};
    };
    const {clearIfCurrent, valid} = (await (privatePost ?
      Promise.race([read(), pause(10000)]).catch((error): void => console.error('Could not check the link', error)) :
      read())) || {};
    if(replaced()) return boot();
    rejectedStartupFragment = !valid;
    // * an unread private post stays for another try, and the app tells of the failure. With another server
    // * saved it is dropped below, as any link of Teagram's
    const kept = privatePost && valid === undefined;
    unreadStartupFragment = valid === undefined && !kept;
    if(!kept) await clearIfCurrent(startupFragment, Promise.resolve(valid));
    // A rejected fragment never auto-connects to a saved custom server; the default server keeps its normal startup.
    // Rejected links follow the same configured or unconfigured startup as an empty hash.
    // A private post without a host is Teagram's server's: it routes nowhere else, and is not to wait for the router
    if(valid && !privatePost && !deferredPrivateInviteAccountHandoff &&
      (location.hash === startupFragment || capturedFragment === startupFragment)) {
      const {routeHostedStartupFragment} = await import('@lib/crossServerFragmentBoot');
      await routeHostedStartupFragment(startupFragment, DEFAULT_SERVER_HOST, (fragment) =>
        routeCrossServerFragmentFromBootstrap(fragment, fragment === capturedFragment)
      );
    }
  }

  if(config) {
    // as below
    address = startupFragment = capturedFragment = undefined;
    await bootConfiguredServer(config, deferredPrivateInviteAccountHandoff ? startPrivateUsernameInviteHandoff : undefined);
    return;
  }

  if(isServerSelectionOrigin(pageHost)) {
    let savedChoice = '';
    let readyChoice = '';
    let changeChoice = '';
    // whose a link without a host is can't be told then, so it is refused, as the card does
    let unreadableChoice = false;
    try {
      savedChoice = localStorage.getItem(SERVER_CHOICE_KEY) || '';
    } catch(error) {
      console.error('Could not read the saved server', error);
      unreadableChoice = true;
    }
    try {
      readyChoice = sessionStorage.getItem(SERVER_READY_KEY) || '';
      changeChoice = sessionStorage.getItem(SERVER_CHANGE_KEY) || '';
    } catch(error) {
      console.error('Could not read what was kept for the reload', error);
    }
    const savedHost = normalizeChoice(savedChoice);

    // a link without a host that the saved server opens, as web.teagram.io does
    let opensHere = false;
    if(savedHost === HOSTLESS_LINK_HOST && startupFragment) {
      opensHere = await opensWithoutHost(startupFragment, savedHost);
      if(replaced()) return boot();
    }

    // With another server saved, a link without a host is refused before anything connects.
    let captured = getCapturedPrivateUsernameInvite();
    // As a link that arrives now does, so does one that startup finds: an invite never outlives its
    // page, and only a chat link for Teagram's server can have stayed in the address across a reload
    if(captured || startupFragment && savedHost !== DEFAULT_SERVER_HOST && !opensHere) {
      cancelCarriedPress(savedHost);
    }
    if(!opensHere && (unreadableChoice || savedHost && savedHost !== DEFAULT_SERVER_HOST) &&
      (rejectedStartupFragment || captured && !captured.startsWith('#~Z'))) {
      const fragment = startupFragment || captured;
      const unreadable = fragment.startsWith('#~') && await isUnreadableLink(fragment);
      if(replaced()) return boot();
      await dropWaitingLink(savedHost || DEFAULT_SERVER_HOST, unreadable, fragment);
    } else if(unreadStartupFragment) {
      // Teagram's server keeps quiet about a link it rejects, but not about one it never read
      refuseServerLink('Teagram.Server.LinkUnopened', DEFAULT_SERVER_HOST);
    }
    // only now, so that starting again with a newer link keeps a server change under way
    try {
      sessionStorage.removeItem(SERVER_CHANGE_KEY);
    } catch(error) {
      console.error('Could not forget the server change', error);
    }

    // boot() stays suspended while the page connects, and keeps in memory what it still holds: a
    // link's code goes first
    address = startupFragment = capturedFragment = captured = undefined;

    // Another tab saved its server while this one reloaded: what was carried for the other one goes,
    // the name too, or it would be sent on the way back there
    if(readyChoice && readyChoice !== savedHost) {
      cancelCarriedPress(readyChoice);
      takeUsernameDraft(readyChoice);
      try {
        sessionStorage.removeItem(SERVER_READY_KEY);
      } catch(error) {
        console.error('Could not forget the checked server', error);
      }
    }

    // the card checked this server and reloaded the page
    const resume = !!savedChoice && readyChoice === savedChoice && !changeChoice;
    if(resume) {
      try {
        sessionStorage.removeItem(SERVER_READY_KEY);
      } catch(error) {
        console.error('Could not forget the checked server', error);
      }
      // Only another server starts from stored data. Teagram's is asked for its key on every start,
      // so that one that is no longer listed is stopped before any socket opens.
      const discovered = savedHost && !isOwnServerHost(savedHost) ? getSavedServerTarget(savedHost) : undefined;
      if(discovered) {
        // the profile of the target that was checked, whatever ID is stored
        await startServerApp(savedHost, getServerProfileId(savedHost, discovered.id), discovered);
        return;
      }
    }

    const card = await getServerCard();
    if(changeChoice && savedHost) {
      await card.change(savedHost, savedChoice);
    } else if(!savedChoice || isOwnServerHost(savedHost)) {
      const signedIn = !!savedHost && hasSignedInAccount(savedHost);
      await card.own(savedHost || DEFAULT_SERVER_HOST, {
        baseline: savedChoice,
        delay: signedIn ? 1000 : 0,
        signedIn,
        resume
      });
    } else {
      await card.saved(savedHost || savedChoice, 1000, savedChoice);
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
  capturesAtStart = getPrivateUsernameInviteCaptureCount();
  window.addEventListener('hashchange', noteOpenedLink);
  timePrivatePost();
  try {
    await boot();
  } catch(error) {
    console.error('Could not start Teagram Web', error);
    setServerSelectionAction(undefined);
    const {card} = showPanel('Could not start Teagram Web');
    addError(card, error instanceof Error ? error.message : String(error));
  }
}
