import {makeMediaSize} from '@helpers/mediaSize';
import {PHOTO_COMPRESSED_QUALITY, PHOTO_HEAVY_BYTES} from '@helpers/canvas/photoUploadLimits';

const PHOTO_SIDE_LIMIT = 2560;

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
