import {makeMediaSize} from '@helpers/mediaSize';
import {PHOTO_COMPRESSED_QUALITY, PHOTO_HEAVY_BYTES, PHOTO_SIDE_LIMIT, PHOTO_UPLOAD_MAX_BYTES} from '@helpers/canvas/photoUploadLimits';

/**
 * What to re-encode to JPEG: oversized images are resized and heavy lossless ones
 * compressed. The server takes photos as JPEG only, up to a size, so `asPhoto` also
 * re-encodes every other still image, and compresses anything over that size.
 */
export default function photoUploadPreparation(
  width: number,
  height: number,
  mimeType: MTMimeType,
  fileSize: number,
  asPhoto = false
) {
  const heavy = (mimeType === 'image/png' || mimeType === 'image/bmp') && fileSize > PHOTO_HEAVY_BYTES ||
    asPhoto && fileSize > PHOTO_UPLOAD_MAX_BYTES;
  if(mimeType === 'image/gif' || !(
    Math.max(width, height) > PHOTO_SIDE_LIMIT || heavy ||
    asPhoto && mimeType !== 'image/jpeg'
  )) return;

  return {
    boxSize: makeMediaSize(Math.min(width, PHOTO_SIDE_LIMIT), Math.min(height, PHOTO_SIDE_LIMIT)),
    mediaSize: makeMediaSize(width, height),
    quality: heavy ? PHOTO_COMPRESSED_QUALITY : undefined,
    // JPEG has no transparency, and a canvas encodes it as black
    background: '#fff'
  };
}

/**
 * `photoUploadPreparation` for the file at hand. A name or a type says nothing of the bytes, and the
 * server reads the bytes, so a still photo is a JPEG only if it starts as one, whatever it is called.
 * Apart from the encoder, so that a file that needs none never waits for it.
 */
export async function readPhotoPreparation(
  image: HTMLImageElement,
  mimeType: MTMimeType,
  file: Blob,
  asPhoto: boolean
) {
  if(asPhoto && mimeType !== 'image/gif') {
    const [first, second, third] = new Uint8Array(await file.slice(0, 3).arrayBuffer());
    if(first === 0xff && second === 0xd8 && third === 0xff) mimeType = 'image/jpeg';
    else if(mimeType === 'image/jpeg') mimeType = undefined;
  }

  return photoUploadPreparation(image.naturalWidth, image.naturalHeight, mimeType, file.size, asPhoto);
}

/**
 * A GIF declared as something else, under its own type: it is to keep its animation, which encoding
 * it as a still photo would lose. Nothing for every other file.
 */
export async function readMislabeledGif(file: File) {
  if(file.type === 'image/gif') return;
  const [first, second, third] = new Uint8Array(await file.slice(0, 3).arrayBuffer());
  if(first !== 0x47 || second !== 0x49 || third !== 0x46) return; // * "GIF"
  return new File([file], file.name, {type: 'image/gif', lastModified: file.lastModified});
}
