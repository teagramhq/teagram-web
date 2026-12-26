declare const __TEAGRAM_OWN_SERVER_KEYS__: string | undefined;

// without a list every visitor would be told that the key is unexpected, with nothing to say the
// build is at fault
if(typeof __TEAGRAM_OWN_SERVER_KEYS__ === 'undefined') {
  console.error('This build lists no key for Teagram\'s own server, so it accepts none');
}

// SPKI SHA-256 of the keys this release accepts for Teagram's own server. The build writes them as
// one marked string, which the artifact audit compares with the reviewed key files.
export const OWN_SERVER_KEYS: readonly string[] = typeof __TEAGRAM_OWN_SERVER_KEYS__ === 'undefined' ?
  [] : __TEAGRAM_OWN_SERVER_KEYS__.split(':')[1].split(',');
