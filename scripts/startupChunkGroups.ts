const normalizeModuleId = (id: string) => id.split(String.fromCharCode(92)).join('/');

const isStyleModule = (id: string) => {
  const path = normalizeModuleId(id);
  return [
    'src/materialize.scss',
    'src/scss/style.scss',
    'src/pages/authFlow.module.scss',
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

export const STARTUP_CHUNK_GROUPS = [{
  name: 'style',
  priority: 100,
  includeDependenciesRecursively: false,
  test: isStyleModule
}, {
  name: 'chat-tips',
  priority: 90,
  includeDependenciesRecursively: false,
  test: isChatTipModule
}];
