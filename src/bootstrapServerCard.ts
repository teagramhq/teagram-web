// Everything a visitor sees before a server is verified and connected: Teagram's own server, the
// server field with its key dialogs, and the connection errors. The app loads only afterwards, so
// no worker or storage ever belongs to another server than the one on screen.
import {
  ACTIVE_SERVER_ID_KEY,
  canReadServerPins,
  cleanServerHost,
  DEFAULT_SERVER_HOST,
  forgetServer,
  formatServerKeyId,
  getServerProfileId,
  isOwnServerHost,
  normalizeServerHost,
  OwnServerKeyError,
  resolveServerProfile,
  SERVER_CHANGE_KEY,
  SERVER_CHOICE_KEY,
  SERVER_READY_KEY,
  SERVER_REGISTER_AFTER_SELECTION_KEY,
  SERVER_RESTORE_FOCUS_KEY,
  SERVER_TARGET_KEY,
  ServerUnreachableError,
  storeSavedServerTarget,
  writeServerPin
} from '@config/serverSelection';
import {HOSTLESS_LINK_HOST} from '@config/serverHost';
import type {DiscoveredServer, ServerPin} from '@config/serverSelection';
import {isServiceWorkerForServer} from '@config/serverContext';
import {discoveryErrorKey} from '@config/serverFailureKeys';
import type {BootShellString} from '@config/bootShell';
import {
  dropPrivateUsernameInvite,
  getCapturedPrivateUsernameInvite,
  getPrivateUsernameInviteCaptureCount,
  isPrivateUsernameInviteForElsewhere,
  markPrivateUsernameInviteForElsewhere,
  reservePrivateUsernameInvite,
  subscribeToCapturedPrivateUsernameInviteFragment
} from '@helpers/capturePrivateUsernameInvite';
import {dismissRefusedServerLink, getRefusedServerLink, isUnreadableLink, namesLinkHost, readLinkHost, refuseServerLink} from '@helpers/refusedServerLink';
import {
  cancelCarriedPress,
  storeUsernameDraft,
  storeUsernameToSubmit,
  isUsernameUnread,
  takeUsernameDraft,
  takeUsernameToSubmit
} from '@helpers/serverUsername';
import {createServerEndpointBlock} from '@components/serverEndpointDetails';
import {createBootSignInCard, isolate, loadBootText, type BootCardState, type BootSignInCard, type BootText} from '@/pages/bootSignInCard';
import {showBootDialog} from '@/pages/bootDialog';
import styles from '@/pages/authFlow.module.scss';

const SERVER_CHOICE_LOCK = 'teagram.server-choice.v1';

export type ServerCardDependencies = {
  setServerSelectionPolicy: () => void,
  probeWebSocket: (endpoint: string, signal?: AbortSignal) => Promise<boolean>,
  unregisterServiceWorkers: (serverId?: string) => Promise<void>,
  // asks on its own panel about a link that names another server
  routeLink: (fragment: string) => Promise<unknown>,
  // once no invite is being handed from this page any more: `false` when one did not arrive
  inviteHandedOver?: () => Promise<boolean>,
  // drops the link waiting for Teagram's server, before `host` is contacted
  dropWaitingLink: (host: string, unreadable?: boolean, rejected?: string) => Promise<boolean | void>,
  // a tab that adds an account uses the server the first one does
  addingAccount: () => boolean,
  // how many invites had been captured when startup read them
  startupCaptures?: number,
  // a link was opened since startup began; its code is not kept for that
  openedLinkSinceStartup?: () => boolean,
  startApp: (host: string, id: string, discovered: DiscoveredServer) => Promise<void>
};

type Card = {view: BootSignInCard, text: BootText};
type Attempt = {signal: AbortSignal, current: () => boolean};
// `false`, or the key shown when it is not an expected one, when the server could not be switched to,
// which leaves the card to try again
type OnSelected = (host: string) => Promise<boolean | void | OwnServerKeyError>;
export type ChangedIdentity = {server: DiscoveredServer, pin: ServerPin};
// what a press of "Next" or "Create account" asked for; a check the page starts by itself asks nothing
type Pressed = {register: boolean, name: string};
const NOT_PRESSED: Pressed = {register: false, name: ''};

function selectionError(error: unknown): BootShellString {
  const code = error instanceof Error ? error.message : '';
  if(/without a port/i.test(code)) return 'Teagram.Server.AddressPort';
  if(/not allowed/i.test(code)) return 'Teagram.Server.AddressNotAllowed';
  if(/valid server host/i.test(code)) return 'Teagram.Server.AddressInvalid';
  return 'Teagram.Server.SaveFailed';
}

// * "Try again" opens anew a private post link waiting for the app, whose 15 seconds are counted from this time
function restartLinkTime() {
  const runtime = globalThis as {__TEAGRAM_LINK_ASKED_AT__?: number};
  if(runtime.__TEAGRAM_LINK_ASKED_AT__) runtime.__TEAGRAM_LINK_ASKED_AT__ = Date.now();
}

// the fingerprints go to the console only
function reportOwnServerError(error: unknown) {
  if(error instanceof OwnServerKeyError) {
    console.error(`Teagram's server key is not expected. Expected SPKI SHA-256: ${error.expected.join(', ')}. Presented: ${error.presented}`);
  } else {
    console.error('Could not connect to Teagram\'s server', error);
  }
}

function read(key: string) {
  try {
    return localStorage.getItem(key) || '';
  } catch(error) {
    console.error('Could not read the saved server', error);
    return '';
  }
}

function sameServer(choice: string, host: string) {
  try {
    return normalizeServerHost(choice) === host;
  } catch(error) {
    console.error('Could not compare the saved server', error);
    return false;
  }
}

// storage refuses to say which server is saved: whose a link without a host is can't be told, so it
// is refused, as with another server saved
function isChoiceUnreadable() {
  try {
    localStorage.getItem(SERVER_CHOICE_KEY);
    return false;
  } catch(error) {
    console.error('Could not read the saved server', error);
    return true;
  }
}

// the saved server, when it is another than web.teagram.io
function savedOtherServer() {
  const choice = read(SERVER_CHOICE_KEY);
  if(!choice) return;
  try {
    const host = normalizeServerHost(choice);
    return host === DEFAULT_SERVER_HOST ? undefined : host;
  } catch(error) {
    console.error('Could not read the saved server address', error);
  }
}

// a saved value that names no server, which `savedOtherServer` logs: whose a link without a host is
// can't be told, and there is no server to go back to
function isChoiceUnparseable() {
  const choice = read(SERVER_CHOICE_KEY);
  if(!choice) return false;
  try {
    normalizeServerHost(choice);
    return false;
  } catch(error) {
    // the name of the error only: a parse message can quote what was stored
    console.error('Could not parse the saved server address', (error as Error).name);
    return true;
  }
}

// another tab saved a server since `baseline` was read: that one is followed, and nothing overwritten
function savedElsewhere(baseline: string, host: string) {
  const choice = read(SERVER_CHOICE_KEY);
  return choice && choice !== baseline && !sameServer(choice, host) ? choice : '';
}

// asked of the worker itself: another tab can save a different server while this page connects
function controlledByAnotherServer(id: string) {
  const controller = navigator.serviceWorker?.controller;
  return !!controller && !isServiceWorkerForServer(controller, id);
}

