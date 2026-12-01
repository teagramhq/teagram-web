// Worker code must not import this module.
const retry = <T>(load: () => Promise<T>) => load().catch(load);
const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function hasDefaultV1Header(fragment: string) {
  if(!fragment.startsWith('#~')) return false;
  const headerIndex = BASE64URL_ALPHABET.indexOf(fragment[2]);
  if(headerIndex < 0) return true;
  return (headerIndex >> 4) === 1 && (headerIndex & 8) === 0;
}

// Host and unsupported-version headers are rejected before the decoder chunk; the decoder validates the rest.
export async function loadFragmentLinksImpl(fragment?: string, isDefaultServer?: boolean) {
  if(fragment !== undefined) {
    if(!hasDefaultV1Header(fragment)) return;
    const {isDispatchableFragment} = await retry(() => import('@lib/fragmentLink'));
    if(!isDispatchableFragment(fragment, !!isDefaultServer)) return;
  }

  return retry(() => import('@lib/fragmentLinks'));
}

export async function decodeV1InviteSecret(fragment: string) {
  if(!hasDefaultV1Header(fragment)) return;
  const {decodeV1InviteSecret} = await retry(() => import('@lib/fragmentLink'));
  return decodeV1InviteSecret(fragment);
}
