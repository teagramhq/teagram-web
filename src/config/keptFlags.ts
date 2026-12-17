import {scopeServerStorageKey} from '@config/serverContext';

export const KEPT_FLAGS_KEY = 'experimental_flags';

export const KEPT_FLAGS = [
  'debug',
  'logs',
  'a11y',
  'rtl',
  'noSharedWorker',
  'noServiceWorker',
  'noWorker',
  'noOffscreenCanvas',
  'noObjectUrlRevoke',
  'noPfs',
  'http',
  'noMultipleTransports',
  'forceHideNonContactLinks'
] as const;

export type KeptFlag = typeof KEPT_FLAGS[number];

export function readKeptFlags(key = scopeServerStorageKey(KEPT_FLAGS_KEY)): Set<KeptFlag> {
  const flags = JSON.parse(localStorage.getItem(key));
  if(Array.isArray(flags)) {
    return new Set(KEPT_FLAGS.filter((flag) => flags.includes(flag)));
  }

  return new Set();
}

export function getKeptFlags(): Set<KeptFlag> {
  try {
    return readKeptFlags();
  } catch(err) {
    return new Set();
  }
}
