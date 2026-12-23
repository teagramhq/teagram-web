import type photoUploadPreparation from '@helpers/canvas/photoUploadPreparation';
import type scaleMediaElement from '@helpers/canvas/scaleMediaElement';
import type {renderImageFromUrlPromise} from '@helpers/dom/renderImageFromUrl';
import type {ObjectURLScope} from '@helpers/objectUrl';

// A resize alone does not bound the encoded size, so a result over this budget is
// compressed — anything that already fits is left alone.
const PHOTO_MAX_BYTES = 6 * 1024 * 1024;

/**
 * Encodes `image` as `preparation` asks and points it at the result.
 *
 * Loaded on demand, to stay out of the startup bundle. Keep the imports type-only:
 * a value import makes the bundler move that helper into another startup chunk,
 * which costs more startup bytes than loading this file on demand saves.
 */
export default async function reencodePhoto(
  image: HTMLImageElement,
  preparation: ReturnType<typeof photoUploadPreparation>,
  compressedQuality: number,
  objectURLs: ObjectURLScope,
  scale: typeof scaleMediaElement,
  render: typeof renderImageFromUrlPromise
) {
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
    ({blob} = await encode(compressedQuality));
  }

  objectURLs.release(image.src);
  const url = objectURLs.create(blob);
  await render(image, url);

  return {url, blob};
}
