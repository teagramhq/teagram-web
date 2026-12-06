// @vitest-environment node
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

const source = readFileSync(resolve(process.cwd(), 'src/components/chatTips/index.tsx'), 'utf8');
const appearanceCard = readFileSync(resolve(
  process.cwd(),
  'src/components/chatTips/appearanceCard.tsx'
), 'utf8');
const stickersCard = readFileSync(resolve(
  process.cwd(),
  'src/components/chatTips/stickersCard.tsx'
), 'utf8');
const visitedTipCard = readFileSync(resolve(
  process.cwd(),
  'src/components/chatTips/visitedTipCard.tsx'
), 'utf8');
const appImManager = readFileSync(resolve(process.cwd(), 'src/lib/appImManager.ts'), 'utf8');

test('chat-tip cards stay in separate chunks until their slot is visited', () => {
  const eagerCardImports = source.match(
    /^import .* from '@components\/chatTips\/(?:appearanceCard|chatsCard|stickersCard)'/gm
  ) ?? [];

  expect(eagerCardImports).toEqual([]);
  const lazyCardImports = [...source.matchAll(
    /lazy\(\(\) => import\('@components\/chatTips\/(appearanceCard|chatsCard|stickersCard)'\)\)/g
  )].map((match) => match[1]);
  expect(lazyCardImports).toEqual(['appearanceCard', 'stickersCard', 'chatsCard']);
  expect(source).toContain('<VisitedTipCard');

  const eagerSettingsTabImports = [appearanceCard, stickersCard].flatMap((card): string[] => (
    card.match(/^import .* from '@components\/solidJsTabs\/tabs'/gm) ?? []
  ));
  expect(eagerSettingsTabImports).toEqual([]);
  expect([appearanceCard, stickersCard].join('\n').match(
    /await import\('@components\/solidJsTabs\/tabs'\)/g
  )).toHaveLength(2);

  expect(visitedTipCard).toContain('createSignal(props.active)');
  expect(visitedTipCard).toContain('if(props.active) setVisited(true);');
  expect(visitedTipCard).toContain('<Show when={visited()}>');
});

test('empty-column tips load on first user interaction, outside startup measurement', () => {
  expect(appImManager).toMatch(/this\.columnEl\.addEventListener\('pointerenter', loadChatTips\)/);
  expect(appImManager).toMatch(/this\.columnEl\.addEventListener\('focusin', loadChatTips\)/);
  expect(appImManager).toMatch(/window\.addEventListener\('keydown', loadChatTips\)/);
  expect(appImManager).toMatch(/this\.columnEl\.removeEventListener\('pointerenter', loadChatTips\)/);
  expect(appImManager).toMatch(/this\.columnEl\.removeEventListener\('focusin', loadChatTips\)/);
  expect(appImManager).toMatch(/window\.removeEventListener\('keydown', loadChatTips\)/);
  expect(appImManager).not.toContain('new IntersectionObserver');
  expect(appImManager).not.toContain('requestAnimationFrame(loadChatTips)');
  expect(appImManager.match(/import\('@components\/chatTips'\)/g)).toHaveLength(1);
});
