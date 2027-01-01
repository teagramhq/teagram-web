import {resolve} from 'path';
import type {Rolldown} from 'vite';

type CodeSplittingGroup = Rolldown.CodeSplittingGroup;
type ChunkingContext = Parameters<Extract<CodeSplittingGroup['name'], Function>>[1];

// * what bootstrapIm loads on the way to the chat list
const APP_ROOTS = ['src/lib/appDialogsManager.ts', 'src/lib/solidjs/hotReloadGuardValue.ts'];
// * what the page loads before that, signed in or not
const SIGNED_OUT_ROOTS = ['src/index.ts', 'src/pages/mountAuthFlow.tsx', 'src/pages/bootstrapIm.ts'];

/** Every module `roots` import statically, themselves included. */
function importedBy(ctx: ChunkingContext, roots: string[]) {
  const imported = new Set<string>();
  const pending = [...roots];
  while(pending.length) {
    const id = pending.pop();
    if(imported.has(id)) continue;
    imported.add(id);
    pending.push(...ctx.getModuleInfo(id)?.importedIds || []);
  }

  return imported;
}

/**
 * Everything the chat list waits for, in one chunk. Split by which lazy imports reach them, the same modules are a
 * hundred requests on every load. What the signed-out page needs too is a chunk of its own, so that signing in does not
 * load the app first. Lazy imports are left where they are.
 */
export function createAppChunkGroup(rootDir: string) {
  const ids = (paths: string[]) => paths.map((path) => resolve(rootDir, path));
  const graphs = new WeakMap<ChunkingContext, {app: Set<string>, signedOut: Set<string>}>();
  return {
    name(moduleId: string, ctx: ChunkingContext) {
      let graph = graphs.get(ctx);
      if(!graph) {
        graphs.set(ctx, graph = {app: importedBy(ctx, ids(APP_ROOTS)), signedOut: importedBy(ctx, ids(SIGNED_OUT_ROOTS))});
      }

      if(!graph.app.has(moduleId)) return null;
      return graph.signedOut.has(moduleId) ? 'app-shared' : 'app-core';
    },
    // below the startup groups, which take their modules first
    priority: 10,
    includeDependenciesRecursively: false
  } satisfies CodeSplittingGroup;
}
