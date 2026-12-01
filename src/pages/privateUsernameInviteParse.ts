import {INVITE_SECRET_PATTERN} from '@helpers/capturePrivateUsernameInvite';
import {mayLoadFragmentDecoder} from '@helpers/loadFragmentLinks';
import type {InviteSecret} from '@lib/fragmentLink';

// Sign-up screens only. Startup code must not import this module: it would pull the fragment loader into the
// shared startup chunk, so parsing lives apart from the capture and restore helpers startup uses.
export function isV1PrivateUsernameInvite(value: string): boolean {
  return value.trim().lastIndexOf('#~') !== -1;
}

export async function parsePrivateUsernameInviteSecret(value: string): Promise<InviteSecret | undefined> {
  const trimmed = value.trim();
  if(isV1PrivateUsernameInvite(trimmed)) {
    try {
      const v1FragmentIndex = trimmed.lastIndexOf('#~');
      const fragment = trimmed.slice(v1FragmentIndex);
      if(!mayLoadFragmentDecoder(fragment)) return;
      const load = () => import('@helpers/loadFragmentLinksImpl');
      const {decodeV1InviteSecret} = await load().catch(load);
      return await decodeV1InviteSecret(fragment);
    } catch{
      return;
    }
  }
  const fragmentIndex = trimmed.lastIndexOf('#');
  const candidate = fragmentIndex === -1 ? trimmed : trimmed.slice(fragmentIndex + 1);
  if(!INVITE_SECRET_PATTERN.test(candidate)) return;
  return candidate.toLowerCase() as InviteSecret;
}
