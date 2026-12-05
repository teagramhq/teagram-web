import type {ChatInputEditor} from '@components/chat/inputEditor/types';
import getRichValueWithCaret from '@helpers/dom/getRichValueWithCaret';

/** Match content across an asynchronous composer operation without copying a rich document. */
export default function captureInputContent(input: HTMLElement, editor?: ChatInputEditor) {
  if(editor) {
    const revision = editor.captureSelection().revision;
    return (currentEditor?: ChatInputEditor) => currentEditor === editor && editor.captureSelection().revision === revision;
  }

  const readPlainContent = (): {value: string, entities: unknown[]} => input && typeof input.hasChildNodes === 'function' && input.hasChildNodes() ?
    getRichValueWithCaret(input, true, false) :
    {value: input?.textContent ?? input?.innerHTML ?? '', entities: []};
  const content = readPlainContent();
  const matchesPlainContent = (value: string, entities: unknown[]) =>
    value === content.value && JSON.stringify(entities) === JSON.stringify(content.entities);

  return (currentEditor?: ChatInputEditor) => {
    if(currentEditor) {
      const current = currentEditor.getRichValue(true, false);
      return matchesPlainContent(current.value, current.entities);
    }
    const current = readPlainContent();
    return matchesPlainContent(current.value, current.entities);
  };
}
