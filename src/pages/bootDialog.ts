import styles from '@/pages/bootDialog.module.scss';

let dialogId = 0;

export type BootDialogOptions = {
  title: (string | Node)[],
  body: Node[],
  // none on a dialog that only tells
  action?: (string | Node)[],
  cancel: (string | Node)[],
  danger?: boolean,
  vertical?: boolean,
  signal?: AbortSignal
};

// The server key dialogs of the card that is drawn before the app. The app's popups can't be used
// there: importing them starts the account worker. Resolves true on the action, false otherwise.
// Enter acts only on a focused button, so a double Enter from a field can never pin or delete.
export function showBootDialog({title, body, action, cancel, danger, vertical, signal}: BootDialogOptions) {
  return new Promise<boolean>((resolve) => {
    const opener = document.activeElement as HTMLElement;
    const overlay = document.createElement('div');
    overlay.className = styles.overlay;
    const dialog = document.createElement('div');
    dialog.className = styles.dialog;
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');

    const heading = document.createElement('h2');
    heading.className = styles.title;
    heading.id = 'boot-dialog-title-' + (++dialogId);
    heading.append(...title);
    dialog.setAttribute('aria-labelledby', heading.id);

    const text = document.createElement('div');
    text.className = styles.text;
    text.tabIndex = 0;
    text.append(...body);

    const buttons = document.createElement('div');
    buttons.className = vertical ? styles.verticalButtons : styles.buttons;
    const button = (label: (string | Node)[], accepted: boolean) => {
      const element = document.createElement('button');
      element.type = 'button';
      element.append(...label);
      element.addEventListener('click', () => finish(accepted));
      return element;
    };
    const actionButton = action && button(action, true);
    if(actionButton && danger) actionButton.dataset.danger = 'true';
    const cancelButton = button(cancel, false);
    buttons.append(...(vertical ? [actionButton, cancelButton] : [cancelButton, actionButton]).filter(Boolean));

    dialog.append(heading, text, buttons);
    overlay.append(dialog);

    function finish(accepted: boolean) {
      signal?.removeEventListener('abort', onAbort);
      overlay.remove();
      if(opener?.isConnected) opener.focus();
      resolve(accepted);
    }
    const onAbort = () => finish(false);

    dialog.addEventListener('keydown', (event) => {
      if(event.key === 'Escape') {
        event.preventDefault();
        finish(false);
      } else if(event.key === 'Tab') {
        const stops = [text, ...buttons.children] as HTMLElement[];
        const index = stops.indexOf(document.activeElement as HTMLElement);
        event.preventDefault();
        stops[(index + (event.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
      }
    });

    // a press on nothing focusable would leave the focus on the page, where no key reaches the dialog
    overlay.addEventListener('mousedown', (event) => {
      if(!(event.target as Element).closest('button, [tabindex]')) event.preventDefault();
    });

    signal?.addEventListener('abort', onAbort, {once: true});
    document.body.append(overlay);
    text.focus();
    if(signal?.aborted) onAbort();
  });
}
