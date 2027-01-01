import {onMount} from 'solid-js';
import {averageColor, averageColorFromCanvas} from '@helpers/averageColor';
import deferredPromise from '@helpers/cancellablePromise';
import highlightingColor from '@helpers/highlightingColor';
import ChatBackgroundGradientRenderer from '@components/chat/gradientRenderer';
import {WallPaper} from '@layer';
import {MyDocument} from '@appManagers/appDocsManager';
import appDownloadManager, {AppDownloadManager} from '@lib/appDownloadManager';
import rootScope from '@lib/rootScope';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import Section from '@components/section';
import Button from '@components/buttonTsx';
import {AppTheme, AppThemeSettings} from '@config/state';
import {blendWallpaperForTinted} from '@config/themePresets';
import themeController from '@helpers/themeController';
import {getColorsFromWallPaper} from '@helpers/color';
import ChatBackgroundStore from '@lib/chatBackgroundStore';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

const needBlur = (wallPaper: WallPaper, respectPattern = true) => {
  const blur = (wallPaper as WallPaper.wallPaper)?.settings?.pFlags?.blur;
  return !!(blur && (!respectPattern || !(wallPaper as WallPaper.wallPaper).pFlags.pattern));
};

const getWallPaperKey = (wallPaper: WallPaper) => '' + wallPaper.id;
const getWallPaperKeyFromTheme = (theme: AppTheme) => '' + (getWallPaperKey(themeController.getThemeSettings(theme)?.wallpaper) || '');

// ─────────────────────────────────────────────────────────────────────────────
// Static utility surface — kept on `AppBackgroundTab` so callers reaching it
// through `themeController.AppBackgroundTab` (set in appImManager) and direct
// imports keep working. Nothing here depends on the tab UI.
// ─────────────────────────────────────────────────────────────────────────────

export class AppBackgroundTab {
  public static tempId = 0;

  public static setBackgroundDocument = (
    wallPaper: WallPaper,
    themeSettings?: AppThemeSettings
  ) => {
    const managers = bindManagersToSession(rootScope.managers);
    const _tempId = ++AppBackgroundTab.tempId;
    const middleware = () => _tempId === AppBackgroundTab.tempId;

    const doc = (wallPaper as WallPaper.wallPaper).document as MyDocument;
    const deferred = deferredPromise<void>();
    let download: Promise<void> | ReturnType<AppDownloadManager['downloadMediaURL']>;
    const downloadWallPaper = () => appDownloadManager.downloadMediaURL({
      media: doc,
      queueId: hotReloadGuard.appImManager.chat.bubbles ? hotReloadGuard.appImManager.chat.bubbles.lazyLoadQueue.queueId : 0
    });
    if(doc) {
      download = downloadWallPaper();
      deferred.addNotifyListener = download.addNotifyListener.bind(download);
      deferred.cancel = download.cancel;
    } else {
      download = Promise.resolve();
    }

    download.then(async() => {
      if(!middleware()) {
        deferred.resolve();
        return;
      }

      const hadSettings = !!themeSettings;
      themeSettings ??= themeController.getThemeSettings(themeController.getTheme());
      // A caller without settings of its own lands here without a pre-blended wallpaper —
      // applyNewTheme would have already blended its argument, so it's safe to skip when the
      // caller passed an explicit themeSettings (which it does only from applyNewTheme). For
      // direct invocations on tinted base, run the same per-accent dark blend so wallpaper picks
      // sit in the Dark Blue palette like cloud-theme picks do.
      if(!hadSettings && themeController.getTheme().name === 'tinted') {
        wallPaper = blendWallpaperForTinted(wallPaper, themeSettings.accent_color);
      }
      const onReady = (url?: string) => {
        let getPixelPromise: Promise<Uint8ClampedArray>;
        const backgroundColor = getColorsFromWallPaper(wallPaper);
        if(url && !backgroundColor) {
          getPixelPromise = averageColor(url);
        } else {
          const {canvas} = ChatBackgroundGradientRenderer.create(backgroundColor);
          getPixelPromise = Promise.resolve(averageColorFromCanvas(canvas));
        }

        const slug = (wallPaper as WallPaper.wallPaper).slug;
        Promise.all([
          getPixelPromise,
          ChatBackgroundStore.saveWallPaperToCache(slug, url)
        ]).then(([pixel]) => {
          if(!middleware()) {
            deferred.resolve();
            return;
          }

          const hsla = highlightingColor(Array.from(pixel) as any);

          if(hadSettings) {
            // applyNewTheme handed us a plain, mutable settings object (part of the themes
            // array it persists itself right after) — mutate it in place.
            themeSettings.wallpaper = wallPaper;
            themeSettings.highlightingColor = hsla;
          } else {
            // No settings from the caller: there's no pre-built settings object, so
            // `themeSettings` is a readonly Solid store node and assigning to it is silently
            // dropped. Persist the pick through the store setter instead — it updates the store
            // synchronously (so the applyCurrentTheme read below resolves the new wallpaper) and
            // saves it to state.
            themeController.setWallpaperForCurrentTheme(wallPaper, hsla);
          }

          hotReloadGuard.appImManager.applyCurrentTheme({
            slug,
            backgroundUrl: url,
            broadcastEvent: true
          }).then(deferred.resolve.bind(deferred));
        });
      };

      if(!doc) {
        onReady();
        return;
      }

      const cacheContext = await managers.thumbsStorage.getCacheContext(doc);
      if(needBlur(wallPaper)) {
        setTimeout(async() => {
          try {
            if(!middleware()) {
              deferred.resolve();
              return;
            }

            const currentCacheContext = await managers.thumbsStorage.getCacheContext(doc);
            const sourceUrl = currentCacheContext.url || await downloadWallPaper();
            if(!middleware()) {
              deferred.resolve();
              return;
            }

            const url = await ChatBackgroundStore.blurWallPaperImage(sourceUrl);
            if(!middleware()) {
              deferred.resolve();
              return;
            }

            onReady(url);
          } catch(error) {
            deferred.reject(error);
          }
        }, 200);
      } else if(middleware()) {
        onReady(cacheContext.url);
      }
    });

    return deferred;
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Tab UI — Solid component. The server has no wallpaper pictures and takes no
// upload, so the screen offers a colour and the way back to the default.
// ─────────────────────────────────────────────────────────────────────────────

const ChatBackground = () => {
  const [tab] = useSuperTab();

  onMount(() => {
    tab.container.classList.add('background-container', 'background-image-container');
  });

  return (
    <Section>
      <Button
        class="btn-primary btn-transparent"
        icon="colorize"
        text="SetColor"
        onClick={() => tab.slider.createTab(hotReloadGuard.tabs.AppBackgroundColorTab).open()}
      />
      <Button
        class="btn-primary btn-transparent"
        icon="favourites"
        text="Appearance.Reset"
        onClick={() => void themeController.resetActiveTheme()}
      />
    </Section>
  );
};

export default ChatBackground;
