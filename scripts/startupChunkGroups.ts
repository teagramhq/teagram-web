const normalizeModuleId = (id: string) => id.split(String.fromCharCode(92)).join('/');

const isStyleModule = (id: string) => {
  const path = normalizeModuleId(id);
  return [
    'src/materialize.scss',
    'src/scss/style.scss',
    'src/pages/authFlow.module.scss',
    'src/components/chat/bubbles/chatBackground.module.scss',
    'src/components/autoHeight.module.scss'
  ].some((suffix) => path === suffix || path.endsWith('/' + suffix));
};

const isChatTipModule = (id: string) => {
  const path = normalizeModuleId(id);
  const isExactOrNestedPath = (suffix: string) => path === suffix || path.endsWith('/' + suffix);
  return path.includes('src/components/chatTips/') && /\.tsx?$/.test(path) ||
    isExactOrNestedPath('src/components/chatThemesPicker.tsx') ||
    isExactOrNestedPath('src/components/sidebarLeft/tabs/backgroundPreview.tsx');
};

const isStartupSupportModule = (id: string) => {
  const path = normalizeModuleId(id);
  if(path.endsWith('vite/modulepreload-polyfill.js')) return true;
  if(path.includes('/node_modules/big-integer/')) return true;
  return [
    'src/config/modes.ts',
    'src/config/serverHost.ts',
    'src/config/telegramBotApi.ts',
    'src/components/putPreloader.ts',
    'src/langBoot.ts',
    'src/helpers/dom/focusWhenSettled.ts',
    'src/components/chat/bubbles/backgroundContent.ts',
    'src/config/debug.ts',
    'src/environment/userAgent.ts',
    'src/components/animationIntersector.ts',
    'src/components/autoHeight.tsx',
    'src/helpers/animation.ts',
    'src/helpers/eventListenerBase.ts',
    'src/helpers/dom/isKeyboardControl.ts',
    'src/lib/logger.ts',
    'src/lib/richTextProcessor/mergeEntities.ts',
    'src/lib/superMessagePort.ts',
    'src/helpers/themeController.ts',
    'src/helpers/dom/customProperties.ts',
    'src/helpers/dom/iconButtonLabel.ts',
    'src/helpers/windowSize.ts',
    'src/config/transitions.ts',
    'src/config/font.ts',
    'src/helpers/solid/createUnifiedSignal.ts',
    'src/components/ripple.ts',
    'src/components/rippleElement.tsx'
  ].some((suffix) => path === suffix || path.endsWith('/' + suffix));
};

// * the controls the app's dialogs, buttons and toasts are made of: a chunk each on the way to the chat list
// * otherwise. Grouped without their dependencies, which would join what loads before sign-in
const isStartupUiModule = (id: string) => {
  const path = normalizeModuleId(id);
  return [
    'src/components/popups/indexTsx.tsx',
    'src/components/button.ts',
    'src/components/buttonTsx.tsx',
    'src/components/toast.ts',
    'src/helpers/dom/ensureButtonSemantics.ts',
    'src/helpers/dom/replaceContent.ts',
    'src/helpers/solid/i18n.tsx'
  ].some((suffix) => path === suffix || path.endsWith('/' + suffix));
};

export const STARTUP_CHUNK_GROUPS = [{
  name: 'style',
  priority: 100,
  includeDependenciesRecursively: false,
  test: isStyleModule
}, {
  name: 'startup-support',
  priority: 90,
  includeDependenciesRecursively: true,
  test: isStartupSupportModule
}, {
  name: 'startup-ui',
  priority: 80,
  includeDependenciesRecursively: false,
  test: isStartupUiModule
}, {
  name: 'chat-tips',
  priority: 90,
  includeDependenciesRecursively: false,
  test: isChatTipModule
}];
