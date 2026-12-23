import {makeMediaSize} from '@helpers/mediaSize';

const PHOTO_SIDE_LIMIT = 2560;
export const PHOTO_HEAVY_BYTES = 2 * 1024 * 1024;
export const PHOTO_COMPRESSED_QUALITY = .9;
// The source size above only predicts the ENCODED size for the formats it names; a
// lossy source (HEIC, WEBP, AVIF) is small on disk yet re-encodes to ~12MB at full
// quality when it is detailed. So the encoded result is checked too, and only a
// result over this budget is compressed — anything that already fits is left alone.
export const PHOTO_MAX_BYTES = 6 * 1024 * 1024;

/**
 * What to re-encode to JPEG: oversized images are resized and heavy lossless ones
 * compressed. The server takes photos as JPEG only, so `asPhoto` also re-encodes
 * every other still image, whatever its size.
 */
export default function photoUploadPreparation(
  width: number,
  height: number,
  mimeType: MTMimeType,
  fileSize: number,
  asPhoto = false
) {
  const heavy = (mimeType === 'image/png' || mimeType === 'image/bmp') && fileSize > PHOTO_HEAVY_BYTES;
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
