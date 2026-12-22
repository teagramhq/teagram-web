import compareUint8Arrays from '@helpers/bytes/compareUint8Arrays';

/**
 * Every encryption starts with a fresh random IV, so the head of a record tells it apart from any other one
 */
export default function isSameEncryptedRecord(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && compareUint8Arrays(a.subarray(0, 32), b.subarray(0, 32));
}
