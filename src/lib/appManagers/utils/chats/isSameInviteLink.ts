import {decodeFragmentLink, toHex} from '@lib/fragmentLink';

// The hash is what lets someone join, so two spellings of it are one link.
// Throws on a link that cannot be decoded: it cannot be told apart from another.
function getInviteHash(link: string) {
  const decoded = decodeFragmentLink(link.slice(link.indexOf('#')));
  return decoded.type === 4 ? toHex(decoded.hash) : link;
}

export default function isSameInviteLink(a: string, b: string) {
  return getInviteHash(a) === getInviteHash(b);
}
