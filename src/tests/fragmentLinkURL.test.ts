import {afterEach, describe, expect, it, vi} from 'vitest';
import {buildFragmentLinkURL, buildFragmentLinkURLOrReport} from '@helpers/fragmentLinkURL';

vi.mock('@helpers/loadFragmentLinks', async() => {
  const {encodeFragmentLink} = await import('@lib/fragmentLink');
  return {loadFragmentLinks: async() => ({encodeFragmentLink})};
});

describe('v1 fragment link URL builder', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('builds public share URLs with the canonical web fragment', async() => {
    await expect(buildFragmentLinkURL({type: 1, username: 'alice'})).resolves.toBe('https://web.teagram.io/#~QQHDpNc');
    await expect(buildFragmentLinkURL({type: 2, username: 'alice', messageId: BigInt(1)}))
      .resolves.toBe('https://web.teagram.io/#~QgQBw6TXAQ');
    await expect(buildFragmentLinkURL({type: 3, channelId: BigInt(123456789), messageId: BigInt(42)}))
      .resolves.toBe('https://web.teagram.io/#~QwQHW80VKg');
  });

  it('keeps discussion reply targets in the v1 fragment with no query data', async() => {
    await expect(buildFragmentLinkURL({type: 2, username: 'alice', messageId: BigInt(43)}))
      .resolves.toBe('https://web.teagram.io/#~QgQBw6TXKw');
  });

  it('builds hosted links for a custom server without making them dispatchable here', async() => {
    const customServerId = `custom-${'a'.repeat(64)}`;
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', customServerId);
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_HOST__', 'chat.example.org');

    const url = await buildFragmentLinkURL({type: 1, username: 'alice'});
    expect(url).toBe('https://web.teagram.io/#~YQsL89lf9Nd0cL6ssQHDpNc');
  });

  it('rejects a missing custom host asynchronously', async() => {
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', `custom-${'b'.repeat(64)}`);
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_HOST__', undefined);

    let result!: Promise<string>;
    expect(() => { result = buildFragmentLinkURL({type: 1, username: 'alice'}); }).not.toThrow();
    await expect(result).rejects.toThrow('No server host');
  });

  it('reports a failed build once and resolves to undefined', async() => {
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_ID__', `custom-${'c'.repeat(64)}`);
    vi.stubGlobal('__TEAGRAM_ACTIVE_SERVER_HOST__', undefined);
    const onError = vi.fn();

    await expect(buildFragmentLinkURLOrReport(() => ({type: 1, username: 'alice'}), onError)).resolves.toBeUndefined();

    expect(onError).toHaveBeenCalledOnce();
  });

  it('reports a failed link lookup the same way', async() => {
    const onError = vi.fn();

    await expect(buildFragmentLinkURLOrReport(async() => { throw new Error('peer lookup failed'); }, onError)).resolves.toBeUndefined();

    expect(onError).toHaveBeenCalledOnce();
  });

  it('returns the built URL when the link resolves', async() => {
    await expect(buildFragmentLinkURLOrReport(async() => ({type: 1, username: 'alice'}))).resolves.toBe('https://web.teagram.io/#~QQHDpNc');
  });
});
