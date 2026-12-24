export default function compareUint8Arrays(arr1: Uint8Array, arr2: Uint8Array) {
  if(arr1.length !== arr2.length) return false;

  // * not `every`: its callback per byte is ten times slower, which shows on a whole stored record
  for(let i = 0; i < arr1.length; ++i) {
    if(arr1[i] !== arr2[i]) return false;
  }

  return true;
}
