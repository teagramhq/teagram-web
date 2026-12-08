import blurActiveElement from '@helpers/dom/blurActiveElement';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import loadFonts from '@helpers/dom/loadFonts';
import {doubleRaf} from '@helpers/schedulers';
import isNativeVoiceRecorderSupported from '@helpers/voiceRecorder/isNativeSupported';
import rootScope from '@lib/rootScope';
import {performancePhaseTrace} from '@lib/appManagers/performanceTrace';
import {logger} from '@lib/logger';

import {disposeActiveAuthFlow} from '@/pages/mountAuthFlow';

const log = logger('bootstrapIm');

let bootstrapped = false;

/**
 * Procedural replacement for the legacy `pageIm` `Page` instance.
 *
 * Marks the user as signed-in, shows the `#page-chats` container, kicks off
 * `appDialogsManager`, and tears down any active `<AuthCardsHost>`.
 *
 * Idempotent — calling it twice (e.g. once from inside the auth flow on success,
 * once from `src/index.ts` on a directly-signed-in boot) is a no-op the second
 * time.
 */
export async function bootstrapIm(): Promise<void> {
  if(bootstrapped) return;
  bootstrapped = true;

  const managers = bindManagersToSession(rootScope.managers);
  const pushAuthState = () => managers.appStateManager.pushToState('authState', {_: 'authStateSignedIn'});
  await (
    import.meta.env.VITE_PERF_TRACE === '1' ?
      performancePhaseTrace.track('main.bootstrapIm.authState', pushAuthState) :
      pushAuthState()
  );

  const pageChatsEl = document.getElementById('page-chats');
  if(pageChatsEl) pageChatsEl.style.display = '';

  blurActiveElement();

  // Skip the opus-recorder fallback chunk entirely on browsers that have the
  // WebCodecs-based native path. Saves ~80 KB of WASM-shipping JS on every
  // sign-in for ~94% of users (May 2026 baseline).
  const loadRecorder = (): Promise<{default: unknown} | null> => {
    return isNativeVoiceRecorderSupported() ? Promise.resolve(null) : import('@vendor/recorder.min.js' as any);
  };
  const recorderImport: Promise<{default: unknown} | null> = import.meta.env.VITE_PERF_TRACE === '1' ?
    performancePhaseTrace.track('main.bootstrapIm.recorder.import', loadRecorder) :
    loadRecorder();
  const importAppDialogsManager = () => importAppTopLevel();
  const appDialogsManagerImport = import.meta.env.VITE_PERF_TRACE === '1' ?
    performancePhaseTrace.track('main.bootstrapIm.appDialogsManager.import', importAppDialogsManager) :
    importAppDialogsManager();
  const loadBootstrapFonts = () => loadFonts();
  const fontsPromise = import.meta.env.VITE_PERF_TRACE === '1' ?
    performancePhaseTrace.track('main.bootstrapIm.fonts', loadBootstrapFonts) :
    loadBootstrapFonts();
  const loadVideoFrameCallbackPolyfill = () => {
    return 'requestVideoFrameCallback' in HTMLVideoElement.prototype ?
      Promise.resolve() :
      import('@helpers/dom/requestVideoFrameCallbackPolyfill');
  };
  const videoFrameCallbackPolyfillImport = import.meta.env.VITE_PERF_TRACE === '1' ?
    performancePhaseTrace.track('main.bootstrapIm.videoFrameCallbackPolyfill.import', loadVideoFrameCallbackPolyfill) :
    loadVideoFrameCallbackPolyfill();

  const loadBootstrapDependencies = () => Promise.all([
    appDialogsManagerImport,
    recorderImport,
    fontsPromise,
    videoFrameCallbackPolyfillImport
  ]);
  const [appDialogsManager, recorder] = await (
    import.meta.env.VITE_PERF_TRACE === '1' ?
      performancePhaseTrace.track('main.bootstrapIm.dependencies.wait', loadBootstrapDependencies) :
      loadBootstrapDependencies()
  );

  if(recorder) {
    (window as any).Recorder = recorder.default;
  }
  const mountChatlist = () => appDialogsManager.start();
  if(import.meta.env.VITE_PERF_TRACE === '1') {
    const startedAtEpochMs = performance.timeOrigin + performance.now();
    void managers.apiManager.startFirstDialogsDispatchTrace(startedAtEpochMs).catch((error) => {
      log.error('Failed to start first dialogs dispatch trace', error);
    });
    performancePhaseTrace.track('main.chatlist.mount', mountChatlist);
  } else {
    mountChatlist();
  }
  // start() toggles body.is-left-column-shown synchronously
  // (appImManager.selectTab(CHATLIST)). The .main-column transform/opacity
  // transition in _chats.scss is gated by :not(.has-auth-pages) so the bar
  // doesn't slide in from its off-screen handheld state. The two class
  // changes (add is-left-column-shown, remove has-auth-pages) would
  // otherwise batch into a single style commit and the gate would have no
  // effect — yield a frame so the committed state still has has-auth-pages
  // and the transform/opacity jump is instant.
  const waitForChatlistMount = () => doubleRaf();
  await (
    import.meta.env.VITE_PERF_TRACE === '1' ?
      performancePhaseTrace.track('main.bootstrapIm.chatlist.mount.wait', waitForChatlistMount) :
      waitForChatlistMount()
  );
  document.body.classList.remove('has-auth-pages');

  // Tear down the auth UI 1s after IM appears — same delay the legacy
  // `pageIm.onFirstMount` used so the cross-fade looks right.
  disposeActiveAuthFlow(1000);
}

let topLevel: Promise<typeof import('@lib/appDialogsManager')['default']>;

/**
 * The app's top level, and what <SolidJSHotReloadGuardProvider> hands down of it registered (src/index.ts lets the
 * provider fill it so before the app is up). Once, every caller waiting for the same load - and again after one that
 * failed. One after the other: two graphs that enter the app's import cycle at once race for its evaluation order (a
 * class can then be evaluated before the one it extends)
 */
export function importAppTopLevel() {
  return topLevel ??= (async() => {
    const {default: appDialogsManager} = await import('@lib/appDialogsManager');
    await import('@lib/solidjs/hotReloadGuardValue');
    return appDialogsManager;
  })().catch((err) => {
    topLevel = undefined;
    throw err;
  });
}

export default bootstrapIm;
