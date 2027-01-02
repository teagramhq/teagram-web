// @vitest-environment node
import {resolve} from 'path';
import {createAppChunkGroup} from '../../scripts/appChunkGroup';

const id = (path: string) => resolve('/repo', path);

// * [what it imports, what it imports lazily]
const graph: Record<string, [string[], string[]?]> = {
  'src/bootstrap.ts': [['src/config/serverSelection.ts'], [
    'src/index.ts',
    'src/bootstrapServerCard.ts',
    'src/components/popups/simpleConfirmation.tsx'
  ]],
  'src/bootstrapServerCard.ts': [['src/components/button.ts']],
  'src/components/popups/simpleConfirmation.tsx': [['src/lib/apiManagerProxy.ts']],
  'src/index.ts': [
    ['src/lib/apiManagerProxy.ts', 'src/config/serverSelection.ts'],
    ['src/pages/mountAuthFlow.tsx']
  ],
  'src/pages/mountAuthFlow.tsx': [['src/pages/AuthCardsHost.tsx', 'src/components/ripple.ts']],
  'src/pages/AuthCardsHost.tsx': [[], ['src/pages/cards/SignUpCard.tsx']],
  'src/pages/cards/SignUpCard.tsx': [['src/components/avatarEdit.ts'], ['src/components/mediaEditor.ts']],
  'src/lib/appDialogsManager.ts': [[
    'src/lib/apiManagerProxy.ts',
    'src/components/button.ts',
    'src/components/ripple.ts',
    'src/components/avatarEdit.ts',
    'src/lib/appImManager.ts',
    'src/config/serverSelection.ts'
  ]],
  'src/lib/solidjs/hotReloadGuardValue.ts': [['src/components/popups/limit.ts']],
  'src/lib/appImManager.ts': [['src/lib/appDialogsManager.ts'], ['src/components/stories/viewer.tsx']]
};

const ctx = {
  getModuleInfo: (moduleId: string) => {
    const path = Object.keys(graph).find((path) => id(path) === moduleId);
    const [imported = [], lazy = []] = path ? graph[path] : [];
    return {importedIds: imported.map(id), dynamicallyImportedIds: lazy.map(id)} as any;
  }
};

const group = createAppChunkGroup('/repo');
const chunkOf = (path: string) => group.name(id(path), ctx);

test('what only the signed-in app imports loads as one chunk', () => {
  for(const path of [
    'src/lib/appDialogsManager.ts',
    'src/lib/appImManager.ts',
    'src/lib/solidjs/hotReloadGuardValue.ts',
    'src/components/popups/limit.ts'
  ]) {
    expect(chunkOf(path), path).toBe('app-core');
  }
});

// * a chunk runs whole as soon as one of its modules is imported, so modules that run at different times are apart
test('what starts the workers is in no chunk that loads before a server is set', () => {
  const workers = chunkOf('src/lib/apiManagerProxy.ts');
  expect(workers).toBe('app-shared');

  expect(chunkOf('src/config/serverSelection.ts')).toBe('app-entry'); // * the entry imports it
  expect(chunkOf('src/components/button.ts')).toBeNull(); // * the server picker does
});

test('what the sign-in screens import does not bring the app with it', () => {
  expect(chunkOf('src/components/ripple.ts')).toBe('app-auth');
  expect(chunkOf('src/components/avatarEdit.ts')).toBeNull(); // * a card loaded on demand
});

test('what is loaded on demand, or only before sign-in, is left alone', () => {
  expect(chunkOf('src/components/stories/viewer.tsx')).toBeNull();
  expect(chunkOf('src/pages/mountAuthFlow.tsx')).toBeNull();
});

test('the startup groups take their modules first, and dependencies are not pulled in', () => {
  expect(group.priority).toBeLessThan(80);
  expect(group.includeDependenciesRecursively).toBe(false);
});
