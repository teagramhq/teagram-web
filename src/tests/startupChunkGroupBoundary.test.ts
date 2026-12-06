// @vitest-environment node
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

const viteConfig = readFileSync(resolve(process.cwd(), 'vite.config.ts'), 'utf8');

test('startup stylesheet group contains no executable support modules', () => {
  expect(viteConfig).not.toContain('components[\\\\/]');
  expect(viteConfig).not.toContain('config[\\\\/]');
  expect(viteConfig).not.toContain('helpers[\\\\/]');
  expect(viteConfig).not.toContain('lib[\\\\/]');
  expect(viteConfig).toContain('scss[\\\\/]style\\.scss');
});
