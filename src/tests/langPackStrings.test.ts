import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

it('keeps the generated language file as `pnpm run format-lang` writes it from its source', () => {
  // * the script writes beside its sources, so it runs on a copy of them
  const root = mkdtempSync(join(tmpdir(), 'format-lang-'));
  try {
    mkdirSync(join(root, 'scripts/out'), {recursive: true});
    for(const file of ['lang.ts', 'langBoot.ts', 'langSign.ts', 'scripts/format_lang.js']) {
      copyFileSync(join('src', file), join(root, file));
    }

    execFileSync(process.execPath, [join(root, 'scripts/format_lang.js')]);

    expect(readFileSync('src/scripts/out/langPack.strings', 'utf8'))
    .toBe(readFileSync(join(root, 'scripts/out/langPack.strings'), 'utf8'));
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
