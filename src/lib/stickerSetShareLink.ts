import {SHORT_NAME_PATTERN} from '@helpers/stickerPackCommon';
import {buildFragmentLinkURL} from '@helpers/fragmentLinkURL';
import {parseStickerSetLinkPrefix, stickerSetLinkLogger} from '@helpers/stickerSetLink';

// Loads with the link chunk: worker code reads sticker links through `stickerSetLink`, which must not reach the encoder.
export async function createStickerSetShareLink(prefix: string, shortName: string, isEmoji: boolean) {
  if(!SHORT_NAME_PATTERN.test(shortName)) throw new Error('Invalid sticker set short name');

  const base = parseStickerSetLinkPrefix(prefix);
  if(!base) {
    stickerSetLinkLogger.error('Rejected invalid sticker set link prefix', prefix);
    throw new Error('Invalid sticker set link prefix');
  }

  return buildFragmentLinkURL({type: isEmoji ? 7 : 6, shortName});
}
