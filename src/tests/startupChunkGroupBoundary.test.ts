// @vitest-environment node
import {STARTUP_CHUNK_GROUPS} from '../../scripts/startupChunkGroups';

const groupFor = (moduleId: string) => STARTUP_CHUNK_GROUPS.find(({test}) => test(moduleId))?.name;

test('startup stylesheet group contains no executable support modules', () => {
  expect(groupFor('src/scss/style.scss')).toBe('style');
  expect(groupFor('src/pages/authFlow.module.scss')).toBe('style');
  expect(groupFor('src/components/chatTips/chatTips.module.scss')).toBeUndefined();
  expect(groupFor('src/components/autoHeight.module.scss')).toBe('style');
  expect(groupFor('src/components/popups/datePicker.tsx')).toBeUndefined();
  expect(groupFor('src/lib/appImManager.ts')).toBeUndefined();
});

test('startup support group keeps the selected shared modules and their dependencies together', () => {
  expect(STARTUP_CHUNK_GROUPS.find(({name}) => name === 'startup-support')?.includeDependenciesRecursively).toBe(true);

  for(const moduleId of [
    'src/config/modes.ts',
    // shared by the card drawn before the app and the app: a chunk each on the way to the chat list otherwise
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
    '\u0000vite/modulepreload-polyfill.js'
  ]) {
    expect(groupFor(moduleId), moduleId).toBe('startup-support');
  }

  expect(groupFor('src/lib/rootScope.ts')).toBeUndefined();
});

test('the shared controls load as one chunk that leaves their dependencies where they are', () => {
  // a chunk each on the way to the chat list otherwise; with their dependencies they would load before sign-in
  expect(STARTUP_CHUNK_GROUPS.find(({name}) => name === 'startup-ui')?.includeDependenciesRecursively).toBe(false);

  for(const moduleId of [
    'src/components/popups/indexTsx.tsx',
    'src/components/button.ts',
    'src/components/buttonTsx.tsx',
    'src/components/toast.ts',
    'src/helpers/dom/ensureButtonSemantics.ts',
    'src/helpers/dom/replaceContent.ts',
    'src/helpers/solid/i18n.tsx'
  ]) {
    expect(groupFor(moduleId), moduleId).toBe('startup-ui');
  }
});

test('contacts tab stays outside manual startup chunks', () => {
  expect(groupFor('src/components/sidebarLeft/tabs/contacts.tsx')).toBeUndefined();
  expect(groupFor('src/components/sidebarLeft/tabs/contactsList.tsx')).toBeUndefined();
  expect(groupFor('src/components/contactsSelection.ts')).toBeUndefined();
});

test('chat tips stay in a separate chunk without absorbing their dependency graph', () => {
  expect(STARTUP_CHUNK_GROUPS.find(({name}) => name === 'chat-tips')?.includeDependenciesRecursively).toBe(false);

  for(const moduleId of [
    'src/components/chatTips/index.tsx',
    'src/components/chatTips/appearanceCard.tsx',
    'src/components/chatTips/visitedTipCard.tsx',
    'src/components/chatThemesPicker.tsx',
    'src/components/sidebarLeft/tabs/backgroundPreview.tsx'
  ]) {
    expect(groupFor(moduleId), moduleId).toBe('chat-tips');
  }

  for(const moduleId of [
    'src/helpers/themeController.ts',
    'src/helpers/dom/customProperties.ts',
    'src/helpers/dom/iconButtonLabel.ts',
    'src/helpers/windowSize.ts',
    'src/config/transitions.ts',
    'src/config/font.ts',
    'src/helpers/solid/createUnifiedSignal.ts',
    'src/components/ripple.ts',
    'src/components/rippleElement.tsx',
    '/repo/node_modules/.pnpm/big-integer@1.6.52/node_modules/big-integer/BigInteger.js'
  ]) {
    expect(groupFor(moduleId), moduleId).toBe('startup-support');
  }

  expect(groupFor('src/lib/calls/noiseSuppression/noiseSuppression.ts')).toBeUndefined();
  expect(groupFor('src/components/sidebarLeft/tabs/background.tsx')).toBeUndefined();
  expect(groupFor('src/components/call/settingsPopup.tsx')).toBeUndefined();
});
