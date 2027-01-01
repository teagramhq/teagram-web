import type {Authorization} from '@layer';
import getDeviceName, {getSystemFromDeviceName, isUserAgent} from '@helpers/deviceName';
import {DESKTOP_API_IDS, WEB_API_IDS} from '@helpers/sessionPlatformIcon';
import {i18n} from '@lib/langPack';

/** Language pack names: what a server that sends no app name may put in `platform`. */
const WEB_LANG_PACKS = new Set(['webk', 'weba']);
const DESKTOP_LANG_PACK = 'tdesktop';

function getAppName({api_id, platform}: Authorization.authorization) {
  if(WEB_API_IDS.has(api_id) || WEB_LANG_PACKS.has(platform)) return 'Teagram Web';
  if(DESKTOP_API_IDS.has(api_id) || platform === DESKTOP_LANG_PACK) return 'Teagram Desktop';
}

/**
 * The title of a session nothing is known about. It lives here, not in the tabs: the settings search
 * takes a label written in a tab for a row of it.
 */
export const unnamedDevice = () => i18n('ChatAutomation.SessionDevice');

/** What the Devices screens say about a session; each part is empty when nothing is known. */
export default function describeSession(authorization: Authorization.authorization) {
  const {app_name, app_version, platform, system_version} = authorization;
  const device = isUserAgent(authorization.device_model) ?
    getDeviceName(authorization.device_model) :
    authorization.device_model;

  // a version alone says nothing, so it only ever follows a name
  const app = app_name || getAppName(authorization);
  const application = app ? [app, app_version].filter(Boolean).join(' ') : '';

  // a server that sends the app name sends a system worth reading too
  if(app_name) {
    const system = system_version || platform;
    return {application, device, system, deviceSystem: system};
  }

  const namedSystem = getSystemFromDeviceName(device);
  const isLangPack = WEB_LANG_PACKS.has(platform) || platform === DESKTOP_LANG_PACK;
  const system = namedSystem || system_version || (isLangPack ? '' : platform);

  return {
    application,
    device,
    system,
    // what stands next to the device name, which may name the system already
    deviceSystem: namedSystem ? '' : system
  };
}
