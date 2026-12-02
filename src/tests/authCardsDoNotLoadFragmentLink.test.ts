import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {describe, expect, it} from 'vitest';

const cards = ['PrivateSignInCard.tsx', 'PrivatePasswordCard.tsx'];

describe('auth card fragment decoder imports', () => {
  it.each(cards)('%s does not statically import the v1 decoder', (card) => {
    const source = readFileSync(resolve(process.cwd(), 'src/pages/cards', card), 'utf8');
    const imports = source.split(/(?=^import\s)/m).filter((statement) => /^import\s/.test(statement));
    const importsDecoderAtRuntime = imports.some((statement) =>
      !/^import\s+type\b/.test(statement) && /\bfrom\s+['"]@lib\/fragmentLink['"]/.test(statement)
    );

    expect(importsDecoderAtRuntime).toBe(false);
  });
});
