import {decodeFragmentLink, toHex} from '@lib/fragmentLink';

// The hash is what lets someone join, so two spellings of it are one link.
function getInviteHash(link: string) {
  try {
    const decoded = decodeFragmentLink(link.slice(link.indexOf('#')));
    if(decoded.type === 4) return toHex(decoded.hash);
  } catch{}

  return link;
}

export default function isSameInviteLink(a: string, b: string) {
  return getInviteHash(a) === getInviteHash(b);
}
