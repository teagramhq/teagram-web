/**
 * The short name a browser goes by in Devices, made from its user agent: "Chrome on macOS".
 * The server keeps only the first 128 bytes of a name, so a user agent read back from a session
 * may be cut short.
 */

const SYSTEMS: [RegExp, string][] = [
  // iOS says "like Mac OS X", and Android says "Linux": both go first
  [/iPhone|iPad|iPod/, 'iOS'],
  [/Android/, 'Android'],
  [/CrOS/, 'ChromeOS'],
  [/Windows/, 'Windows'],
  [/Macintosh/, 'macOS'],
  [/Linux/, 'Linux']
];

/** What Chrome, Safari, Firefox and Edge put in their user agents. Anything else is another browser. */
const KNOWN_PRODUCTS = new Set([
  'Mozilla', 'AppleWebKit', 'Gecko', 'Version', 'Mobile', 'Safari',
  'Chrome', 'CriOS', 'Firefox', 'FxiOS', 'Edg', 'EdgA', 'EdgiOS', 'Edge'
]);

const SHORT_NAME_REGEX = /^(?:Browser|Chrome|Safari|Firefox|Edge)(?: on (iOS|Android|ChromeOS|Windows|macOS|Linux))?$/;

/**
 * A product, its version and then the platform in brackets. A name the user typed is not read as a
 * user agent just for the slash in it.
 */
const USER_AGENT_REGEX = /^(?:Mozilla\/\d+\.\d+ \(|[\w.-]+\/\d+(?:\.\d+)* \((?:X11|Windows|Macintosh|iPhone|iPad|iPod|Linux|Android)\b)/;

function getBrowser(userAgent: string, system: string) {
  // comments go first: they hold the system, not the browser
  const products = new Set(Array.from(userAgent.replace(/\([^)]*\)?/g, ' ').matchAll(/([\w-]+)\//g), (match) => match[1]));
  const has = (...names: string[]) => names.some((name) => products.has(name));

  if(Array.from(products).some((product) => !KNOWN_PRODUCTS.has(product))) return 'Browser';
  if(has('Edg', 'EdgA', 'EdgiOS', 'Edge')) return 'Edge';
  if(has('Firefox', 'FxiOS')) return 'Firefox';
  if(has('CriOS')) return 'Chrome';
  // an Android web view is Chrome with Safari's "Version"
  if(has('Chrome')) return has('Version') ? 'Browser' : 'Chrome';
  if(has('Version') && (system === 'macOS' || system === 'iOS')) return 'Safari';
  return 'Browser';
}

export function isUserAgent(name: string) {
  return USER_AGENT_REGEX.test(name || '');
}

/** Whether this is a name `getDeviceName` makes. */
export function isShortName(name: string) {
  return SHORT_NAME_REGEX.test(name || '');
}

/** The system a short name ends with, if it is one of ours. */
export function getSystemFromDeviceName(name: string) {
  return name?.match(SHORT_NAME_REGEX)?.[1];
}

/** `isAppleMobile` tells an iPad from a Mac: its browsers claim to be one. */
export default function getDeviceName(userAgent: string, isAppleMobile?: boolean) {
  userAgent ||= '';
  const system = isAppleMobile ? 'iOS' : SYSTEMS.find(([regex]) => regex.test(userAgent))?.[1];
  const browser = getBrowser(userAgent, system);
  return system ? `${browser} on ${system}` : browser;
}
