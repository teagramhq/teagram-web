import {applyServerKeptFlags} from '@config/modes';
import type {MtprotoTarget} from '@config/mtprotoTarget';
import type {DiscoveredServer} from '@config/serverSelection';

/**
 * Makes a server the page's: its id, host, target and discovery are published for the app and its workers, and the
 * flags kept for it take effect. Only the first server set on a page decides its kept flags.
 */
export function setActiveServerContext(id: string, host: string, target: MtprotoTarget, discovered?: DiscoveredServer, autoGuest = false) {
  const runtime = window as any;
  runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = id;
  runtime.__TEAGRAM_ACTIVE_SERVER_HOST__ = host;
  runtime.__TEAGRAM_ACTIVE_SERVER_PIN__ = discovered?.pin;
  runtime.__TEAGRAM_ACTIVE_MTPROTO_TARGET__ = target;
  runtime.__TEAGRAM_ACTIVE_GUEST_SIGN_UP__ = discovered?.guestSignUpEnabled === true;
  runtime.__TEAGRAM_ACTIVE_TURNSTILE_SITE_KEY__ = discovered?.turnstileSiteKey;
  runtime.__TEAGRAM_ACTIVE_DEMO_WIPE_GENERATION__ = discovered?.wipeGeneration;
  runtime.__TEAGRAM_AUTO_GUEST__ = autoGuest === true;
  applyServerKeptFlags();
}
