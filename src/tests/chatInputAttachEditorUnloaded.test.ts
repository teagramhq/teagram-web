import {mountComposer, openAttachMenu, type Setup} from '@/tests/helpers/attachMenuComposer';
import {vi} from 'vitest';

// a file of its own: the editor's module stays in the registry once anything has imported it
const mocks = vi.hoisted(() => ({editorLoaded: vi.fn()}));

vi.mock('@components/richMessageInput', async(importOriginal) => {
  mocks.editorLoaded();
  return importOriginal();
});

describe('the attach menu before the rich editor has loaded', () => {
  test('lists Article and Location without loading the editor', async() => {
    const {input} = mountComposer();
    const {article, location} = await openAttachMenu(input);
    expect(article).toBeDefined();
    expect(location).toBeDefined();
    expect(mocks.editorLoaded).not.toHaveBeenCalled();
  });

  test.each<[string, Setup, boolean, boolean]>([
    ['a preview chat', {isPreview: true}, false, false],
    ['a message being edited', {editMsgId: 1}, true, false],
    ['rich posting is unavailable', {richAvailable: false}, false, false],
    ['maps are unavailable', {mapAvailable: false}, true, false]
  ])('where %s, offers only what the loaded editor would', async(_name, setup, hasArticle, hasLocation) => {
    const {input} = mountComposer(setup);
    const {article, location} = await openAttachMenu(input);
    expect(!!article).toBe(hasArticle);
    expect(!!location).toBe(hasLocation);
    expect(mocks.editorLoaded).not.toHaveBeenCalled();
  });
});
