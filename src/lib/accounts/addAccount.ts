import Modes from '@config/modes';
import animationIntersector from '@components/animationIntersector';
import appNavigationController, {NavigationItem} from '@components/appNavigationController';
import {closeAllMediaEditors} from '@components/mediaEditor/openEditors';
import PopupElement from '@components/popups/indexTsx';
import contextMenuController from '@helpers/contextMenuController';
import blurActiveElement from '@helpers/dom/blurActiveElement';
import idleController from '@helpers/idleController';
import ListenerSetter from '@helpers/listenerSetter';
import liteMode from '@helpers/liteMode';
import noop from '@helpers/noop';
import overlayCounter from '@helpers/overlayCounter';
import {doubleRaf} from '@helpers/schedulers';
import pause from '@helpers/schedulers/pause';
import {STATE_INIT} from '@config/state';
import {getAccountSwitchingTo} from '@lib/accounts/getCurrentAccount';
import {ActiveAccountNumber} from '@lib/accounts/types';
import {addAccountState, closeAddAccount} from '@lib/accounts/addAccountState';
import {createProxiedManagersForAccount} from '@lib/getProxiedManagers';
import rootScope from '@lib/rootScope';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import type {AuthFlowHost, MountAuthFlowState} from '@/pages/mountAuthFlow';

export {closeAddAccount};

/**
 * What the user asked for from outside the sign-in screens - a notification, a call's screen - is shown:
 * the screens of an account being added over the app give way to it. A navigation the app began before
 * they came finishes under them instead.
 */
/**
 * Signs in to another account over the app of this one, in the tab and without reloading it, the way
 * Android and iOS add an account: the app steps back and stays underneath as it was - the chat, its
 * scroll, a draft - with the sign-in screens of the new account over it. Back, Escape or the browser's
 * Back put the app where it was; signed in, the tab switches to the new account behind the screens
 * (switchAccount), and they give way to it.
 *
 * Until then the tab stays on its account: the sign-in reaches the new one through managers of its own,
 * and the app goes on for the account it shows - its notifications, a call.
 */
