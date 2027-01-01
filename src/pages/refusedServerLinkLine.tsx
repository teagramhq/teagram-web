import {createSignal, onCleanup, Show} from 'solid-js';

import {getActiveServerHost} from '@config/serverContext';
import {getRefusedServerLink, subscribeToRefusedServerLink} from '@helpers/refusedServerLink';
import {i18n} from '@lib/langPack';

import styles from '@/pages/authFlow.module.scss';

// The line about a refused link on a signed-out card. The card on screen takes it, so no toast
// tells it again after signing in
export function useRefusedServerLink() {
  const take = () => getRefusedServerLink(getActiveServerHost(), true);
  const [refusedLink, setRefusedLink] = createSignal(take());
  onCleanup(subscribeToRefusedServerLink(() => setRefusedLink(take())));
  return [refusedLink, setRefusedLink] as const;
}

export function RefusedServerLinkLine(props: {link: ReturnType<typeof getRefusedServerLink>, host: string}) {
  const name = () => {
    const element = document.createElement('strong');
    element.textContent = props.host;
    return element;
  };

  return (
    <Show when={props.link} keyed>
      {(link) => (
        <div class={styles.registrationConfigError} role="status">
          {i18n(link, [name()])}
        </div>
      )}
    </Show>
  );
}
