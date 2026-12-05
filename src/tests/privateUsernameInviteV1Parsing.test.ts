import {describe, expect, it} from 'vitest';
import {parsePrivateUsernameInvite, parsePrivateUsernameInviteSecret} from '@/pages/privateUsernameAuth';
import {encodeFragmentLink} from '@/tests/helpers/fragmentLink';

describe('private username v1 invite parsing', () => {
  it('decodes a pasted default-server v1 invite link to its secret', async() => {
    await expect(parsePrivateUsernameInviteSecret('https://web.teagram.io/#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f'))
    .resolves.toBe('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');
  });

  it('keeps the host named by a pasted v1 invite with its secret', async() => {
    const fragment = encodeFragmentLink({
      type: 5,
      host: 'chat.example',
      secret: Uint8Array.from({length: 32}, (_, index) => index)
    });

    await expect(parsePrivateUsernameInvite(`https://web.teagram.io/${fragment}`)).resolves.toEqual({
      secret: '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f',
      host: 'chat.example'
    });
    await expect(parsePrivateUsernameInviteSecret(`https://web.teagram.io/${fragment}`))
    .resolves.toBe('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');
  });
});
