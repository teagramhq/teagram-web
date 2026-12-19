import appNavigationController from '@components/appNavigationController';
import confirmationPopup from '@components/confirmationPopup';
import noop from '@helpers/noop';

export function showAddAccountFailurePrompt() {
  confirmationPopup({
    titleLangKey: 'Teagram.AddAccount.FailedTitle',
    descriptionLangKey: 'Teagram.AddAccount.Failed',
    button: {langKey: 'Teagram.AddAccount.Retry'}
  }).then(() => appNavigationController.reload(false), noop);
}
