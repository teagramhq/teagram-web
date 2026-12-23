import {JSX} from 'solid-js';

import InputField from '@components/inputField';
import {getServerSelectionAction, isOwnServerHost} from '@config/serverSelection';
import {i18n} from '@lib/langPack';

import styles from '@/pages/authFlow.module.scss';

// Another server's name stays on the card. Teagram's own server shows none. Choosing a server
// happens before the app loads (@/bootstrapServerCard), so the field here is only read.
export default function ServerSelectionField(props: {children?: JSX.Element}) {
  const action = getServerSelectionAction();
  if(!action || isOwnServerHost(action.host)) return props.children;

  const field = new InputField({
    label: 'Teagram.Server.Address',
    plainText: true,
    autocomplete: 'off'
  });
  const input = field.input as HTMLInputElement;
  input.id = 'server-address';
  input.setAttribute('aria-label', i18n('Teagram.Server.Address').textContent || 'Server address');
  input.readOnly = true;
  input.dir = 'ltr';
  input.title = action.host;
  field.setValueSilently(action.host);

  return (
    <div class={styles.serverSelection}>
      <div class={styles.serverSelectionReadOnly}>{field.container}</div>
      {props.children}
    </div>
  );
}
