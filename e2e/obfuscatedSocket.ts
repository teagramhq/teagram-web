// The client's side of the obfuscated abridged transport, read the way the server reads it, so a
// browser test can count key exchanges and refuse them.
import {createCipheriv, createDecipheriv} from 'node:crypto';

export function createObfuscatedReader(onFrame: (frame: Buffer) => void) {
  let decipher: ReturnType<typeof createDecipheriv>;
  let cipher: ReturnType<typeof createCipheriv>;
  let plain = Buffer.alloc(0);

  return {
    read(message: Buffer) {
      let data = Buffer.from(message);
      if(!decipher) {
        const reversed = Buffer.from(data.subarray(0, 64)).reverse();
        decipher = createDecipheriv('aes-256-ctr', data.subarray(8, 40), data.subarray(40, 56));
        cipher = createCipheriv('aes-256-ctr', reversed.subarray(8, 40), reversed.subarray(40, 56));
        data = decipher.update(data).subarray(64);
      } else {
        data = decipher.update(data);
      }

      plain = Buffer.concat([plain, data]);
      while(plain.length) {
        const long = plain[0] === 0x7f;
        if(long && plain.length < 4) return;
        const header = long ? 4 : 1;
        const length = (long ? plain.readUIntLE(1, 3) : plain[0]) * 4;
        if(plain.length < header + length) return;
        const frame = plain.subarray(header, header + length);
        plain = plain.subarray(header + length);
        onFrame(frame);
      }
    },
    // a `-429` transport error: how the server refuses a key exchange at its limit
    rateLimitRefusal() {
      const refusal = Buffer.alloc(5);
      refusal[0] = 1;
      refusal.writeInt32LE(-429, 1);
      return cipher.update(refusal);
    }
  };
}

// 0 while the client has no key for the connection yet
export const getAuthKeyId = (frame: Buffer) => frame.length >= 8 ? frame.readBigUInt64LE(0) : BigInt(0);

// an unencrypted `req_pq_multi` opens a key exchange
export const isKeyExchangeStart = (frame: Buffer) =>
  frame.length >= 24 && getAuthKeyId(frame) === BigInt(0) && frame.readUInt32LE(20) === 0xbe7e8ef1;
