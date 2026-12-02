// Startup (the bootstrap entry) uses this module, so it must not reach the loader of the link chunk:
// an entry that can load that chunk before the app chunk forces the shared startup modules into separate chunks.

// A code that names a host or another version, or is a type-5 invite, is rejected here before any decoder request.
// The header character of a default-server v1 code is one of Q to X, and `R` followed by one of Q to f is type 5; a
// character outside the alphabet is left to the decoder.
export const mayLoadFragmentDecoder = (fragment: string) => /^#~(?![A-PY-Za-z0-9_-]|R[Q-Za-f])/.test(fragment);

// A v1 invite code (type 5, with or without a host): its secret must not outlive the address bar.
export const isV1InviteFragmentCode = (fragment: string) => /^#~[RZ][Q-Za-f]/.test(fragment);

export async function validateFragmentLink(fragment: string, isDefaultServer: boolean) {
  if(!mayLoadFragmentDecoder(fragment)) return false;
  const loadDecoder = () => import('@lib/fragmentLink');
  const {isDispatchableFragment} = await loadDecoder().catch(loadDecoder);
  return isDispatchableFragment(fragment, isDefaultServer);
}
