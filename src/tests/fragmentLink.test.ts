import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@config/serverContext', () => {
  throw new Error('The fragment link codec must not import server context');
});

import {
  createFragmentLink,
  decodeFragmentLink,
  dispatchDefaultServerFragmentLink,
  encodeFragmentLink,
  FragmentLinkError,
  isDispatchableFragment,
  resolvePrivateUsernameV1InviteSecret,
  withFragmentLinkHost,
  type FragmentLinkInput,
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
      return createFragmentLink({type: 1, ...host, username: input.username!});
    case 2:
      return createFragmentLink({type: 2, ...host, username: input.username!, messageId: BigInt(input.message_id!)});
    case 3:
      return createFragmentLink({type: 3, ...host, channelId: BigInt(input.channel_id!), messageId: BigInt(input.message_id!)});
    case 4:
      return createFragmentLink({type: 4, ...host, hash: bytesFromHex(input.join_hash_hex!)});
    case 5:
      return createFragmentLink({type: 5, ...host, secret: bytesFromHex(input.secret_hex!)});
    case 6:
      return createFragmentLink({type: 6, ...host, shortName: input.short_name!});
    case 7:
      return createFragmentLink({type: 7, ...host, shortName: input.short_name!});
    default:
      throw new Error(`Unknown test vector type ${input.type}`);
  }
}

describe('v1 fragment link codec', () => {
  it('validates link construction and gives a missing host one representation', () => {
    expect(() => createFragmentLink({type: 1, username: 'a'})).toThrowError(expect.objectContaining({kind: 'invalid_username'}));
    expect(() => createFragmentLink({type: 2, username: 'alice', messageId: BigInt(0)})).toThrowError(expect.objectContaining({kind: 'invalid_id'}));
    expect(() => createFragmentLink({type: 3, channelId: BigInt('9223372036854775808'), messageId: BigInt(1)}))
      .toThrowError(expect.objectContaining({kind: 'invalid_id'}));
    expect(() => createFragmentLink({type: 5, secret: new Uint8Array(31)})).toThrowError(expect.objectContaining({kind: 'invalid_secret'}));
    expect(() => createFragmentLink({type: 6, shortName: 'not valid'})).toThrowError(expect.objectContaining({kind: 'invalid_text'}));
    const emptyHost = createFragmentLink({type: 1, host: '', username: 'alice'});
    const undefinedHost = createFragmentLink({type: 1, host: undefined, username: 'alice'});
    expect(emptyHost).toEqual({type: 1, username: 'alice'});
    expect(Object.prototype.hasOwnProperty.call(emptyHost, 'host')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(undefinedHost, 'host')).toBe(false);
  });

  it('keeps the link variant when adding a host', () => {
    const hosted = withFragmentLinkHost(createFragmentLink({type: 1, username: 'alice'}), 'chat.example');
    const profileType: 1 = hosted.type;

    expect(profileType).toBe(1);
    expect(hosted.host).toBe('chat.example');
  });

  it('does not let raw link data satisfy the encoder type', () => {
    if(false) {
      // @ts-expect-error fragment links must come from the validating constructor
      const rawLink: FragmentLink = {type: 1, username: 'alice'};
      encodeFragmentLink(rawLink);
    }
  });

  it('does not preserve validation when a link copy changes a field', () => {
    if(false) {
      const link = createFragmentLink({type: 1, username: 'alice'});
      // @ts-expect-error changing a copied field invalidates the constructor's validation
      const modifiedLink: FragmentLink = {...link, username: 'a'};
      encodeFragmentLink(modifiedLink);
    }
  });

  it('copies inherited variant fields into the validated result', () => {
    const input = Object.assign(Object.create({get username() { return 'alice'; }}), {type: 1}) as FragmentLinkInput;
    const link = createFragmentLink(input);

    expect(link).toEqual({type: 1, username: 'alice'});
    expect(Object.isFrozen(link)).toBe(true);
    expect(encodeFragmentLink(link)).toBe(encodeFragmentLink(createFragmentLink({type: 1, username: 'alice'})));
  });

  it('keeps invite secrets encodable after transferring an exposed copy', () => {
    const link = createFragmentLink({type: 5, secret: Uint8Array.from({length: 32}, (_, index) => index)});
    const encoded = encodeFragmentLink(link);
    const visibleSecret = link.secret;

    structuredClone(visibleSecret.buffer, {transfer: [visibleSecret.buffer]});

    expect(encodeFragmentLink(link)).toBe(encoded);
  });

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
    const fragment = encodeFragmentLink(createFragmentLink({type: 1, host: 'web.teagram.io', username: 'alice'}));

    expect(isDispatchableFragment(fragment, true)).toBe(true);
    expect(isDispatchableFragment(fragment, false)).toBe(false);
    await expect(dispatchDefaultServerFragmentLink(fragment, dispatch, true)).resolves.toBe(true);
    expect(dispatch).toHaveBeenCalledWith({type: 1, host: 'web.teagram.io', username: 'alice'});
  });

  it('dispatches a default-server type-5 invite but keeps it out of generic validation', async() => {
    const dispatch = vi.fn();
    const invite = encodeFragmentLink(createFragmentLink({type: 5, secret: Uint8Array.from({length: 32}, (_, index) => index)}));

    await expect(dispatchDefaultServerFragmentLink(invite, dispatch, true)).resolves.toBe(true);
    expect(dispatch).toHaveBeenCalledWith(decodeFragmentLink(invite));
    expect(isDispatchableFragment(invite, true)).toBe(false);
  });
});
