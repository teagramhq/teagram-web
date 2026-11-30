import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {describe, expect, it} from 'vitest';

const sidebarSource = readFileSync(
  resolve(process.cwd(), 'src/components/sidebarLeft/index.ts'),
  'utf8'
);
const sharedMediaTabSource = readFileSync(
  resolve(process.cwd(), 'src/components/sidebarRight/tabs/sharedMediaTab.tsx'),
  'utf8'
);
const sidebarRightSource = readFileSync(
  resolve(process.cwd(), 'src/components/sidebarRight/index.ts'),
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

  it('keeps the shared media tab wrapper from importing the global search implementation', () => {
    expect(sharedMediaTabSource).not.toMatch(/^import\s+(?!type\b).+from ['"]@components\/appSearchSuper['"]/m);
    expect(sharedMediaTabSource).toContain('import type AppSearchSuper');
  });

  it('does not render shared media for an uninitialized tab while its sidebar is hidden', () => {
    const setPeer = sharedMediaTabSource.match(/public setPeer\(peerId: PeerId, threadId\?: number\) \{([\s\S]*?)\n  \}\n\n  public fillProfileElements/);

    expect(setPeer).not.toBeNull();
    expect(setPeer?.[1]).toContain('else if(!this.slider.sidebarEl.inert) {');
  });

  it('loads shared media when the tab is first opened', () => {
    const open = sharedMediaTabSource.match(/public async open\([\s\S]*?\) \{([\s\S]*?)\n  \}\n\n  public setPeer/);

    expect(open).not.toBeNull();
    expect(open?.[1]).toContain('await this._render()');
    expect(open?.[1]).toContain('this._impl.setQuery()');
    expect(open?.[1].indexOf('this._impl.setQuery()')).toBeLessThan(open?.[1].indexOf('await this.fillProfileElements()'));
    expect(open?.[1]).toContain('await this.fillProfileElements()');
    expect(open?.[1]).toContain('await this.loadSidebarMedia(true)');
  });

  it('initializes the active shared media tab when reopening the right sidebar', () => {
    expect(sidebarRightSource).toContain('this.historyTabIds[this.historyTabIds.length - 1] === this.sharedMediaTab && !this.sharedMediaTab.isInitialized');
  });
});
