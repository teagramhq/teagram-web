import type {AppManagers} from '@lib/managers';
import type {ReadingManagers} from '@lib/managers';
import wrapSingleEmoji from '@lib/richTextProcessor/wrapSingleEmoji';
import {lazy, Match, onMount, Suspense, Switch} from 'solid-js';

const EmojiDocumentIcon = lazy(() => import('@components/emojiDocumentIcon'));


export default function FolderAnimatedIcon(props: {
  managers: ReadingManagers;
  docId?: DocId;
  emoji?: string;
  color: string;
  size: number;
  class?: string;
  onFail?: () => void;
  dontAnimate?: boolean;
}) {
  const Fallback = () => {
    onMount(() => props.onFail?.());
    // Keep the div for maintaining the layout
    return <div class={props.class}></div>;
  };

  return (
    <Switch
      fallback={<Fallback />}
    >
      <Match when={props.docId} keyed>
        {(docId) => (
          <Suspense fallback={<div class={props.class}></div>}>
            <EmojiDocumentIcon
              managers={props.managers}
              docId={docId}
              color={props.color}
              size={props.size}
              class={props.class}
              dontAnimate={props.dontAnimate}
              onFail={props.onFail}
            />
          </Suspense>
        )}
      </Match>
      <Match when={props.emoji} keyed>
        {(emoji) => <div class={props.class}>{wrapSingleEmoji(emoji)}</div>}
      </Match>
    </Switch>
  );
}
