// Startup (the bootstrap entry) uses this module, so it must not reach the loader of the link chunk:
// an entry that can load that chunk before the app chunk forces the shared startup modules into separate chunks.

// Wrong-version prefixes A-P and hosted v1 prefixes Y-Z are rejected before the decoder request.
// Hostless type-5 invites use R followed by Q-f and are rejected here too; malformed supported headers reach the decoder.
export const mayLoadFragmentDecoder = (fragment: string) => /^#~(?!(?:[A-P]|[Y-Z]|[a-z0-9_-])|R[Q-Za-f])/.test(fragment);

// A v1 invite code (type 5, with or without a host): its secret must not outlive the address bar.
export const isV1InviteFragmentCode = (fragment: string) => /^#~[RZ][Q-Za-f]/.test(fragment);

// The second base64url character includes the secret's first nibble; type 5 has a 32-byte payload.
export const isStructurallyValidHostlessV1InviteFragmentCode = (fragment: string) => /^#~R[Q-Za-f][A-Za-z0-9_-]{42}$/.test(fragment);

export async function validateFragmentLink(fragment: string, isDefaultServer: boolean) {
  if(!mayLoadFragmentDecoder(fragment)) return false;
  const loadDecoder = () => import('@lib/fragmentLink');
  const {isDispatchableFragment} = await loadDecoder().catch(loadDecoder);
  return isDispatchableFragment(fragment, isDefaultServer);
}
