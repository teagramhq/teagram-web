import {describe, expect, it} from 'vitest';
import {createFragmentLink, decodeFragmentLink, encodeFragmentLink as encodeValidatedFragmentLink, type FragmentLinkInput} from '@/lib/fragmentLink';
import {CROSS_SERVER_PROFILE_QUERY_PARAM} from '@config/serverHost';
import {
  isCrossServerProfileSearch,
  shouldUnregisterServiceWorkersForMode
} from '@config/serverContext';
import {
  CROSS_SERVER_PROFILE_CONTEXT_KEY,
  clearCrossServerProfileFragment,
  isCrossServerProfileFragmentAllowed,
  isCrossServerProfileFragmentPending,
  makeServerLocalFragment,
  readCrossServerProfileContext,
  writeCrossServerProfileContext
} from '@/lib/crossServerFragment';

const encodeFragmentLink = (link: FragmentLinkInput) => encodeValidatedFragmentLink(createFragmentLink(link));

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    get length() { return values.size; }
  };
}

describe('cross-server profile link context', () => {
  it('keeps target tabs off the shared service worker without unregistering the source registration', () => {
    expect(isCrossServerProfileSearch(`?${CROSS_SERVER_PROFILE_QUERY_PARAM}=1`)).toBe(true);
    expect(isCrossServerProfileSearch('?debug=1')).toBe(false);
    expect(shouldUnregisterServiceWorkersForMode(true, true)).toBe(false);
    expect(shouldUnregisterServiceWorkersForMode(true, false)).toBe(true);
    expect(shouldUnregisterServiceWorkersForMode(false, false)).toBe(false);
  });

  it('removes the host before the target server opens the link', () => {
    const hosted = encodeFragmentLink({type: 2, host: 'chat.example', username: 'alice', messageId: BigInt(42)});
    const serverLocal = makeServerLocalFragment(decodeFragmentLink(hosted));

    expect(decodeFragmentLink(serverLocal)).toEqual({type: 2, username: 'alice', messageId: BigInt(42)});
  });

  it('keeps only the pending non-secret link in the new tab context and clears it after opening', () => {
    const storage = memoryStorage();
    const fragment = encodeFragmentLink({type: 1, username: 'alice'});

    writeCrossServerProfileContext(storage, 'chat.example', fragment);

    expect(readCrossServerProfileContext(storage)).toEqual({host: 'chat.example', pendingFragment: fragment});
    expect(isCrossServerProfileFragmentAllowed(fragment, storage)).toBe(false);
    expect(isCrossServerProfileFragmentPending(fragment, storage)).toBe(true);
    writeCrossServerProfileContext(storage, 'chat.example', fragment, true);
    expect(readCrossServerProfileContext(storage)).toEqual({host: 'chat.example', pendingFragment: fragment, ready: true});
    expect(isCrossServerProfileFragmentAllowed(fragment, storage)).toBe(true);
    expect(clearCrossServerProfileFragment(fragment, storage)).toBe(true);
    expect(readCrossServerProfileContext(storage)).toEqual({host: 'chat.example', ready: true});
    expect(isCrossServerProfileFragmentAllowed(fragment, storage)).toBe(false);
    expect(isCrossServerProfileFragmentPending(fragment, storage)).toBe(false);
    expect(storage.getItem(CROSS_SERVER_PROFILE_CONTEXT_KEY)).toContain('chat.example');
  });

  it('refuses type-5 and hosted codes in the target profile context', () => {
    const storage = memoryStorage();
    const invite = encodeFragmentLink({type: 5, secret: new Uint8Array(32)});
    const hosted = encodeFragmentLink({type: 1, host: 'elsewhere.example', username: 'alice'});

    expect(() => writeCrossServerProfileContext(storage, 'chat.example', invite)).toThrow(/server-local/);
    expect(() => writeCrossServerProfileContext(storage, 'chat.example', hosted)).toThrow(/server-local/);
    expect(storage.getItem(CROSS_SERVER_PROFILE_CONTEXT_KEY)).toBeNull();
  });

  it('rejects invalid persisted hosts and non-local pending fragments', () => {
    const hosted = encodeFragmentLink({type: 1, host: 'elsewhere.example', username: 'alice'});
    const invite = encodeFragmentLink({type: 5, secret: new Uint8Array(32)});
    const invalidContexts = [
      {host: 'CHAT.example'},
      {host: 'web.teagram.io'},
      {host: 'chat.example', pendingFragment: hosted},
      {host: 'chat.example', pendingFragment: invite}
    ];

    for(const context of invalidContexts) {
      const storage = memoryStorage();
      storage.setItem(CROSS_SERVER_PROFILE_CONTEXT_KEY, JSON.stringify(context));

      expect(readCrossServerProfileContext(storage)).toBeUndefined();
    }
  });
});
