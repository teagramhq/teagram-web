import {Component, createEffect, createSignal, Show} from 'solid-js';
import {Dynamic} from 'solid-js/web';

/** Mount a lazy card on first selection and keep it mounted while the carousel shows other cards. */
export default function VisitedTipCard(props: {component: Component, active: boolean}) {
  const [visited, setVisited] = createSignal(props.active);

  createEffect(() => {
    if(props.active) setVisited(true);
  });

  return (
    <Show when={visited()}>
      <Dynamic component={props.component} />
    </Show>
  );
}
