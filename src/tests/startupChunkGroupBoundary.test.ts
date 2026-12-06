// @vitest-environment node
import {STARTUP_CHUNK_GROUPS} from '../../scripts/startupChunkGroups';

const groupFor = (moduleId: string) => STARTUP_CHUNK_GROUPS.find(({test}) => test(moduleId))?.name;

test('startup stylesheet group contains no executable support modules', () => {
  expect(groupFor('src/scss/style.scss')).toBe('style');
  expect(groupFor('src/pages/authFlow.module.scss')).toBe('style');
  expect(groupFor('src/components/chatTips/chatTips.module.scss')).toBe('style');
  expect(groupFor('src/components/autoHeight.module.scss')).toBe('style');
  expect(groupFor('src/components/popups/datePicker.tsx')).toBeUndefined();
  expect(groupFor('src/lib/appImManager.ts')).toBeUndefined();
});

test('startup support group folds the shared startup modules', () => {
  for(const moduleId of [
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
    'src/lib/superMessagePort.ts',
    '\u0000vite/modulepreload-polyfill.js'
  ]) {
    expect(groupFor(moduleId), moduleId).toBe('startup-support');
  }

  expect(groupFor('src/lib/rootScope.ts')).toBeUndefined();
});

test('chat-tip chunks fold together without pulling unrelated components in', () => {
  for(const moduleId of [
    'src/components/chatTips/index.tsx',
    'src/components/chatTips/appearanceCard.tsx',
    'src/components/chatTips/visitedTipCard.tsx',
    'src/components/chatThemesPicker.tsx',
    'src/components/sidebarLeft/tabs/backgroundPreview.tsx'
  ]) {
    expect(groupFor(moduleId), moduleId).toBe('chat-tips');
  }

  expect(groupFor('src/components/sidebarLeft/tabs/background.tsx')).toBeUndefined();
  expect(groupFor('src/components/call/settingsPopup.tsx')).toBeUndefined();
});
