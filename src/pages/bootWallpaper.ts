import {buildContent} from '@components/chat/bubbles/backgroundContent';
import {SETTINGS_INIT} from '@config/state';
import themeController from '@helpers/themeController';
import styles from '@components/chat/bubbles/chatBackground.module.scss';

// The default wallpaper behind the card drawn before the app: the app's own isn't there yet, and
// the card would stand on a bare page and jump when the app's takes over.
export function createBootWallpaper(night: boolean) {
  const layer = document.createElement('div');
  layer.className = styles.Layer;
  const slot = document.createElement('div');
  layer.append(slot);

  const theme = SETTINGS_INIT.themes.find(({name}) => name === (night ? 'night' : 'day'));
  const built = buildContent(slot, {theme, wallPaper: themeController.getThemeSettings(theme).wallpaper},
    '/assets/img/pattern.svg', window.innerWidth, window.innerHeight);
  slot.className = `${styles.Slot} ${styles.SlotActive} ${styles.IsPattern}`;
  slot.append(built.gradientCanvas, built.patternCanvas);

  return {
    layer,
    cleanup() {
      built.patternRenderer?.cleanup(built.patternCanvas);
      built.gradientRenderer?.cleanup();
    }
  };
}
