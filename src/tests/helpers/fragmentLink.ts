import {createFragmentLink, encodeFragmentLink as encodeValidatedFragmentLink, type FragmentLinkInput} from '@/lib/fragmentLink';

export const encodeFragmentLink = (link: FragmentLinkInput) => encodeValidatedFragmentLink(createFragmentLink(link));

// link codes that carry nothing real: a chat invite and an account invite, naming `host` when given
export const chatLink = (host?: string) => encodeFragmentLink({type: 4, host, hash: new Uint8Array(16).fill(0xbb)});
export const inviteLink = (host?: string) => encodeFragmentLink({type: 5, host, secret: new Uint8Array(32).fill(0xbb)});
