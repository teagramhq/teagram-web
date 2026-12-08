// @vitest-environment node
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

const picker = readFileSync(resolve(process.cwd(), 'src/components/chatThemesPicker.tsx'), 'utf8');
const appImManager = readFileSync(resolve(process.cwd(), 'src/lib/appImManager.ts'), 'utf8');

test('theme picker does not import the full background settings tab', () => {
  expect(picker).not.toMatch(/from '@components\/sidebarLeft\/tabs\/background';/);
  expect(picker).toMatch(/from '@components\/sidebarLeft\/tabs\/backgroundPreview'/);
  expect(appImManager).not.toMatch(/from '@components\/sidebarLeft\/tabs\/background';/);
  expect(appImManager).toMatch(/import\('@components\/sidebarLeft\/tabs\/background'\)/);
});
