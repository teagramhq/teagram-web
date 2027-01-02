import {INVITE_SECRET_PATTERN} from '@helpers/capturePrivateUsernameInvite';
import {mayLoadFragmentDecoder} from '@helpers/validateFragmentLink';
import type {InviteSecret} from '@lib/fragmentLink';

export type ParsedPrivateUsernameInvite = {secret: InviteSecret, host?: string};

// Sign-up screens only. Startup code must not import this module: it would pull the fragment loader into the
// shared startup chunk, so parsing lives apart from the capture and restore helpers startup uses.
export function isV1PrivateUsernameInvite(value: string): boolean {
  return value.trim().lastIndexOf('#~') !== -1;
}

// A link's own fragment, read as a whole: one with another code inside is not that code
export async function parsePrivateUsernameInviteFragment(fragment: string): Promise<ParsedPrivateUsernameInvite | undefined> {
  if(!mayLoadFragmentDecoder(fragment)) return;
  const load = () => import('@lib/fragmentLink');
  const fragmentLink = await load().catch(load);
  try {
    const link = fragmentLink.decodeFragmentLink(fragment);
    if(link.type !== 5) return;
    return {
      secret: fragmentLink.toHex(link.secret) as InviteSecret,
      ...(link.host ? {host: link.host} : {})
    };
  } catch(error) {
    if(error instanceof fragmentLink.FragmentLinkError) return;
    throw error;
  }
}

// What a visitor pasted, which may hold the code inside a whole link or other text
export async function parsePrivateUsernameInvite(value: string): Promise<ParsedPrivateUsernameInvite | undefined> {
  const trimmed = value.trim();
  if(isV1PrivateUsernameInvite(trimmed)) {
    return parsePrivateUsernameInviteFragment(trimmed.slice(trimmed.lastIndexOf('#~')));
  }
  const fragmentIndex = trimmed.lastIndexOf('#');
  const candidate = fragmentIndex === -1 ? trimmed : trimmed.slice(fragmentIndex + 1);
  if(!INVITE_SECRET_PATTERN.test(candidate)) return;
  return {secret: candidate.toLowerCase() as InviteSecret};
}

export async function parsePrivateUsernameInviteSecret(value: string): Promise<InviteSecret | undefined> {
  if(isV1PrivateUsernameInvite(value.trim())) {
    const fragment = value.trim().slice(value.trim().lastIndexOf('#~'));
    if(!mayLoadFragmentDecoder(fragment)) return;
    const load = () => import('@lib/fragmentLink');
    const fragmentLink = await load().catch(load);
    try {
      const secret = fragmentLink.decodeV1InviteSecret(fragment);
      if(secret) return secret;
    } catch(error) {
      if(!(error instanceof fragmentLink.FragmentLinkError)) throw error;
    }
  }
  return (await parsePrivateUsernameInvite(value))?.secret;
}
