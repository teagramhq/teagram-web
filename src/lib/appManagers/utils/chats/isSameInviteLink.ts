import makeError from '@helpers/makeError';
import {decodeFragmentLink, toHex} from '@lib/fragmentLink';

// * the hash is what lets someone join. Throws on what is not a readable invite link
export function getInviteHash(link: string) {
  const decoded = decodeFragmentLink(link.slice(link.indexOf('#')));
  if(decoded.type !== 4) throw makeError('UNKNOWN', 'not an invite link');
  return toHex(decoded.hash);
}

// Two spellings of one hash are one link.
export default function isSameInviteLink(a: string, b: string) {
  return getInviteHash(a) === getInviteHash(b);
}
