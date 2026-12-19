import Modes, {onKeptFlagsApplied} from '@config/modes';

// * live: it follows the kept flags once the page's server is set (onKeptFlagsApplied), and importers read it at call time
export let IS_LIVE_STREAM_SUPPORTED = 'serviceWorker' in navigator && !Modes.noServiceWorker;
onKeptFlagsApplied(() => {
  IS_LIVE_STREAM_SUPPORTED = 'serviceWorker' in navigator && !Modes.noServiceWorker;
});
