// @vitest-environment node
import {vi} from 'vitest';
import type {ChatInputEditor} from '@components/chat/inputEditor/types';
import type {MessageEntity} from '@layer';
import captureInputContent from '@components/chat/inputEditor/captureInputContent';

vi.mock('@helpers/dom/getRichValueWithCaret', () => ({
  default: (input: HTMLElement) => ({value: input.textContent, entities: [] as unknown[], caretPos: -1})
}));

test('keeps an unchanged plain draft current when the rich editor attaches', () => {
  const input = {textContent: 'draft text'} as HTMLElement;
  const isCurrent = captureInputContent(input);
  const editor = {
    captureSelection: () => ({revision: 1}),
    getRichValue: () => ({value: 'draft text', entities: [] as MessageEntity[], caretPos: -1})
  } as unknown as ChatInputEditor;

  expect(isCurrent(editor)).toBe(true);
  expect(isCurrent(undefined)).toBe(true);

  editor.getRichValue = () => ({value: 'newer text', entities: [] as MessageEntity[], caretPos: -1});
  expect(isCurrent(editor)).toBe(false);
});
