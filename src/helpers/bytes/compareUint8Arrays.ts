export default function compareUint8Arrays(arr1: Uint8Array, arr2: Uint8Array) {
  if(arr1.length !== arr2.length) return false;
  if(arr1.length < 64 || ((arr1.byteOffset - arr2.byteOffset) & 3)) {
    return arr1.every((value, index) => value === arr2[index]);
  }

  let index = 0;
  while(index < arr1.length && ((arr1.byteOffset + index) & 3)) {
    if(arr1[index] !== arr2[index]) return false;
    index++;
  }

  const wordCount = (arr1.length - index) >>> 2;
  const words1 = new Uint32Array(arr1.buffer, arr1.byteOffset + index, wordCount);
  const words2 = new Uint32Array(arr2.buffer, arr2.byteOffset + index, wordCount);
  for(let word = 0; word < wordCount; ++word) {
    if(words1[word] !== words2[word]) return false;
  }

  index += wordCount << 2;
  for(; index < arr1.length; ++index) {
    if(arr1[index] !== arr2[index]) return false;
  }

  return true;
}
