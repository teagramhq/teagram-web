import photoUploadPreparation from '@helpers/canvas/photoUploadPreparation';
import {PHOTO_COMPRESSED_QUALITY, PHOTO_UPLOAD_MAX_BYTES} from '@helpers/canvas/photoUploadLimits';
import type scaleMediaElement from '@helpers/canvas/scaleMediaElement';
import type {renderImageFromUrlPromise} from '@helpers/dom/renderImageFromUrl';
import type {ObjectURLScope} from '@helpers/objectUrl';

// A resize alone does not bound the encoded size, so a result over this budget is
// compressed — anything that already fits is left alone.
const PHOTO_MAX_BYTES = 6 * 1024 * 1024;
// * for the rare picture that stays over the server's limit once compressed
const PHOTO_FALLBACK_QUALITY = .8;

/**
 * Encodes `image` as `photoUploadPreparation` asks and points it at the result.
 * Returns nothing when the file can go out as it is.
 *
 * Loaded on demand, to stay out of the startup bundle. The helpers that startup
 * code also uses are passed in: importing them here makes the bundler move them
 * into another startup chunk, which costs more bytes than this file saves.
 */
export default async function reencodePhoto(
  image: HTMLImageElement,
  mimeType: MTMimeType,
  file: Blob,
  asPhoto: boolean,
  objectURLs: ObjectURLScope,
  scale: typeof scaleMediaElement,
  render: typeof renderImageFromUrlPromise
) {
  // * a name or a type can say JPEG of any bytes, and the server reads the bytes
  if(asPhoto && mimeType === 'image/jpeg') {
    const [first, second, third] = new Uint8Array(await file.slice(0, 3).arrayBuffer());
    if(first !== 0xff || second !== 0xd8 || third !== 0xff) mimeType = undefined;
  }

  const preparation = photoUploadPreparation(image.naturalWidth, image.naturalHeight, mimeType, file.size, asPhoto);
  if(!preparation) return;

  const encode = (quality?: number) => scale({
    ...preparation,
    media: image,
    // Whatever came in, what leaves is JPEG: it is the only encoding every
    // re-encode reason wants (a resized photo, a flattened heavy PNG, a
    // photo in a format the server does not take) and the only one every browser can
    // produce — canvas encoding to e.g. image/heic yields nothing at all.
    mimeType: 'image/jpeg',
    quality
  });

  // Only drop quality when compressing a heavy image; a plain >2560 resize or
  // a format conversion keeps the default (near-lossless) quality.
  let {blob} = await encode(preparation.quality);
  if(preparation.quality === undefined && blob.size > PHOTO_MAX_BYTES) {
    ({blob} = await encode(PHOTO_COMPRESSED_QUALITY));
  }

  if(asPhoto && blob.size > PHOTO_UPLOAD_MAX_BYTES) {
    ({blob} = await encode(PHOTO_FALLBACK_QUALITY));
    // * the server would refuse it, so the caller has to hold the photo back
    if(blob.size > PHOTO_UPLOAD_MAX_BYTES) throw new Error('re-encoded image is over the upload limit');
  }

  const previous = image.src;
  const url = objectURLs.create(blob);
  await render(image, url);
  // * the renderer settles for a picture the browser can't decode too
  if(!image.naturalWidth) {
    objectURLs.release(url);
    // * not from its cache: the caller reads the size, which only a decode gives back
    await render(image, previous, false);
    throw new Error('re-encoded image did not decode');
  }

  // * only now: until here a caller may have to go on with the picture it had
  objectURLs.release(previous);

  return {url, blob};
}
