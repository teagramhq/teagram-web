const normalizeModuleId = (id: string) => id.split(String.fromCharCode(92)).join('/');

const isStyleModule = (id: string) => {
  const path = normalizeModuleId(id);
  return [
    'src/materialize.scss',
    'src/scss/style.scss',
    'src/pages/authFlow.module.scss',
    'src/components/chatTips/chatTips.module.scss',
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
  return [
    'src/config/modes.ts',
    'src/config/debug.ts',
    'src/environment/userAgent.ts',
    'src/components/animationIntersector.ts',
    'src/components/autoHeight.tsx',
    'src/helpers/animation.ts',
    'src/helpers/eventListenerBase.ts',
    'src/helpers/dom/isKeyboardControl.ts',
    'src/lib/logger.ts',
    'src/lib/richTextProcessor/mergeEntities.ts',
    'src/lib/superMessagePort.ts'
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
  name: 'chat-tips',
  priority: 90,
  includeDependenciesRecursively: false,
  test: isChatTipModule
}];