export default async function addAccount(accountNumber: ActiveAccountNumber, onCardLoadFailure?: () => void) {
  if(addAccountState.close || getAccountSwitchingTo() !== undefined) {
    return;
  }

  const self = {close: () => signingIn || close(false, false)};
  addAccountState.close = self.close;
  const page = document.getElementById('page-chats');
  // * nothing of the app behind the screens takes the focus or a click; the link that skips to the
  // * conversation stands before it
  const app = [page, document.getElementById('skip-to-content')].filter(Boolean);
  // * the menu the item was picked from has given the focus back to its button by now
  const opener = document.activeElement as HTMLElement;
  const listenerSetter = new ListenerSetter();
  // * what comes up after this stands over the screens: theirs (a confirmation of a card), or a call's
  const popupsBefore = new Set(PopupElement.POPUPS);
  let open = true, signingIn = false, authFlow: AuthFlowHost & {dispose: () => void};
  // * once the screens are gone nothing more of theirs is sent, and what was on its way is dropped
  const managers = createProxiedManagersForAccount(accountNumber, () => open, true);
  // * the initial read keeps real failures when Back closes the overlay; subsequent requests are dropped
  const initialStateManagers = createProxiedManagersForAccount(accountNumber);

  // * a popup to the app: its shortcuts (search, Saved Messages) stay off as under one
  const navigationItem: NavigationItem = {
    type: 'popup',
    onPop: () => {
      authFlow ? authFlow.back() : close();
    }
  };

  // * the chat underneath is out of sight: what arrives in it is not read until it is back
  let releaseFocus: () => void, releaseAnimations: () => void;
  const cover = (covered: boolean) => {
    overlayCounter.isOverlayActive = covered;
    app.forEach((element) => element.inert = covered);
    if(covered) {
      releaseFocus = idleController.holdFocus();
    } else {
      releaseFocus();
    }
  };

  // * the screens' own overlays go with them - a card's confirmation, the editor of the sign-up photo -
  // * and a call's panels stay: closed from elsewhere (a notification) they would be left over the app
  const closeOwnOverlays = () => {
    closeAllMediaEditors();
    PopupElement.POPUPS
    .filter((popup) => !popupsBefore.has(popup) && !popup.keepOnAccountSwitch)
    .forEach((popup) => popup.destroy());
  };

  // * the app zooms away before the screens come, and back once they have gone
  const hideApp = async() => {
    page.classList.add('main-screen-exit');
    if(!liteMode.isAvailable('animations')) {
      page.classList.add('main-screen-exiting');
      return;
    }

    await doubleRaf();
    open && page.classList.add('main-screen-exiting');
    await pause(200);
  };

  const showApp = async(instantly?: boolean) => {
    page.classList.remove('main-screen-exiting');
    if(!instantly && liteMode.isAvailable('animations')) {
      await pause(200);
    }

    page.classList.remove('main-screen-exit');
    // * what plays in it and is in sight plays again
    releaseAnimations?.();
  };

  // * back where it was opened from, the focus too - unless what closed it opens something of its own
  const close = async(instantly?: boolean, focusOpener = true) => {
    if(!open) {
      return;
    }

    open = false;
    if(addAccountState.close === self.close) addAccountState.close = undefined;
    listenerSetter.removeAll();
    appNavigationController.removeItem(navigationItem);
    closeOwnOverlays();
    if(authFlow && !instantly) {
      await authFlow.leave();
    }

    authFlow?.dispose();
    cover(false);
    if(focusOpener && Modes.a11y && opener?.isConnected && opener !== document.body) {
      opener.focus({preventScroll: true});
    }

    await showApp(instantly);
  };

  // * an account signed in to now, or one signed in already (a passkey of it): the tab switches to it
  // * behind the screens, and they go
  const openAccount = async(to: ActiveAccountNumber) => {
    if(!open || signingIn) {
      return;
    }

    signingIn = true;
    appNavigationController.removeItem(navigationItem);
    // * goes with the screens: the switch would hand the focus back to what had it
    blurActiveElement();
    let showRetryPopup: (() => void) | undefined;
    try {
      await hotReloadGuard.switchAccount(to, {
        underCover: true,
        deferRetryPopup: (show) => { showRetryPopup = show; }
      });
    } finally {
      await close();
      showRetryPopup?.();
    }
  };

  contextMenuController.close();
  cover(true);
  appNavigationController.pushItem(navigationItem);
  // * the app's account is switched from elsewhere: the screens go at once, the switch shows its own way
  listenerSetter.add(rootScope)('account_switched', () => {
    signingIn || close(true, false);
  });

  let initialStateReadFailed = false;
  let initialStateReadError: unknown;
  try {
    const statePromise = initialStateManagers.appStateManager.getState().catch((error) => {
      initialStateReadFailed = true;
      initialStateReadError = error;
      throw error;
    });
    const [state, {mountAuthFlow}] = await Promise.all([
      statePromise,
      import('@/pages/mountAuthFlow'),
      hideApp()
    ]);

    if(!open) {
      return;
    }

    // * nothing of the app plays out of sight - nor once the window is back in focus, or a popup closes
    releaseAnimations = animationIntersector.holdUnder(page);

    // * the sign-in starts where the last one of the slot stopped - but for the import of a web token: that
    // * belongs to the page opened with it, and would route its destination through the app of this account
    const resumed = state.authState;
    const authState: MountAuthFlowState = !resumed || resumed._ === 'authStateSignedIn' || resumed._ === 'authStateSignImport' ?
      STATE_INIT.authState as MountAuthFlowState :
      resumed;

    authFlow = mountAuthFlow(authState, {
      accountNumber,
      managers,
      overApp: true,
      animateEnter: true,
      back: () => close(),
      onCardLoadError: (error) => {
        console.error('add account: the sign-in screens did not open', error);
        if(open) void close(true).then(onCardLoadFailure);
      },
      toIm: async() => {
        // * a page opened on the account boots into its chats from now on
        await managers.appStateManager.pushToState('authState', {_: 'authStateSignedIn'}).catch(noop);
        await openAccount(accountNumber);
      },
      openAccount
    });
  } catch(err) {
    const isInitialStateReadError = initialStateReadFailed && err === initialStateReadError;
    if(!open && !isInitialStateReadError && (err as {type?: string} | null)?.type === 'MIDDLEWARE') {
      return;
    }
    console.error('add account: the sign-in screens did not open', err);
    // * the caller offers to try again for a real failure, even if the user closed the screen while it loaded
    close(true);
    // * the app is back underneath: the caller says the account was not added and offers to try again
    throw err;
  }
}
