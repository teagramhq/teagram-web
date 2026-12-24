import prepare from '@helpers/canvas/photoUploadPreparation';
import {PHOTO_HEAVY_BYTES, PHOTO_COMPRESSED_QUALITY} from '@helpers/canvas/photoUploadLimits';

describe('shared photo upload preparation', () => {
  test('preserves a small lossless photo and the size threshold itself', () => {
    expect(prepare(600, 400, 'image/png', PHOTO_HEAVY_BYTES)).toBeUndefined();
  });

  test.each(['image/png', 'image/bmp', 'image/webp'] as const)('re-encodes a small %s sent as a photo, on white', (mimeType) => {
    expect(prepare(800, 600, mimeType, 10, true)).toMatchObject({
      boxSize: {width: 800, height: 600},
      mediaSize: {width: 800, height: 600},
      background: '#fff'
    });
  });

  test('leaves a JPEG within the limits unchanged when sent as a photo', () => {
    expect(prepare(800, 600, 'image/jpeg', PHOTO_HEAVY_BYTES + 1, true)).toBeUndefined();
  });

  test('compresses a JPEG too large for the server, whatever its sides', () => {
    const cap = 10 * 1024 * 1024; // the server's limit for a photo
    expect(prepare(800, 600, 'image/jpeg', cap, true)).toBeUndefined();
    expect(prepare(800, 600, 'image/jpeg', cap + 1, true)).toMatchObject({
      boxSize: {width: 800, height: 600},
      quality: PHOTO_COMPRESSED_QUALITY
    });
    // a file goes as it is: only a photo has the limit
    expect(prepare(800, 600, 'image/jpeg', cap + 1)).toBeUndefined();
  });

  test('compresses a heavy lossless photo without upscaling it', () => {
    expect(prepare(600, 400, 'image/png', PHOTO_HEAVY_BYTES + 1)).toMatchObject({
      boxSize: {width: 600, height: 400},
      mediaSize: {width: 600, height: 400},
      quality: PHOTO_COMPRESSED_QUALITY
    });
  });

  test('limits an oversized photo without reducing resize quality', () => {
    expect(prepare(5000, 1200, 'image/jpeg', 10)).toMatchObject({
      boxSize: {width: 2560, height: 1200},
      mediaSize: {width: 5000, height: 1200},
      quality: undefined
    });
  });

  test('converts other formats only for a photo and leaves GIF conversion to its own path', () => {
    expect(prepare(600, 400, 'image/webp', 10)).toBeUndefined();
    expect(prepare(600, 400, 'image/webp', 10, true)).toBeDefined();
    expect(prepare(5000, 5000, 'image/gif', PHOTO_HEAVY_BYTES + 1, true)).toBeUndefined();
  });
});
