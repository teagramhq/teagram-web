import {resolve} from 'path';
import type {Rolldown} from 'vite';

type CodeSplittingGroup = Rolldown.CodeSplittingGroup;
type ChunkingContext = Parameters<Extract<CodeSplittingGroup['name'], Function>>[1];

// * what bootstrapIm loads on the way to the chat list
const APP_ROOTS = ['src/lib/appDialogsManager.ts', 'src/lib/solidjs/hotReloadGuardValue.ts'];
const ENTRY = 'src/bootstrap.ts';
const INDEX = 'src/index.ts';
const AUTH = 'src/pages/mountAuthFlow.tsx';
// * the entry imports this only to shape the chunks, and never calls it
const NEVER_LOADED = 'src/components/popups/simpleConfirmation.tsx';

/** The modules `roots` import, themselves included: statically, and lazily where `lazyFrom` says so. */
function importedBy(ctx: ChunkingContext, roots: string[], lazyFrom?: (id: string) => boolean, skip: string[] = []) {
  const imported = new Set<string>();
  const pending = [...roots];
  while(pending.length) {
    const id = pending.pop();
    if(imported.has(id) || skip.includes(id)) continue;
    imported.add(id);
    const info = ctx.getModuleInfo(id);
    pending.push(...info?.importedIds || []);
    if(lazyFrom?.(id)) pending.push(...info?.dynamicallyImportedIds || []);
  }

  return imported;
}

function readGraph(ctx: ChunkingContext, rootDir: string) {
  const id = (path: string) => resolve(rootDir, path);
  const pages = id('src/pages') + '/';
  return {
    app: importedBy(ctx, APP_ROOTS.map(id)),
    entry: importedBy(ctx, [id(ENTRY)]),
    // * the server picker too: all of it runs before a server is set
    beforeServer: importedBy(ctx, [id(ENTRY)], () => true, [id(INDEX), id(NEVER_LOADED)]),
    index: importedBy(ctx, [id(INDEX)]),
    auth: importedBy(ctx, [id(AUTH)]),
    // * with the cards the sign-in screens load one by one
    authOnDemand: importedBy(ctx, [id(AUTH)], (importer) => importer.startsWith(pages))
  };
}

/**
 * Split by which lazy imports reach them, the modules the chat list waits for are a hundred requests on every load.
 * They are one chunk for each moment the page first needs some of them, because a chunk runs whole: a module must not
 * run earlier than it is imported, and the one that starts the workers must not run before a server is set. What the
 * server picker or a sign-in card shares with the app is left alone, so that neither loads the app to get it.
 * Lazy imports are left where they are.
 */
export function createAppChunkGroup(rootDir: string) {
  const graphs = new WeakMap<ChunkingContext, ReturnType<typeof readGraph>>();
  return {
    name(moduleId: string, ctx: ChunkingContext) {
      let graph = graphs.get(ctx);
      if(!graph) graphs.set(ctx, graph = readGraph(ctx, rootDir));

      if(!graph.app.has(moduleId)) return null;
      if(graph.entry.has(moduleId)) return 'app-entry';
      if(graph.beforeServer.has(moduleId)) return null;
      if(graph.index.has(moduleId)) return 'app-shared';
      if(graph.auth.has(moduleId)) return 'app-auth';
      return graph.authOnDemand.has(moduleId) ? null : 'app-core';
    },
    // below the startup groups, which take their modules first
    priority: 10,
    includeDependenciesRecursively: false
  } satisfies CodeSplittingGroup;
}
