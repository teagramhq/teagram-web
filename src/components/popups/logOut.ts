import rootScope from '@lib/rootScope';
import confirmationPopup from '@components/confirmationPopup';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {toastNew} from '@components/toast';
import type {GuestAccountManagers, GuestAccountSession} from '@lib/guestAccountLifecycle';
import {logger} from '@lib/logger';
import type {LangPackKey} from '@lib/langPack';
import {getAccountSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import AccountController from '@lib/accounts/accountController';
import {isCurrentAccountGuest} from '@lib/currentGuestAccountSnapshotIdentity';

const log = logger('LogOutPopup');

// * the session the sign-out is asked for, taken as the popup opens: the tab may switch accounts while it waits,
// * and back to this one, which is a new session that the lifecycle must not take for this one
async function captureSession(displayedUserId: PeerId): Promise<GuestAccountSession> {
  const accountSession = getAccountSession();
  const account = await AccountController.get(accountSession.accountNumber, true);
  if(String(account.userId) !== String(displayedUserId)) {
    throw new Error(`Account slot ${accountSession.accountNumber} no longer belongs to displayed user ${displayedUserId} (found ${account.userId})`);
  }

  return {
    accountNumber: accountSession.accountNumber,
    accountUserId: displayedUserId,
    isLeaving: () => isSessionLeaving(accountSession)
  };
}

export default function showLogOutPopup() {
  const managers = bindManagersToSession(rootScope.managers);
  const displayedUserId = rootScope.myId;
  const session = captureSession(displayedUserId).catch((error): undefined => {
    log.error('Could not verify the account to sign out of', error);
    return undefined;
  });
  return isCurrentAccountGuest(displayedUserId).then((isGuest) => confirmationPopup({
    titleLangKey: 'LogOut',
    descriptionLangKey: isGuest ? 'Teagram.Guest.SignOutWarning' : 'LogOut.Description',
    button: {
      langKey: 'LogOut',
      isDanger: true
    }
  }).then(async() => {
    const failed: LangPackKey = isGuest ? 'Teagram.Guest.SignOutFailed' : 'Teagram.SignOutFailed';
    try {
      const {createCurrentGuestAccountLifecycle} = await import('@lib/guestAccountLifecycle');
      const lifecycle = createCurrentGuestAccountLifecycle(managers as unknown as GuestAccountManagers);
      const expected = await session;
      // * without the session it was asked on, nothing is forgotten: it could be another account's
      if(!expected) {
        toastNew({langPackKey: failed});
        return;
      }
      const result = await lifecycle.forget(expected);
      if(result.kind === 'forgotten') return;
      // * cancelled: the session changed while the popup waited, so the confirmed sign-out did not happen and the user is told
      if(result.kind !== 'noGuest') {
        toastNew({langPackKey: failed});
        return;
      }
      try {
        await managers.apiManager.logOut();
      } catch(error) {
        log.error('Could not sign out of the account', error);
        toastNew({langPackKey: 'Teagram.SignOutFailed'});
      }
    } catch(error) {
      log.error('Could not sign out', error);
      toastNew({langPackKey: failed});
    }
  }, (): undefined => undefined), (error) => {
    // * without knowing whether it is a guest, which decides the warning, nothing is signed out
    log.error('Could not tell whether the account is a guest', error);
    toastNew({langPackKey: 'Teagram.SignOutFailed'});
  });
}
