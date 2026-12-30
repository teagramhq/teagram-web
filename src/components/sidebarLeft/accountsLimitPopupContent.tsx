import {createSignal} from 'solid-js';
import {MAX_ACCOUNTS_FREE} from '@lib/accounts/constants';
import {i18n} from '@lib/langPack';
import wordString from '@components/popups/wordString';

import Button from '@components/button';
import {IconTsx} from '@components/iconTsx';

export default function AccountsLimitPopupContent(props: {onCancel: () => void}) {
  // * worded as it is shown: a cached language pack can be older than the string
  const [description, setDescription] = createSignal<Node | string>();
  wordString('Teagram.AddAccount.LimitReached').then((words) => {
    setDescription(words ?? `You have reached the limit of ${MAX_ACCOUNTS_FREE} connected accounts.`);
  });

  return (
    <div>
      <div class="accounts-limit__pin-container">
        <img class="accounts-limit__pin-image" src="/assets/img/accounts-limit-pin-shape.svg" alt="" aria-hidden="true" />
        <IconTsx class="accounts-limit__pin-icon" icon="person_filled" />
        <span class="accounts-limit__pin-count">{MAX_ACCOUNTS_FREE}</span>
      </div>

      <div class="accounts-limit__description">{description()}</div>

      <div class="accounts-limit__actions">
        {(() => {
          const cancelButton = Button('popup-button btn primary', {text: 'Cancel'});
          cancelButton.addEventListener('click', props.onCancel);
          return cancelButton;
        })()}
      </div>
    </div>
  );
}
