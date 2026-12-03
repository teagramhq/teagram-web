import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@config/serverContext', () => {
  throw new Error('The fragment link codec must not import server context');
});

import {
  decodeFragmentLink,
  dispatchDefaultServerFragmentLink,
  encodeFragmentLink,
  FragmentLinkError,
  isDispatchableFragment,
  resolvePrivateUsernameV1InviteSecret,
  type FragmentLink
} from '@/lib/fragmentLink';

type VectorInput = {
  type: number,
  host?: string,
  username?: string,
  channel_id?: string,
  message_id?: string,
  join_hash_hex?: string,
  secret_hex?: string,
  short_name?: string
};

type Vector = {
  name: string,
  input: VectorInput,
  code: string,
  rule?: string
};

const vectors = JSON.parse(readFileSync(resolve(process.cwd(), 'src/tests/fixtures/fragment-link-v1-vectors.json'), 'utf8')) as {
  valid: Vector[],
  invalid: Vector[]
};

function bytesFromHex(value: string) {
  return new Uint8Array((value.match(/.{2}/g) || []).map((part) => parseInt(part, 16)));
}

function linkFromInput(input: VectorInput): FragmentLink {
  const host = input.host ? {host: input.host} : {};
  switch(input.type) {
    case 1:
      return {type: 1, ...host, username: input.username!};
    case 2:
      return {type: 2, ...host, username: input.username!, messageId: BigInt(input.message_id!)};
    case 3:
      return {type: 3, ...host, channelId: BigInt(input.channel_id!), messageId: BigInt(input.message_id!)};
    case 4:
      return {type: 4, ...host, hash: bytesFromHex(input.join_hash_hex!)};
    case 5:
      return {type: 5, ...host, secret: bytesFromHex(input.secret_hex!)};
    case 6:
      return {type: 6, ...host, shortName: input.short_name!};
    case 7:
      return {type: 7, ...host, shortName: input.short_name!};
    default:
      throw new Error(`Unknown test vector type ${input.type}`);
  }
}

describe('v1 fragment link codec', () => {
  it.each(vectors.valid)('decodes $name and reproduces its canonical code', (vector) => {
    const link = linkFromInput(vector.input);

    expect(decodeFragmentLink(vector.code)).toEqual(link);
    expect(encodeFragmentLink(link)).toBe(vector.code);
  });

  it.each(vectors.invalid)('rejects $name by its declared rule', (vector) => {
    let error: unknown;
    try {
      decodeFragmentLink(vector.code);
    } catch(caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(FragmentLinkError);
    expect((error as FragmentLinkError).kind).toBe(vector.rule);
  });

  it('reports a missing header for an empty v1 fragment', () => {
    expect(() => decodeFragmentLink('#~')).toThrowError(expect.objectContaining({kind: 'missing_field'}));
  });

  it('does not dispatch invalid or hosted links to a network-capable handler', async() => {
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    const dispatch = vi.fn(() => { void fetch('/should-not-run'); });

    try {
      await expect(dispatchDefaultServerFragmentLink('#~*', dispatch, true)).resolves.toBe(true);
      await expect(dispatchDefaultServerFragmentLink('#~YQsL89lf9Nd0cL6ssQHDpNc', dispatch, true)).resolves.toBe(true);
      expect(dispatch).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not dispatch default-host links from a custom server runtime', async() => {
    const dispatch = vi.fn();

    await expect(dispatchDefaultServerFragmentLink('#~QQHDpNc', dispatch, false)).resolves.toBe(true);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('rethrows unexpected errors while resolving an invite fragment', () => {
    const failure = new Error('unexpected encoder failure');
    vi.stubGlobal('btoa', () => { throw failure; });
    try {
      expect(() => resolvePrivateUsernameV1InviteSecret('#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f')).toThrow(failure);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('dispatches an explicit exact-default-host link only in the default profile', async() => {
    const dispatch = vi.fn();
    const fragment = encodeFragmentLink({type: 1, host: 'web.teagram.io', username: 'alice'});

    expect(isDispatchableFragment(fragment, true)).toBe(true);
    expect(isDispatchableFragment(fragment, false)).toBe(false);
    await expect(dispatchDefaultServerFragmentLink(fragment, dispatch, true)).resolves.toBe(true);
    expect(dispatch).toHaveBeenCalledWith({type: 1, host: 'web.teagram.io', username: 'alice'});
  });

  it('dispatches a default-server type-5 invite but keeps it out of generic validation', async() => {
    const dispatch = vi.fn();
    const invite = encodeFragmentLink({type: 5, secret: Uint8Array.from({length: 32}, (_, index) => index)});

    await expect(dispatchDefaultServerFragmentLink(invite, dispatch, true)).resolves.toBe(true);
    expect(dispatch).toHaveBeenCalledWith(decodeFragmentLink(invite));
    expect(isDispatchableFragment(invite, true)).toBe(false);
  });
});
