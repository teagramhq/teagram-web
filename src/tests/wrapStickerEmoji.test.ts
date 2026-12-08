import {expect, it, vi} from 'vitest';
vi.mock('@lib/rootScope', () => ({default: {managers: {}}}));
vi.mock('@components/wrappers/sticker', () => ({default: vi.fn()}));

import wrapStickerEmoji from '@components/wrappers/stickerEmoji';

it('leaves the placeholder intact when its emoji sticker is unavailable', async() => {
  const div = document.createElement('div');
  const getAnimatedEmojiSticker = vi.fn(() => undefined);

  await expect(wrapStickerEmoji({
    div,
    emoji: '📂',
    width: 128,
    height: 128,
    managers: {appStickersManager: {getAnimatedEmojiSticker}} as any
  })).resolves.toBeUndefined();

  expect(div.classList.contains('media-sticker-wrapper')).toBe(true);
  expect(getAnimatedEmojiSticker).toHaveBeenCalledWith('📂');
});
