import Modes, {onKeptFlagsApplied} from '@config/modes';

// * live: it follows the kept flags once the page's server is set (onKeptFlagsApplied), and importers read it at call time
export let IS_SHARED_WORKER_SUPPORTED = typeof(SharedWorker) !== 'undefined' && !Modes.noSharedWorker/*  && false */;
onKeptFlagsApplied(() => {
  IS_SHARED_WORKER_SUPPORTED = typeof(SharedWorker) !== 'undefined' && !Modes.noSharedWorker;
});
