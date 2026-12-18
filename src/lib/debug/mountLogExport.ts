/*
 * Main-thread-only wiring of the log-export window helpers (window.downloadLogs /
 * window.collectLogs). Imported once from src/index.ts.
 *
 * This MUST live outside logsBuffer.ts. logsBuffer is a leaf pulled in by the
 * universal logger() on the hot path, so it ends up in *every* worker bundle
 * (mtproto, crypto, lottie, …). exportLogs.ts statically imports apiManagerProxy
 * (which spawns the mtproto + crypto workers), and Vite's worker bundler walks
 * the whole module graph of each worker entry — including modules behind a
 * literal `import('./exportLogs')`, which Rollup still discovers statically and
 * keeps in the graph (it only splits the chunk, it doesn't drop it). The result
 * was a "Circular worker imports detected" build failure
 * (crypto.worker -> index.worker -> crypto.worker). Keeping this reference in a
 * module reachable only from the main entry keeps exportLogs out of worker graphs.
 */

import {DEBUG, MOUNT_CLASS_TO} from '@config/debug';
import Modes, {getKeptFlags, isFlagInURL, onKeptFlagsApplied} from '@config/modes';
import {scopeServerStorageKey} from '@config/serverContext';
import {setLogBufferEnabled} from './logsBuffer';

/** Applies a saved log-collection change to this tab and its workers. */
export function applyLogsCollected(collected: boolean) {
  Modes.logs = collected;
  const enabled = DEBUG || collected;
  setLogBufferEnabled(enabled);

  const apiManagerProxy = MOUNT_CLASS_TO.apiManagerProxy;
  if(!Modes.noWorker) apiManagerProxy?.invokeVoid('setLogBufferEnabled', enabled);
  apiManagerProxy?.serviceMessagePort?.invokeVoid('setLogBufferEnabled', enabled);
}

onKeptFlagsApplied(() => {
  const storageKey = scopeServerStorageKey('experimental_flags');
  const reconcileLogsCollected = () => {
    const collected = getKeptFlags().has('logs') || isFlagInURL('logs');
    if(Modes.logs === collected) return;
    applyLogsCollected(collected);
    window.dispatchEvent(new Event('teagram:kept-logs-changed'));
  };

  reconcileLogsCollected();
  window.addEventListener('storage', (event) => {
    if(event.key !== null && event.key !== storageKey) return;
    reconcileLogsCollected();
  });
});

if(MOUNT_CLASS_TO) {
  MOUNT_CLASS_TO.downloadLogs = (filename?: string) => import('./exportLogs').then((m) => m.downloadLogs(filename));
  MOUNT_CLASS_TO.collectLogs = () => import('./exportLogs').then((m) => m.collectLogs());
}