// The checked target, the choice and the profile ID, all or none: a reload starts from them
function writeSavedServer(host: string, id: string, server: DiscoveredServer) {
  const previous = [SERVER_CHOICE_KEY, SERVER_TARGET_KEY].map((key) => [key, localStorage.getItem(key)] as const);
  try {
    // the largest write goes first: storage that refuses it has changed nothing
    storeSavedServerTarget(server);
    localStorage.setItem(SERVER_CHOICE_KEY, host);
    localStorage.setItem(ACTIVE_SERVER_ID_KEY, id);
  } catch(error) {
    // newest first, so each one has the room it had
    previous.forEach(([key, value]) => {
      try {
        if(value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      } catch(restoreError) {
        console.error('Could not restore the saved server', restoreError);
      }
    });
    throw error;
  }
}

// every tab writes the choice under one lock, so none overwrites what another has just saved. A
// switch also drops the workers under it, so none drops those of a server another tab just saved.
// With no lock nothing is written, as for the pins
function withChoiceLock(write: () => void | Promise<void>): Promise<void> {
  if(!navigator.locks) return Promise.reject(new Error('This browser cannot safely save the server choice'));
  return navigator.locks.request(SERVER_CHOICE_LOCK, async() => write());
}

function paragraph(content: (string | Node)[]) {
  const element = document.createElement('p');
  element.className = styles.serverSelectionPopupParagraph;
  element.append(isolate(content));
  return element;
}

function bold(content: string) {
  const element = document.createElement('strong');
  element.textContent = content;
  return element;
}

function fingerprintBlock(label: (string | Node)[], fingerprint: string) {
  const block = document.createElement('div');
  const labelElement = paragraph(label);
  labelElement.className = styles.serverSelectionFingerprintLabel;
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
  block.append(labelElement, value);
  return block;
}

// a server whose key is not the pinned one: what both are
function identityChange(text: BootText, server: DiscoveredServer, pin: ServerPin) {
  return [
    paragraph(text('Teagram.Server.IdentityChanged', bold(server.host))),
    createServerEndpointBlock('Pinned WSS endpoint', pin.endpoint),
    createServerEndpointBlock('Current WSS endpoint', server.target.endpoint),
    fingerprintBlock(text('Teagram.Server.PinnedFingerprint'), pin.key_fingerprint),
    fingerprintBlock(text('Teagram.Server.PresentedFingerprint'), server.spkiFingerprint),
    paragraph(text('Teagram.Server.IdentityBlocked'))
  ];
}

export function createServerCard(dependencies: ServerCardDependencies) {
  let card: Card;
  let controller: AbortController | undefined;
  // What the card is for; every handler reads it.
  let onSubmit: () => void = () => {};
  let onCreateAccount: () => void = () => {};
  let onCancel: () => void = () => {};
  let onFoot: () => void = () => {};
  let onHostInput: () => void = () => {};
  // takes back what "Next" or "Create account" waits to do, for a link that is refused
  let cancelPressed: () => void = () => {};
  // a linked server's tab: a check ended with no "Try again"
  let onGivenUp: () => void = () => {};
  // a link without a host is to be acted on. `opened` when it arrived just now, so after any press
  let onLink: (opened: boolean) => void = () => {};
  // the same for a link that names a server other than Teagram's
  let onOtherLink: (host: string, fragment: string) => void = () => {};
  // the server the app is being loaded for
  let appHost: string;
  // a link that is being read or dropped; nothing is saved or loaded before it is
  let linkPending: Promise<unknown>;
  // the latest link wins over one that is still being read
  let linkCount = 0;
  // the server the card is for, which a refused link is told for
  let cardHost: string;
  // "Use another server" was asked for, so no account is being added, whatever slot the tab is on
  let changing = false;
  // the server the app left for the field: the only one "Cancel" and "Next" go back to unchecked
  let connectedHost: string;
  const addingAccount = () => !changing && dependencies.addingAccount();

  // Until the app's card stands in this one's place, nothing else handles such a link. Nor, after it,
  // an invite `held` here so that no app took it: another server's app would drop it without a word
  function linkOpened(opened = true, held?: string): Promise<void> | void {
    if(!card) missed = true;
    const other = appHost && appHost !== DEFAULT_SERVER_HOST ? appHost : undefined;
    if(!card || card.view.gone && !(held && other)) return;
    if(!other) {
      onLink(opened);
      return;
    }
    if(opened) cancelPressed();
    // then the app's own copy of the invite, which it would otherwise take once the hold ends
    return dependencies.dropWaitingLink(other).then(() => {
      if(held) dropPrivateUsernameInvite(held);
    });
  }

  const reportUnreadLink = (error: unknown) => console.error('Could not read the waiting link', error);
  const reportUnchanged = (error: unknown) => console.error('Could not change the server', error);
  const reportUnopened = (error: unknown) => console.error('Could not open the link', error);

  // an invite still held that `host` opens, which a reload would lose: web.teagram.io one that is not
  // on its way elsewhere, server.teagram.io one without a host
  const holdsInviteFor = (host: string) => {
    const invite = getCapturedPrivateUsernameInvite();
    if(invite === undefined || isPrivateUsernameInviteForElsewhere(invite)) return false;
    return host === DEFAULT_SERVER_HOST || host === HOSTLESS_LINK_HOST && invite.startsWith('#~R');
  };

  async function follow(choice: string) {
    const at = controller;
    // a link for Teagram's server waits for web.teagram.io, and nothing is dropped for it
    if(choice !== DEFAULT_SERVER_HOST) {
      try {
        await dependencies.dropWaitingLink(choice);
      } catch(error) {
        reportUnreadLink(error);
        // whose link it is can't be told: it goes, so the reload hands that server nothing
        await dependencies.dropWaitingLink(choice, true, getCapturedPrivateUsernameInvite());
      }
    }
    if(!holdsInviteFor(choice)) {
      await reloadOnceHandedOver();
      return;
    }
    // something newer has taken over
    if(controller !== at) return;
    // the name was typed for another server
    card.view.username = '';
    await own(choice, {baseline: choice});
  }

  // A reload cuts off an invite that is still being handed from this page to its new tab, and one
  // that failed is tried again from here. So a reload the page starts by itself waits for it, and
  // after a failure is left to the visitor, as "Try again", which waits for one tried again since.
  // `keep` stores what the next page needs, as the card stands by then. It answers false when it
  // can't: only this page holds that, so the card stays. Nothing when it took the card elsewhere.
  // `unedited` is false for a name changed on a card that stayed, which is a draft and no press
  async function reloadOnceHandedOver(keep: (unedited: boolean) => boolean | Promise<boolean | void> = () => true) {
    const own = controller;
    // what "Next" did before this switch
    const submitBefore = onSubmit;
    // the name as it was when the card first stayed: an edit holds across later tries
    let left: string;
    const stay = (failed?: BootShellString) => {
      left ??= card.view.username;
      onSubmit = () => {
        // a newer action has superseded the switch: there is nothing left to retry
        if(controller !== own) {
          onSubmit = submitBefore;
          onSubmit();
          return;
        }
        // the name is read before the lock is there, so it can't be edited from here on
        card.view.patch({busy: 'Teagram.Server.Connecting', usernameReadOnly: true});
        void reload();
      };
      card.view.patch({busy: undefined, locked: false, usernameReadOnly: false, retry: true, ...failed && {error: {key: failed}}});
      card.view.show();
    };
    const reload = async() => {
      try {
        const arrived = await dependencies.inviteHandedOver?.();
        // a newer action has taken over by now
        if(controller !== own) return;
        if(arrived === false) {
          stay();
          return;
        }
        const kept = await keep(left === undefined || card.view.username === left);
        if(kept) location.reload();
        else if(kept === false) stay('Teagram.Server.SaveFailed');
      } catch(error) {
        console.error('Could not reload', error);
        if(controller === own) stay('Teagram.Server.SaveFailed');
      }
    };
    await reload();
  }

  // An invite for another server stays held while it is handed over, so what has been asked about is
  // remembered, by its capture: the code itself stays nowhere once the invite is dropped
  let askedCapture = dependencies.startupCaptures;
  const isInvite = (fragment: string) => getCapturedPrivateUsernameInvite() === fragment;
  const asked = (fragment: string) => isInvite(fragment) && askedCapture === getPrivateUsernameInviteCaptureCount();
  // an invite the router has been asked about, which has what it needs of it. It stays held until an
  // app loads here, as that would take it for its own
  let routedInvite: string;
  // a link opened with no card there yet to take it, also one that arrived while this chunk loaded
  let missed = getPrivateUsernameInviteCaptureCount() > dependencies.startupCaptures ||
    !!dependencies.openedLinkSinceStartup?.();
  // a link in the address as the card is made: opened while this chunk loaded, or left there by
  // startup for the app. The first card to connect reads it
  let addressed = location.hash.startsWith('#~');

  // resolves once the question about the link is answered
  async function routeElsewhere(fragment: string) {
    if(asked(fragment)) return;
    if(isInvite(fragment)) {
      askedCapture = getPrivateUsernameInviteCaptureCount();
      markPrivateUsernameInviteForElsewhere(fragment);
    }
    try {
      await dependencies.routeLink(fragment);
      if(isInvite(fragment)) routedInvite = fragment;
    } catch(error) {
      console.error('Could not open the link', error);
      // nothing was asked, so the link still waits: it is dropped and told, and the connection goes
      // on. A newer one in the address is left alone
      const waiting = location.hash === fragment || isInvite(fragment) && !location.hash.startsWith('#~');
      if(waiting) await refuseUnread(fragment);
    }
  }

  // one that names a host is for Teagram's server only when that host is it
  function whenRead(fragment: string, forTeagram: (held?: string) => unknown) {
    const own = ++linkCount;
    // it has not left the address since. An invite never stays there: it is current while it is held
    const current = () => location.hash === fragment || getCapturedPrivateUsernameInvite() === fragment;
    if(!namesLinkHost(fragment)) {
      forTeagram();
      return;
    }
    // No app takes an invite before it is known whose it is. One the card holds as it arrives stays the
    // card's to route, also when an app has taken over meanwhile
    const release = !card?.view.gone && isInvite(fragment) ? reservePrivateUsernameInvite(fragment) : undefined;
    const read = (host?: string) => {
      // not one that a newer link replaced
      if(own !== linkCount || !current()) return;
      // one that can't be read is refused, whichever server the card is for
      if(!host) return refuseUnread(fragment);
      if(host === DEFAULT_SERVER_HOST) return forTeagram(release && fragment);
      else if(!asked(fragment)) {
        if(!card) missed = true;
        else if(release || !card.view.gone) onOtherLink(host, fragment);
      }
    };
    linkPending = readLinkHost(fragment).then(read, (error) => {
      reportUnreadLink(error);
      // Whose link it is can't be told, so on another server's card it can't stay in the address.
      // Teagram's app reads it for itself, and an invite is held, which "Next" asks about
      if(own === linkCount && current() && cardHost !== DEFAULT_SERVER_HOST) return refuseUnread(fragment);
    }).finally(() => release?.(own !== linkCount)).catch(reportUnreadLink);
  }

  async function refuseUnread(fragment: string) {
    // an app on screen reads a link for itself, but no invite that is on its way elsewhere
    if(!card || card.view.gone && !isPrivateUsernameInviteForElsewhere(fragment)) return;
    cancelPressed();
    await dependencies.dropWaitingLink(cardHost, true, fragment);
    if(!card.view.gone) card.view.patch({refused: refusedLine(cardHost)});
  }

  // until every link opened so far is read and, when it has to be, dropped
  async function settleLinks() {
    let settled: Promise<unknown>;
    while(settled !== linkPending) await (settled = linkPending);
  }

  // answers `true` when there was nothing to drop
  async function refuseLink(host: string) {
    const own = linkCount;
    const {hash} = location;
    // one captured from here on is a newer link's, which handles it
    const held = getCapturedPrivateUsernameInvite();
    const unreadable = hash.startsWith('#~') && await isUnreadableLink(hash);
    if(own !== linkCount) return;
    let dropped: boolean | void;
    try {
      dropped = await dependencies.dropWaitingLink(host, unreadable);
    } catch(error) {
      reportUnreadLink(error);
      if(own !== linkCount) return;
      // whose link it is can't be told: it goes, or the server would be contacted with it held
      try {
        await dependencies.dropWaitingLink(host, true, held);
      } catch(error) {
        console.error('Could not drop the waiting link on the second try', error);
        if(own !== linkCount) return;
        if(held !== undefined && getCapturedPrivateUsernameInvite() === held) dropPrivateUsernameInvite(held);
        refuseServerLink('Teagram.Server.LinkUnopened', host);
        if(!card.view.gone) card.view.patch({refused: refusedLine(host)});
        // not a newer link that stands there by now
        if(hash.startsWith('#~') && location.hash === hash) {
          history.replaceState(history.state, '', `${location.pathname}${location.search}`);
        }
        return;
      }
    }
    if(!card.view.gone) card.view.patch({refused: refusedLine(host)});
    return dropped === false;
  }

  // An invite leaves the address as it is captured: a link that stays there is newer, and replaces it at
  // once, as the app's form may mount while that link is still being read
  function dropOlderInvite() {
    // with none held there is nothing to drop, and a tab's other pending invite stays marked. Behind the
    // passcode lock no form has taken it yet
    const older = getCapturedPrivateUsernameInvite();
    if(older !== undefined && card && !card.view.replaced) dropPrivateUsernameInvite(older);
  }

  function readAddressLink(forTeagram: (held?: string) => unknown = () => linkOpened()) {
    if(!location.hash.startsWith('#~')) return;
    dropOlderInvite();
    whenRead(location.hash, forTeagram);
  }

  // A link opened just now is the latest action: what waits to be sent is taken back before the link is
  // read, as the app's form may mount, and send it, while that still goes on
  function readOpenedLink() {
    if(!location.hash.startsWith('#~')) return;
    cancelPressed();
    readAddressLink();
  }

  subscribeToCapturedPrivateUsernameInviteFragment((fragment) => {
    cancelPressed();
    whenRead(fragment, (held) => linkOpened(true, held));
  });
  // a navigation fires `popstate` and then `hashchange`, one the app intercepts only the first
  let popped: string;
  window.addEventListener('popstate', () => {
    // another server's app refuses its own, and clears its copy of the address (`refuseOpenedLinks`).
    // Only the card can take back what it still waits to send, and drop the invite it holds
    if(appHost && appHost !== DEFAULT_SERVER_HOST) {
      if(location.hash.startsWith('#~')) {
        cancelPressed();
        dropOlderInvite();
      }
      return;
    }
    popped = location.hash;
    readOpenedLink();
  });
  window.addEventListener('hashchange', () => {
    const read = popped === location.hash;
    popped = undefined;
    if(!read) readOpenedLink();
  });

  // What no handler took: a link opened while the card's chunk or its strings loaded. One for
  // Teagram's server is acted on only when it is newer than startup, and is otherwise its app's
  function readMissedLink(newer: boolean) {
    const forTeagram = (held?: string) => newer ? linkOpened(false, held) : undefined;
    const invite = getCapturedPrivateUsernameInvite();
    if(location.hash.startsWith('#~')) readAddressLink(forTeagram);
    else if(invite) whenRead(invite, forTeagram);
    missed = addressed = false;
  }

  async function getCard() {
    if(card) return card;
    const text = await loadBootText();
    const view = createBootSignInCard(text, {
      submit: () => onSubmit(),
      createAccount: () => onCreateAccount(),
      cancel: () => onCancel(),
      foot: () => onFoot(),
      hostInput: () => onHostInput()
    });
    return card = {view, text};
  }

  // the latest action wins: an older one can then save, pin, reload or open nothing
  function begin(): Attempt {
    controller?.abort();
    const own = controller = new AbortController();
    return {signal: own.signal, current: () => !own.signal.aborted && controller === own};
  }

  function refusedLine(host: string): BootCardState['refused'] {
    const key = getRefusedServerLink(host);
    return key && {key, args: [bold(host)]};
  }

  // a link that is opened after a refused one is the latest action: the line about that one is over
  function dismissRefusedLine() {
    dismissRefusedServerLink();
    if(!card.view.gone) card.view.patch({refused: undefined});
  }

  const otherServerLink = (): BootCardState['foot'] => addingAccount() ? undefined : 'Teagram.Server.UseAnother';

  // The choice, written under the lock. `keep` stores what has to survive the reload, before anything
  // else is. Answers a server another tab saved meanwhile, which is followed instead
  async function writeChoice(attempt: Attempt, host: string, id: string, server: DiscoveredServer, baseline: string, keep?: () => boolean) {
    let followed = '';
    await withChoiceLock(async() => {
      if(!attempt.current()) return;
      followed = savedElsewhere(baseline, host);
      if(followed) return;
      // first: a profile saved over a worker that stayed would pass for the active one on a retry
      if((read(ACTIVE_SERVER_ID_KEY) || 'default') !== id || controlledByAnotherServer(id)) {
        await dependencies.unregisterServiceWorkers();
      }
      // a link that arrived while this one waited for its turn may replace it
      await settleLinks();
      if(!attempt.current()) return;
      if(keep && !keep()) throw new Error('Could not keep the username');
      writeSavedServer(host, id, server);
    });
    return followed;
  }

  // "Next" or "Create account" is taken back after its name was stored for a reload. The card says so
  // when the name can't be kept
  function takeBackCarriedPress(host: string) {
    if(cancelCarriedPress(host)) card.view.patch({error: {key: 'Teagram.Server.SaveFailed'}});
  }

  // The server passed and the app did not load, say after a release replaced its files. A failed
  // import is not fetched again, so "Try again" reloads into the app.
  // `fixed` when there is no other server to choose: the reload then only checks this one anew
  function showLoadFailure(host: string, submitted: () => boolean, fixed?: boolean) {
    const {view} = card;
    const own = isOwnServerHost(host);
    // an invite from a link lives only in this document, so the reload drops it
    const invite = getCapturedPrivateUsernameInvite() !== undefined;
    // the name as it was sent: one edited since stays a draft
    let sent = submitted() ? view.username : '';
    cancelPressed = () => {
      sent = '';
      takeBackCarriedPress(host);
    };
    onSubmit = () => {
      if(fixed) {
        location.reload();
        return;
      }
      if(!(sent && view.username === sent ? storeUsernameToSubmit : storeUsernameDraft)(host, view.username)) {
        view.patch({error: {key: 'Teagram.Server.SaveFailed'}});
        return;
      }
      try {
        sessionStorage.setItem(SERVER_READY_KEY, host);
      } catch(error) {
        // without it the reload checks the server on the card first, and still loads the app
        console.error('Could not remember the checked server', error);
      }
      location.reload();
    };
    onFoot = () => leaveForServerField(host, view.username);
    onCreateAccount = onCancel = onHostInput = () => {};
    onLink = onOtherLink = () => cancelPressed();
    view.update({
      createAccount: false,
      foot: fixed ? undefined : otherServerLink(),
      serverLine: own ? undefined : host,
      retry: true,
      error: {key: invite ? 'Teagram.Server.LoadFailedInvite' : 'Teagram.Server.LoadFailed'}
    });
    view.show();
  }

  async function startApp(host: string, id: string, discovered: DiscoveredServer, submitted: () => boolean) {
    appHost = host;
    if(routedInvite && isInvite(routedInvite)) dropPrivateUsernameInvite(routedInvite);
    try {
      await dependencies.startApp(host, id, discovered);
    } catch(error) {
      console.error('Could not load the app', error);
      showLoadFailure(host, submitted);
    }
  }

  /* ---------- Teagram's own server ---------- */

  // T1, T4, T5 and T6: the page connects by itself, and says so only in answer to a press.
  // `baseline` is the choice the page started with; another tab may have saved one since
  // `signedIn` when the browser has an account on `host`: the card then has nothing to ask for
  async function own(host: string, options: {pressed?: boolean, delay?: number, register?: boolean, submit?: boolean, baseline?: string, resume?: boolean, signedIn?: boolean} = {}) {
    const {view} = await getCard();
    const attempt = begin();
    const initialChoice = options.baseline ?? read(SERVER_CHOICE_KEY);
    let submit = !!options.submit;
    let register = !!options.register;
    cardHost = host;
    // what the card held before it reloaded the page: the name "Next" sent, else a draft
    let lost = '';
    if(options.resume) {
      // a link that arrived while this chunk loaded is newer than what was carried
      if(missed) lost = cancelCarriedPress(host);
      const sent = takeUsernameToSubmit(host);
      // taken in any case, so that a held one is not left to come back later
      const draft = takeUsernameDraft(host);
      view.username = sent || draft;
      submit ||= !!sent;
    }
    let connected = false;
    const unreadable = isChoiceUnreadable();
    // as at startup: under server.teagram.io, each link is checked, and only one without a host stays
    const refuses = unreadable || host !== DEFAULT_SERVER_HOST;
    const base = (): BootCardState => ({createAccount: false, foot: otherServerLink(), refused: refusedLine(host)});
    const waiting = () => view.update({...base(), busy: 'Teagram.Server.Connecting', usernameReadOnly: submit, locked: submit});
    // the name "Next" was waiting to send when the connection failed
    let unsent = '';
    const offerRetry = (key: BootShellString) => {
      unsent = submit ? view.username : '';
      view.update({...base(), retry: true, error: {key}});
      view.show();
    };
    cancelPressed = () => {
      submit = register = false;
      unsent = '';
      takeBackCarriedPress(host);
      view.patch({usernameReadOnly: false, locked: false});
    };

    onSubmit = () => {
      if(view.state.retry) {
        // a failed connection does not take back "Next" or "Create account", an edit of the name does
        const submit = !!unsent && view.username === unsent;
        // another server that could not be read before is gone to by a new start
        if(unreadable && savedOtherServer()) {
          location.reload();
          return;
        }
        restartLinkTime();
        void own(host, {pressed: true, register, submit, baseline: unreadable ? undefined : initialChoice}).catch(reportUnchanged);
        return;
      }
      submit = true;
      waiting();
    };
    onFoot = () => {
      // the app is already on its way: it can only be left the way it is left from the app
      if(connected) {
        leaveForServerField(host, view.username);
        return;
      }
      // after a failed switch the field is over the server saved, never over `host`
      void change(savedOtherServer() || DEFAULT_SERVER_HOST, initialChoice).catch(reportUnchanged);
    };
    onCreateAccount = onCancel = onHostInput = () => {};
    onOtherLink = (_linkHost, fragment) => {
      // too late to stop the app, which can't be counted on to ask: signed out, it reads no link
      if(connected) {
        cancelPressed();
        void routeElsewhere(fragment).catch(reportUnopened);
        return;
      }
      // A newer link ends a switch that is under way: what connects then is the exact server saved,
      // and `host` only when there is none
      const saved = savedOtherServer() || (read(SERVER_CHOICE_KEY) ? DEFAULT_SERVER_HOST : host);
      // the name was typed for `host`, and goes to no other server
      if(saved !== host) view.username = '';
      // A switch the visitor has under way goes back to the field of the server saved. One that
      // another tab saved during this connection is connected to, as Teagram's own is below
      const teagram = isOwnServerHost(saved);
      if(!teagram && !savedElsewhere(initialChoice, host)) {
        begin();
        void change(saved).then(() => routeElsewhere(fragment))
        .catch((error) => console.error('Could not open the link', error));
        return;
      }
      // It stops this attempt before it saves or opens anything. The card keeps the typed name, and
      // "Next" starts again
      const stopped = begin();
      const connect = (pressed?: boolean) => {
        const connecting = teagram ? own(saved, {pressed, submit: pressed, baseline: initialChoice, signedIn: options.signedIn}) :
          openSaved(saved, 0, saved);
        void connecting.catch((error) => console.error('Could not connect after the link', error));
      };
      onSubmit = () => connect(true);
      view.update(base());
      // Nothing else would connect: it does once the link is answered, which takes it out of the
      // address. One still there would be asked about again. In this document, without a reload: an
      // invite opened on its server may still be handed over from here
      void routeElsewhere(fragment).then(async() => {
        // a newer link may have closed the question
        await settleLinks();
        if(!stopped.current() || location.hash === fragment) return;
        connect();
      }).catch((error) => console.error('Could not open the link', error));
    };
    onLink = (opened) => {
      // not for one that waited since before this server was picked: the pick is newer
      if(opened) {
        cancelPressed();
        // one another tab saved during this connection is followed, as when the connection finds it
        const elsewhere = !connected && savedElsewhere(initialChoice, host);
        if(elsewhere) {
          begin();
          void follow(elsewhere).catch((error) => console.error('Could not follow the saved server', error));
          return;
        }
        // a switch to this server is under way while another is saved: the link ends it, and is the
        // saved server's to open or refuse
        const saved = savedOtherServer() || DEFAULT_SERVER_HOST;
        if(!connected && saved !== host) {
          begin();
          view.username = '';
          const back = isOwnServerHost(saved) ? own(saved, {pressed: true, baseline: initialChoice}) : change(saved);
          void back.catch((error) => console.error('Could not go back to the saved server', error));
          return;
        }
      }
      const take = () => {
        // the link is meant for this server; what was typed before it is not sent with it
        view.username = '';
        if(view.state.retry || !attempt.current()) void own(host, {pressed: true, baseline: initialChoice}).catch(reportUnchanged);
      };
      if(!refuses) {
        take();
        return;
      }
      const at = controller;
      linkPending = refuseLink(host).then((stays) => {
        // not when something newer has taken over
        if(!stays || unreadable || host !== HOSTLESS_LINK_HOST || controller !== at) return;
        dismissRefusedLine();
        // one that waited since before is not a press
        if(opened) take();
      }).catch(reportUnreadLink);
    };

    if(options.pressed || submit) waiting();
    // a card to sign in on would read as being signed out
    else if(options.signedIn) view.update({...base(), busy: 'Teagram.Server.Connecting', usernameReadOnly: true});
    else view.update(base());
    if(lost || options.resume && isUsernameUnread()) view.patch({error: {key: 'Teagram.Server.SaveFailed'}});
    view.show(options.delay);
    dependencies.setServerSelectionPolicy();
    // under server.teagram.io, one that waits and is not opened there is dropped before it is contacted
    if(refuses) readMissedLink(true);
    // otherwise the app reads what is there, unless it was opened while the card loaded: that one is
    // read now, as the app drops an invite for another server
    else if(missed || addressed) readMissedLink(false);

    try {
      // no server is contacted while a link that has to be dropped is still in the address
      await settleLinks();
      if(!attempt.current()) return;
      // nothing goes to Teagram's, or over a saved server, while that one can't be read
      if(unreadable) {
        offerRetry('Teagram.Server.SaveFailed');
        return;
      }
      // a link still being read may replace this attempt, which then pins nothing
      const profile = await resolveServerProfile(host, fetch, attempt.signal, settleLinks);
      if(!attempt.current()) return;
      await settleLinks();
      if(!attempt.current()) return;
      if(!await dependencies.probeWebSocket(profile.server.target.endpoint, attempt.signal)) {
        throw new ServerUnreachableError('The WebSocket probe failed');
      }
      await settleLinks();
      if(!attempt.current()) return;

      // Another tab may have saved a server while this one was connecting: follow it.
      let followed: string;
      try {
        followed = await writeChoice(attempt, host, profile.id, profile.server, initialChoice);
      } catch(error) {
        if(!attempt.current()) return;
        // the browser failed here, not the server
        console.error('Could not save server choice', error);
        offerRetry('Teagram.Server.SaveFailed');
        return;
      }
      if(!attempt.current()) return;

      if(followed) {
        await follow(followed);
        return;
      }

      // The previous server's worker still controls this page: only a reload drops it. Once: a page
      // that was just reloaded goes on, as the app refuses such a worker itself. So does one that
      // holds an invite for this server, whose app does not reload to drop the worker
      if(!options.resume && !holdsInviteFor(host) && controlledByAnotherServer(profile.id)) {
        await reloadOnceHandedOver((unedited) => {
          if(!(submit && unedited ? storeUsernameToSubmit : storeUsernameDraft)(host, view.username)) return false;
          try {
            if(register) sessionStorage.setItem(SERVER_REGISTER_AFTER_SELECTION_KEY, host);
            sessionStorage.setItem(SERVER_READY_KEY, host);
          } catch(error) {
            console.error('Could not prepare the reload', error);
            cancelCarriedPress(host);
            return false;
          }
          return true;
        });
        return;
      }

      if(register) sessionStorage.setItem(SERVER_REGISTER_AFTER_SELECTION_KEY, host);
      connected = true;
      view.handOver(() => submit, () => showLoadFailure(host, () => submit));
      await startApp(host, profile.id, profile.server, () => submit);
    } catch(error) {
      if(!attempt.current()) return;
      // the card is already handing over to the app
      if(connected) {
        console.error('Could not load the app', error);
        showLoadFailure(host, () => submit);
        return;
      }
      reportOwnServerError(error);
      // a server another tab saved meanwhile is followed: a retry would keep the link for this one
      const elsewhere = savedElsewhere(initialChoice, host);
      if(elsewhere) {
        await follow(elsewhere);
        return;
      }
      const discovery = discoveryErrorKey(host, error);
      // the lines about "this server" and its address don't fit a server the visitor never named
      const told = ['Teagram.Server.OwnKeyMismatch', 'Teagram.Server.PinUnavailable', 'Teagram.Server.LoadFailed',
        'Teagram.Server.SaveFailed'];
      offerRetry(told.includes(discovery) ? discovery : 'Teagram.Server.OwnUnreachable');
    }
  }

  function leaveForServerField(host: string, username: string) {
    const failed = () => card.view.patch({error: {key: 'Teagram.Server.SaveFailed'}});
    if(!storeUsernameDraft(host, username)) {
      failed();
      return;
    }
    try {
      sessionStorage.setItem(SERVER_CHANGE_KEY, host);
    } catch(error) {
      console.error('Could not prepare server change', error);
      failed();
      return;
    }
    location.reload();
  }

  /* ---------- the server field ---------- */

  // S1 to S14. `saved` is the server this browser keeps until another one is connected.
  async function field(options: {
    saved?: string,
    value?: string,
    // S8: changing away from a connected other server
    cancel?: boolean,
    // a linked server: the host is fixed
    fixed?: boolean,
    onSelected?: OnSelected,
    delay?: number,
    // the choice as the page had it before this field: see `own`
    baseline?: string
  }) {
    const {view, text} = await getCard();
    const {saved, fixed, onSelected} = options;
    const initialChoice = options.baseline ?? read(SERVER_CHOICE_KEY);
    // the host in the field can't be changed: a linked server's tab, or one that adds an account
    const pinned = fixed || addingAccount();
    cardHost = saved || DEFAULT_SERVER_HOST;
    // a linked tab for Teagram's server shows neither of its names: no field, and errors on the card
    const unnamed = !!fixed && isOwnServerHost(saved);
    // the host being checked, until it connects or is refused
    let checking = '';
    // what "Next" or "Create account" asked for last: "Try again" asks for no more than that
    let asked = NOT_PRESSED;
    // the saved choice as the check under way found it
    let checkedFrom = '';
    // "Try again" reloads after a failed import, which is not fetched again
    let reloadToRetry = false;
    // a newer link for another server arrived while the app was loading: the pressed name is not sent
    let superseded = false;

    const idle = (): BootCardState => ({
      field: unnamed ? undefined : pinned ? 'readOnly' : 'entry',
      createAccount: pinned ? undefined : !!view.host.trim(),
      cancel: options.cancel,
      foot: pinned ? undefined : 'Teagram.Server.UseTeagram',
      refused: refusedLine(saved || DEFAULT_SERVER_HOST)
    });

    // a saved address while it is checked: the link under it frees it, and leads nowhere else yet
    const locked = (state: BootCardState): BootCardState =>
      ({...state, field: 'readOnly', foot: state.foot ? 'Teagram.Server.UseAnother' : undefined});

    const fail = (key: BootShellString, retry?: boolean, args?: (string | Node)[]) => {
      checking = '';
      // the lines about "this server" ask the visitor to check an address they never typed
      const own = /\.(Unreachable|Unsupported|WebSocketFailed)$/.test(key) ? 'Teagram.Server.OwnUnreachable' : key;
      view.update(unnamed ? {...idle(), error: {key: own}, retry: true} : {...idle(), fieldError: {key, args}, retry});
      view.show();
      if(!pinned) view.focusHost();
    };

    function failDiscovery(host: string, error: unknown) {
      const key = discoveryErrorKey(host, error);
      // every line that says "Try again" comes with the button
      fail(key, ['Teagram.Server.Unreachable', 'Teagram.Server.OwnKeyMismatch', 'Teagram.Server.LoadFailed',
        'Teagram.Server.SaveFailed'].includes(key));
    }

    async function confirmFirstUse(server: DiscoveredServer, attempt: Attempt) {
      return showBootDialog({
        title: text('Teagram.Server.ConfirmTitle'),
        body: [
          paragraph(text('Teagram.Server.ConfirmText', bold(server.host))),
          createServerEndpointBlock('Advertised WSS endpoint', server.target.endpoint),
          fingerprintBlock(text('Teagram.Server.Fingerprint'), server.spkiFingerprint),
          paragraph(text('Teagram.Server.ConfirmNote'))
        ],
        action: text('Teagram.Server.Confirm'),
        cancel: text('Cancel'),
        signal: attempt.signal
      });
    }

    // S9 then S10; nothing is deleted before the second one is accepted
    async function replaceIdentity(server: DiscoveredServer, pin: ServerPin, attempt: Attempt, pressed: Pressed, baseline: string) {
      view.update({...idle(), busy: 'Teagram.Server.Checking', locked: true, usernameReadOnly: !!pressed.name});
      view.show();
      const proceed = await showBootDialog({
        title: text('Teagram.Server.IdentityTitle'),
        body: [...identityChange(text, server, pin), paragraph(text('Teagram.Server.IdentityCancel'))],
        action: text('Teagram.Server.IdentityContinue'),
        cancel: text('Cancel'),
        vertical: true,
        signal: attempt.signal
      });
      if(!attempt.current()) return;
      const confirmed = proceed && await showBootDialog({
        title: text('Teagram.Server.DeleteTitle'),
        body: [paragraph(text('Teagram.Server.DeleteText', bold(server.host)))],
        action: text('Teagram.Server.DeleteConfirm'),
        cancel: text('Cancel'),
        danger: true,
        vertical: true,
        signal: attempt.signal
      });
      if(!attempt.current()) return;
      if(!confirmed) {
        fail('Teagram.Server.KeyMismatch');
        return;
      }

      try {
        const id = getServerProfileId(server.host, server.id);
        await dependencies.unregisterServiceWorkers(id);
        await forgetServer(server.host, id);
      } catch(error) {
        console.error('Could not delete saved server data', error);
        if(attempt.current()) fail('Teagram.Server.DeleteFailed');
        return;
      }
      if(!attempt.current()) return;
      await check(server.host, pressed, baseline);
    }

    // Nothing is saved, and no name kept to be sent, until the page can reload: a card that stays
    // for an invite has changed nothing, so it can still be left for the server saved
    async function save(host: string, server: DiscoveredServer, attempt: Attempt, pressed: Pressed, baseline: string) {
      await reloadOnceHandedOver(async(unedited) => {
        try {
          const id = getServerProfileId(host, server.id);
          const followed = await writeChoice(attempt, host, id, server, baseline, () => {
            if(!(unedited ? keepUsername(host, pressed) : storeUsernameDraft(host, view.username))) return false;
            // the session is written first: storage that refuses it leaves the saved choice as it was
            sessionStorage.setItem(SERVER_READY_KEY, host);
            if(unedited && pressed.register) sessionStorage.setItem(SERVER_REGISTER_AFTER_SELECTION_KEY, host);
            return true;
          });
          if(!attempt.current() || followed) {
            takeUsernameToSubmit(host);
            if(followed && attempt.current()) await follow(followed);
            return;
          }
          return true;
        } catch(error) {
          // a name kept for "Next" is not sent when the switch never happened, and no reload takes
          // the server for a checked one
          cancelCarriedPress(host);
          try {
            sessionStorage.removeItem(SERVER_READY_KEY);
          } catch(error) {
            console.error('Could not forget the checked server', error);
          }
          if(!attempt.current()) return;
          console.error('Could not save server choice', error);
          return false;
        }
      });
    }

    // for the app's card: the name "Next" sent, else what is typed, as a draft
    function keepUsername(host: string, {register, name}: Pressed) {
      return !register && name ? storeUsernameToSubmit(host, name) : storeUsernameDraft(host, view.username);
    }

    // Another server: discovery, its key by pin, the WebSocket probe, then the choice.
    // `baseline` is the choice as it was when this check was asked for; `dropping` is a waiting link
    // on its way out, which the server must not be contacted before
    async function check(host: string, pressed = NOT_PRESSED, baseline = read(SERVER_CHOICE_KEY), dropping?: Promise<unknown>, lockHost?: boolean) {
      const attempt = begin();
      checking = host;
      checkedFrom = baseline;
      reloadToRetry = false;
      const working = () => lockHost ? locked(idle()) : idle();
      view.update({...working(), busy: 'Teagram.Server.Checking', usernameReadOnly: !!pressed.name});
      if(dropping) {
        try {
          await dropping;
        } catch(error) {
          if(!attempt.current()) return;
          reportUnreadLink(error);
          reloadToRetry = true;
          // a link held in memory is lost with the reload
          const invite = getCapturedPrivateUsernameInvite() !== undefined;
          fail(invite ? 'Teagram.Server.LoadFailedInvite' : 'Teagram.Server.LoadFailed', true);
          return;
        }
        if(!attempt.current()) return;
      }

      // no server is contacted while a link that has to be dropped is still in the address
      await settleLinks();
      if(!attempt.current()) return;

      // a server another tab saved while this one did not connect is followed: a retry would take it
      // for the choice it started from, and save this one over it
      const followedElsewhere = async() => {
        const elsewhere = !onSelected && savedElsewhere(baseline, host);
        if(elsewhere) await follow(elsewhere);
        return !!elsewhere;
      };

      let profile: Awaited<ReturnType<typeof resolveServerProfile>>;
      try {
        profile = await resolveServerProfile(host, fetch, attempt.signal, settleLinks);
      } catch(error) {
        if(!attempt.current()) return;
        console.error('Server discovery failed', error);
        if(await followedElsewhere()) return;
        failDiscovery(host, error);
        return;
      }
      // a link still being read may replace this check, which then asks, pins and probes nothing
      await settleLinks();
      if(!attempt.current()) return;

      const {server, pin, pinState} = profile;
      if(pinState === 'mismatch') {
        void (window as any).__TEAGRAM_REJECT_PRIVATE_USERNAME_INVITE_HANDOFF__?.('server-identity-mismatch');
        await replaceIdentity(server, pin, attempt, pressed, baseline);
        return;
      }

      if(pinState === 'first-use') {
        if(!navigator.locks) {
          fail('Teagram.Server.PinUnavailable');
          return;
        }
        // nothing is asked about a fingerprint that could not be kept
        if(!canReadServerPins()) {
          if(await followedElsewhere()) return;
          fail('Teagram.Server.SaveFailed', true);
          return;
        }
        view.show();
        const confirmed = await confirmFirstUse(server, attempt);
        await settleLinks();
        if(!attempt.current()) return;
        if(!confirmed) {
          checking = '';
          view.update(idle());
          if(!pinned) view.focusHost();
          return;
        }
        try {
          await writeServerPin(server, attempt.signal, settleLinks);
        } catch(error) {
          console.error('Could not safely pin server fingerprint', error);
          if(attempt.current()) fail('Teagram.Server.SaveFailed');
          return;
        }
        if(!attempt.current()) return;
      }

      await settleLinks();
      if(!attempt.current()) return;

      view.update({...working(), busy: 'Teagram.Server.Connecting', locked: true, usernameReadOnly: !!pressed.name});
      const reachable = await dependencies.probeWebSocket(server.target.endpoint, attempt.signal);
      await settleLinks();
      if(!attempt.current()) return;
      if(!reachable) {
        if(await followedElsewhere()) return;
        fail('Teagram.Server.WebSocketFailed', true, [location.origin]);
        return;
      }

      // a linked server's tab records its own profile, also for the server that is already active
      if(onSelected) {
        if(!keepUsername(host, pressed)) {
          fail('Teagram.Server.SaveFailed');
          return;
        }
        const switched = await onSelected(host);
        if(!attempt.current()) return;
        if(switched instanceof OwnServerKeyError) failDiscovery(host, switched);
        else if(switched === false) fail('Teagram.Server.Unreachable', true);
        return;
      }

      // before anything is written or a worker dropped for this one
      const elsewhere = savedElsewhere(baseline, host);
      if(elsewhere) {
        await follow(elsewhere);
        return;
      }

      // a saved server that is still the active one connects in place: a reload would give the
      // page a new client id and drop what the service worker holds for it
      if(saved === host && pinState === 'match' && !options.cancel && read(ACTIVE_SERVER_ID_KEY) === profile.id &&
        !controlledByAnotherServer(profile.id)) {
        try {
          storeSavedServerTarget(server);
          if(pressed.register) sessionStorage.setItem(SERVER_REGISTER_AFTER_SELECTION_KEY, host);
        } catch(error) {
          console.error('Could not save server choice', error);
          fail('Teagram.Server.SaveFailed', true);
          return;
        }
        const send = () => !superseded && !pressed.register && !!pressed.name;
        view.handOver(send, () => showLoadFailure(host, send));
        await startApp(host, profile.id, server, send);
        return;
      }
      await save(host, server, attempt, pressed, baseline);
    }

    // "Try again" sends a name only as it was pressed with: one edited since, or typed after a check
    // the page started by itself, stays a draft
    function press(register: boolean): Pressed {
      return asked = {register, name: !view.state.retry || view.username === asked.name ? view.username : ''};
    }

    async function submit(register: boolean) {
      const pressed = press(register);
      const cleaned = cleanServerHost(view.host);
      let host: string;
      try {
        host = normalizeServerHost(cleaned);
      } catch(error) {
        view.host = cleaned;
        fail(selectionError(error));
        return;
      }
      view.host = host;

      if(options.cancel && host === saved) {
        restore(pressed);
        return;
      }
      if(isOwnServerHost(host)) {
        await own(host, {pressed: true, submit: !register && !!pressed.name, register});
        return;
      }
      // "Try again" is still the attempt begun under that choice
      const baseline = view.state.retry ? checkedFrom : undefined;
      await check(host, pressed, baseline, dependencies.dropWaitingLink(host));
    }

    // S8 back to S7: the saved server, as it was. "Next" or "Create account" pressed with its host
    // unchanged goes back with it, for a visitor who still has to sign in.
    function restore({register, name}: Pressed = NOT_PRESSED) {
      begin();
      const send = !register && !!name;
      if(!(send ? storeUsernameToSubmit(saved, name) : storeUsernameDraft(saved, view.username))) {
        fail('Teagram.Server.SaveFailed');
        return;
      }
      try {
        if(register) sessionStorage.setItem(SERVER_REGISTER_AFTER_SELECTION_KEY, saved);
        sessionStorage.setItem(SERVER_READY_KEY, saved);
        sessionStorage.setItem(SERVER_RESTORE_FOCUS_KEY, '1');
      } catch(error) {
        console.error('Could not prepare server restore', error);
        cancelCarriedPress(saved);
        fail('Teagram.Server.SaveFailed');
        return;
      }
      location.reload();
    }

    const checkFixed = async(pressed?: Pressed) => {
      await check(saved, pressed);
      if(!view.state.retry) onGivenUp();
    };

    const submitCard = () => {
      if(view.state.retry && reloadToRetry) location.reload();
      else if(fixed) void checkFixed(press(false)).catch(reportUnchanged);
      else void submit(!!view.state.retry && asked.register).catch(reportUnchanged);
    };
    onSubmit = submitCard;
    // `asked` is what the check under way holds, so this takes the press back from it too
    cancelPressed = () => {
      asked.name = '';
      asked.register = false;
      takeBackCarriedPress(saved);
      view.patch({usernameReadOnly: false});
    };
    onCreateAccount = () => void submit(true).catch(reportUnchanged);
    onCancel = () => restore();
    onFoot = () => {
      if(view.state.foot === 'Teagram.Server.UseAnother') {
        onHostInput();
        view.focusHost(true);
        return;
      }
      const host = saved && isOwnServerHost(saved) ? saved : DEFAULT_SERVER_HOST;
      try {
        sessionStorage.setItem(SERVER_RESTORE_FOCUS_KEY, '1');
      } catch(error) {
        console.error('Could not keep the focus for the reload', error);
      }
      void own(host, {pressed: true}).catch(reportUnchanged);
      view.focusFoot();
    };
    onHostInput = () => {
      begin();
      // a switch that stayed on this card waits to reload into its server: that is over, and so is
      // what was to be sent there
      if(checking) cancelCarriedPress(checking);
      checking = '';
      onSubmit = submitCard;
      view.update(idle());
    };
    onLink = (opened) => {
      if(fixed) return;
      const teagram = () => {
        // Teagram's server's link: what was typed or is being checked for another server is over
        view.username = view.host = '';
        void own(saved || DEFAULT_SERVER_HOST, {pressed: true, baseline: initialChoice}).catch(reportUnchanged);
      };
      const unreadable = isChoiceUnreadable();
      // another server is saved, or which one is can't be read
      if(saved && saved !== DEFAULT_SERVER_HOST || unreadable) {
        // a change to another server that is under way is over: the link must not end up there
        if(checking && checking !== saved) {
          begin();
          takeUsernameToSubmit(checking);
          checking = '';
          view.username = '';
          view.host = options.value || '';
          view.update(idle());
        }
        if(opened) cancelPressed();
        const at = controller;
        linkPending = refuseLink(saved || DEFAULT_SERVER_HOST).then((stays) => {
          if(!stays || unreadable || saved !== HOSTLESS_LINK_HOST || controller !== at) return;
          dismissRefusedLine();
          teagram();
        }).catch(reportUnreadLink);
        return;
      }
      teagram();
    };

    // A link for a third server is newer than the check under way, which stops, and says where to go.
    // The saved server is checked again once it is answered, as in `own`. A linked server's tab keeps
    // its check: what is in its address is its app's
    onOtherLink = (host, fragment) => {
      // a new server ends in a reload, which would lose an invite, so one naming it is asked about first
      const invited = !!checking && checking !== saved && isInvite(fragment);
      if(!invited && (checking === host || !checking && host === saved || fixed && checking === saved)) return;
      // too late to stop the app, which can't be counted on to ask: signed out, it reads no link
      if(appHost) {
        superseded = true;
        void routeElsewhere(fragment).catch(reportUnopened);
        return;
      }
      const resume = !!saved && checking === saved;
      // not as it is now: a server another tab saves meanwhile is followed, not overwritten
      const baseline = checkedFrom;
      const stopped = checking ? begin() : undefined;
      if(stopped) {
        checking = '';
        view.update(idle());
      }
      void routeElsewhere(fragment).then(() => {
        if(resume && stopped.current() && location.hash !== fragment) {
          return check(saved, NOT_PRESSED, baseline, undefined, true).catch(reportUnchanged);
        }
      }, reportUnopened);
    };

    begin();
    view.host = options.value || '';
    view.update(idle());
    dependencies.setServerSelectionPolicy();
    // A linked server's tab carries its app's own link in the address. With another server saved,
    // startup leaves no link for Teagram's server behind, so one found here is newer. With
    // server.teagram.io saved it leaves one without a host, as with web.teagram.io
    const other = savedOtherServer();
    if(!fixed) readMissedLink(!!other && other !== HOSTLESS_LINK_HOST || isChoiceUnparseable() || isChoiceUnreadable() || missed);
    return {view, check, checkFixed, locked: () => locked(idle()), failDiscovery, show: () => view.show(options.delay)};
  }

  // "Use another server", before the app or from it: S1 from Teagram's server, S8 from another one
  // that was connected. One that never was is checked again, with no "Cancel"
  async function change(saved?: string, baseline?: string) {
    changing = true;
    const other = !!saved && !isOwnServerHost(saved);
    const {view} = await field({saved, value: other ? saved : '', cancel: other && saved === connectedHost, baseline});
    if(saved && !view.username) view.username = takeUsernameDraft(saved);
    if(isUsernameUnread()) view.patch({error: {key: 'Teagram.Server.SaveFailed'}});
    view.show();
    view.focusHost(true);
  }

  // another saved server that did not connect at once: S7 behind "Checking…", S4 or S9.
  // `baseline` is the choice the page started with
  async function openSaved(host: string, delay: number, baseline?: string) {
    const {view, check, locked, show} = await field({saved: host, value: host, delay, baseline});
    const draft = takeUsernameDraft(host);
    if(draft) view.username = draft;
    view.update({...locked(), busy: 'Teagram.Server.Checking'});
    show();
    await check(host, NOT_PRESSED, baseline, undefined, true);
  }

  // the app's card takes over from one that was shown for an error, on a site or a tab whose server is
  // fixed
  function release() {
    card?.view.handOver(() => false, () => showLoadFailure(cardHost, () => false, true));
  }

  return {
    own,

    // once every link opened so far is read
    linksRead: settleLinks,

    release,

    // A linked or account tab takes its invite before the app is in, and only a card can say how to get
    // it back. This one stands by, unseen, until the app's first card is up
    async standBy(host: string) {
      await getCard();
      cardHost = host;
      // one opened before this card listened: an invite leaves the address as it is captured, so a
      // link still there is newer than the one held
      const held = getCapturedPrivateUsernameInvite();
      if(held !== undefined && location.hash.startsWith('#~')) dropPrivateUsernameInvite(held);
      release();
    },

    change(saved?: string, baseline?: string) {
      connectedHost = saved;
      return change(saved, baseline);
    },

    saved: openSaved,

    // a tab opened for a linked server, which is not confirmed or has changed. `givenUp` once the card
    // offers no way to try that server again
    async linked(host: string, onSelected: OnSelected, refused?: OwnServerKeyError) {
      const {checkFixed, failDiscovery, show} = await field({saved: host, value: host, fixed: true, onSelected});
      show();
      return async(givenUp: () => void = () => {}) => {
        onGivenUp = givenUp;
        if(refused) failDiscovery(host, refused);
        else await checkFixed();
      };
    },

    // K1, and a tab whose server cannot be verified: the card, the reason, and "Try again". Another
    // server's `changed` key is shown over it, with nothing to accept or forget
    async blocked(host: string, key: BootShellString, retry: () => void, changed?: ChangedIdentity) {
      const {view, text} = await getCard();
      const attempt = begin();
      cardHost = host;
      // one check at a time: a late success would open a socket behind a newer one's refusal
      onSubmit = () => {
        view.update({serverLine: isOwnServerHost(host) ? undefined : host, busy: 'Teagram.Server.Connecting'});
        restartLinkTime();
        retry();
      };
      onCreateAccount = onCancel = onFoot = onHostInput = onLink = onOtherLink = cancelPressed = () => {};
      view.update({serverLine: isOwnServerHost(host) ? undefined : host, error: {key}, retry: true});
      view.show();
      if(!changed || isOwnServerHost(host)) return;
      void showBootDialog({
        title: text('Teagram.Server.IdentityTitle'),
        body: identityChange(text, changed.server, changed.pin),
        cancel: text('Cancel'),
        vertical: true,
        signal: attempt.signal
      });
    }
  };
}

export type ServerCard = ReturnType<typeof createServerCard>;
