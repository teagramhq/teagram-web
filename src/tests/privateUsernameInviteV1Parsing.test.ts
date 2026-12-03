import {describe, expect, it} from 'vitest';
import {parsePrivateUsernameInviteSecret} from '@/pages/privateUsernameAuth';

describe('private username v1 invite parsing', () => {
  it('decodes a pasted default-server v1 invite link to its secret', async() => {
    await expect(parsePrivateUsernameInviteSecret('https://web.teagram.io/#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f'))
    .resolves.toBe('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');
  });
});
