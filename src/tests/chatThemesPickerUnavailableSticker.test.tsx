import {expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';

const mocks = vi.hoisted(() => ({
  getThemes: vi.fn(),
  getAnimatedEmojiStickerSet: vi.fn(),
  wrapStickerEmoji: vi.fn(),
  applyTheme: vi.fn()
}));

vi.mock('@lib/rootScope', () => ({default: {managers: {
  appThemesManager: {getThemes: mocks.getThemes},
  appStickersManager: {getAnimatedEmojiStickerSet: mocks.getAnimatedEmojiStickerSet}
}}}));
vi.mock('@components/scrollable', () => ({
  ScrollableX: class {
    container = document.createElement('div');
    append(...elements: Node[]) { this.container.append(...elements); }
  }
}));
vi.mock('@components/sidebarLeft/tabs/background', () => ({AppBackgroundTab: {addWallPaper: vi.fn()}}));
vi.mock('@helpers/dom/clickEvent', () => ({attachClickEvent: vi.fn()}));
vi.mock('@helpers/dom/attachListNavigation', () => ({attachPickerGrid: vi.fn(() => vi.fn())}));
vi.mock('@helpers/dom/findUpClassName', () => ({default: vi.fn()}));
vi.mock('@helpers/listenerSetter', () => ({default: class {removeAll() {}}}));
vi.mock('@helpers/solid/createMiddleware', () => ({default: () => ({get: () => () => true})}));
vi.mock('@environment/userAgent', () => ({IS_SAFARI: false}));
vi.mock('@config/state', () => ({default: {}, DEFAULT_THEME: {id: '', pFlags: {default: true}, settings: []}}));
vi.mock('@config/themePresets', () => ({blendWallpaperForTinted: vi.fn()}));
vi.mock('@lib/langPack', () => ({default: {format: vi.fn(() => '')}}));
vi.mock('@helpers/themeController', () => ({default: {applyTheme: mocks.applyTheme}}));
vi.mock('@helpers/liteMode', () => ({default: {isAvailable: vi.fn(() => true)}}));
vi.mock('@components/wrappers/stickerEmoji', () => ({default: mocks.wrapStickerEmoji}));

import ChatThemesPicker from '@components/chatThemesPicker';

it('keeps rendering when a theme emoticon sticker is unavailable', async() => {
  mocks.getThemes.mockResolvedValue([{
    id: 1,
    emoticon: '📁',
    pFlags: {default: true},
    settings: [{base_theme: {_: 'baseThemeClassic'}, accent_color: '#000000'}]
  }]);
  mocks.getAnimatedEmojiStickerSet.mockResolvedValue(undefined);
  mocks.wrapStickerEmoji.mockResolvedValue(undefined);

  const container = document.createElement('div');
  document.body.append(container);
  let resolveReady: () => void = () => {};
  const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
  const dispose = render(() => <ChatThemesPicker
    selectedId={() => '1'}
    onSelect={() => {}}
    baseTheme={() => 'baseThemeClassic'}
    onReady={() => resolveReady()}
  />, container);

  try {
    await ready;
    expect(container.querySelector('.theme-emoticon')).not.toBeNull();
    expect(mocks.wrapStickerEmoji).toHaveBeenCalledOnce();
  } finally {
    dispose();
    container.remove();
  }
});
