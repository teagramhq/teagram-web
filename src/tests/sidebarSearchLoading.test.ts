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
});
