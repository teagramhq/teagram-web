import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

/** A declined open is final. Only a rejected attempt offers the same action again. */
export default async function openWithRetry(
  open: () => Promise<boolean>,
  logError: (error: unknown) => void,
  canOpen: () => boolean = () => true
) {
  while(canOpen()) {
    try {
      return await open();
    } catch(error) {
      if(!canOpen()) return false;
      logError(error);
      try {
        await hotReloadGuard.confirmationPopup({
          titleLangKey: 'Error.AnError',
          button: {langKey: 'MultiAccount.TryAgain'},
          cancelButton: {langKey: 'Cancel'},
          rejectWithReason: true
        });
      } catch(reason) {
        if(reason !== 'canceled' && reason !== 'closed') logError(reason);
        return false;
      }
    }
  }
  return false;
}
