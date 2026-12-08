import {i18n} from '@lib/langPack';
import styles from '@components/searchStatus.module.scss';

export function createArchiveSearchIncompleteStatus(onRetry: () => void): HTMLElement {
  const status = document.createElement('div');
  status.className = styles.incomplete;
  status.setAttribute('role', 'alert');
  status.setAttribute('aria-live', 'assertive');

  const message = document.createElement('span');
  message.append(i18n('ArchiveSearch.Incomplete'));

  const retryButton = document.createElement('button');
  retryButton.className = `btn primary ${styles.retryButton}`;
  retryButton.type = 'button';
  retryButton.append(i18n('ArchiveSearch.TryAgain'));
  retryButton.addEventListener('click', onRetry);

  status.append(message, retryButton);
  return status;
}
