import {render} from 'solid-js/web';
import deferredPromise from '@helpers/cancellablePromise';
import {getColorsFromWallPaper} from '@helpers/color';
import {ChatBackground as ChatBackgroundLayer} from '@components/chat/bubbles/chatBackground';
import {AppTheme} from '@config/state';
import {BaseTheme, WallPaper} from '@layer';
import type LazyLoadQueue from '@components/lazyLoadQueue';

/**
 * Creates a wallpaper preview tile without importing the full Background settings tab. The theme
 * picker uses the same preview surface as that tab, while the settings UI stays on demand.
 */
export default function addWallpaperPreview(
  wallPaper: WallPaper,
  container = document.createElement('div'),
  forBaseTheme?: BaseTheme['_'],
  size: {width: number, height: number} = {width: 72, height: 96},
  lazyLoadQueue?: LazyLoadQueue
) {
  const colors = getColorsFromWallPaper(wallPaper);
  const hasFile = wallPaper._ === 'wallPaper';
  const isPattern = hasFile && !!(wallPaper as WallPaper.wallPaper).pFlags.pattern;
  if((hasFile && isPattern && !colors)) {
    return;
  }

  container.classList.add('background-item');
  container.dataset.id = '' + wallPaper.id;

  const media = document.createElement('div');
  media.classList.add('background-item-media');
  // Skeleton: paint the tile with its own wallpaper colours synchronously (cheap CSS) so the grid
  // is never empty while the wallpaper file downloads and rasterizes.
  const skeletonStops = colors ? colors.split(',') : undefined;
  media.style.background = skeletonStops ?
    (skeletonStops.length > 1 ? `linear-gradient(135deg, ${skeletonStops.join(', ')})` : skeletonStops[0]) :
    '#000';
  container.append(media);

  const themeName: AppTheme['name'] =
    forBaseTheme === 'baseThemeTinted' ? 'tinted' :
    forBaseTheme === 'baseThemeNight' ? 'night' :
    'day';
  const theme = {name: themeName} as AppTheme;

  const deferred = deferredPromise<void>();
  let disposeRoot: (() => void) | undefined;
  let disposed = false;
  const mount = () => {
    if(disposed) return deferred;
    disposeRoot = render(() => (
      <ChatBackgroundLayer
        theme={theme}
        wallPaper={wallPaper}
        transition="instant"
        width={size.width}
        height={size.height}
        onReady={() => deferred.resolve()}
      />
    ), media);
    return deferred;
  };
  const dispose = () => {
    disposed = true;
    disposeRoot?.();
  };

  if(lazyLoadQueue) {
    lazyLoadQueue.push({div: container, load: () => mount()});
  } else {
    mount();
  }

  return {
    container,
    media,
    loadPromise: deferred as Promise<void>,
    dispose
  };
}
