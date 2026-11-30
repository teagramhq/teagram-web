import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {describe, expect, it} from 'vitest';

const sidebarSource = readFileSync(
  resolve(process.cwd(), 'src/components/sidebarLeft/index.ts'),
  'utf8'
);

describe('sidebar search loading', () => {
  it('loads the global search implementation when search is initialized', () => {
    expect(sidebarSource).not.toMatch(/^import\s+(?!type\b).+from ['"]@components\/appSearchSuper['"]/m);
    expect(sidebarSource).toContain('import(\'@components/appSearchSuper\')');
  });

  it('does not load global search on focus, but starts loading when the user types', () => {
    const initSearch = sidebarSource.match(/public initSearch\(\) \{([\s\S]*?)\n  \}\n\n  private createSearch/);

    expect(initSearch).not.toBeNull();
    expect(initSearch?.[1]).not.toContain('void this.loadSearch().catch');
    expect(sidebarSource).toContain('this.inputSearch.input.addEventListener(\'input\', () => {');
    expect(sidebarSource).toContain('void this.loadSearch().catch((error) => log.error(\'Failed to load global search\', error));');
  });
});
