import {describe, expect, it} from 'vitest';
import lang from '@/lang';
import {getAppVersionText} from '@config/app';

describe('Teagram strings in Settings → Experimental', () => {
  it('names the app Teagram in the version line', () => {
    expect(getAppVersionText().startsWith('Teagram Web')).toBe(true);
  });

  it('does not call the app Telegram in its own strings', () => {
    const offenders = Object.entries(lang)
    .filter(([key, value]) => key.startsWith('Experimental.') && /\bTelegram\b/.test(value as string))
    .map(([key]) => key);

    expect(offenders).toEqual([]);
  });
});
