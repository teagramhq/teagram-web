// Keep startup callers away from the v1 dependency map until a link needs it.
const load = () => import('@helpers/loadFragmentLinksImpl');
const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function mayLoadFragmentDecoder(fragment: string) {
  if(!fragment.startsWith('#~')) return false;
  const headerIndex = BASE64URL_ALPHABET.indexOf(fragment[2]);
  if(headerIndex < 0) return true;
  return (headerIndex >> 4) === 1 && (headerIndex & 8) === 0;
}

type FragmentLinksModule = typeof import('@lib/fragmentLinks');

export function loadFragmentLinks(): Promise<FragmentLinksModule>;
export function loadFragmentLinks(fragment: string, isDefaultServer: boolean): Promise<FragmentLinksModule | undefined>;
export function loadFragmentLinks(fragment?: string, isDefaultServer?: boolean) {
  if(fragment !== undefined && !mayLoadFragmentDecoder(fragment)) return Promise.resolve(undefined);
  // A failed chunk load is retried once.
  return load().catch(load).then(({loadFragmentLinksImpl}) => loadFragmentLinksImpl(fragment, isDefaultServer));
}

export function loadV1InviteSecret(fragment: string) {
  if(!mayLoadFragmentDecoder(fragment)) return Promise.resolve(undefined);
  return load().catch(load).then(({decodeV1InviteSecret}) => decodeV1InviteSecret(fragment));
}
