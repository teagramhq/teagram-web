// @vitest-environment node
import {resolve} from 'path';
import {createAppChunkGroup} from '../../scripts/appChunkGroup';

const id = (path: string) => resolve('/repo', path);

const graph: Record<string, string[]> = {
  'src/index.ts': ['src/lib/rootScope.ts'],
  'src/pages/mountAuthFlow.tsx': ['src/components/button.ts'],
  'src/pages/bootstrapIm.ts': ['src/lib/rootScope.ts'],
  'src/lib/appDialogsManager.ts': ['src/lib/rootScope.ts', 'src/lib/appImManager.ts'],
  'src/lib/solidjs/hotReloadGuardValue.ts': ['src/components/popups/limit.ts'],
  'src/lib/appImManager.ts': ['src/lib/appDialogsManager.ts'],
  'src/components/popups/limit.ts': ['src/components/button.ts'],
  'src/lib/rootScope.ts': [],
  'src/components/button.ts': [],
  'src/components/stories/viewer.tsx': []
};

const ctx = {
  getModuleInfo: (moduleId: string) => {
    const path = Object.keys(graph).find((path) => id(path) === moduleId);
    return path ? {importedIds: graph[path].map(id)} as any : null;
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

test('what the signed-out page needs too stays out of it', () => {
  expect(chunkOf('src/lib/rootScope.ts')).toBe('app-shared');
  expect(chunkOf('src/components/button.ts')).toBe('app-shared');
});

test('what is loaded on demand, or only before sign-in, is left alone', () => {
  expect(chunkOf('src/components/stories/viewer.tsx')).toBeNull();
  expect(chunkOf('src/pages/mountAuthFlow.tsx')).toBeNull();
});

test('the startup groups take their modules first, and dependencies are not pulled in', () => {
  expect(group.priority).toBeLessThan(80);
  expect(group.includeDependenciesRecursively).toBe(false);
});
