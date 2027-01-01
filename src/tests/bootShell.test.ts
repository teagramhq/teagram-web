import {afterEach, describe, expect, it} from 'vitest';
import {getBootShell} from '@config/bootShell';
import {loadBootText} from '@/pages/bootSignInCard';

const KEY = 'teagram.boot-shell.v1';

describe('the saved look of the card drawn before the app', () => {
  afterEach(() => localStorage.clear());

  it('is ignored when a saved string is not a string', async() => {
    localStorage.setItem(KEY, JSON.stringify({night: true, strings: {'Teagram.Server.Address': 5}}));

    expect(getBootShell()).toEqual({});
    const text = await loadBootText();
    expect(text('Teagram.Server.Address')).toEqual(['Server address']);
  });

  it('keeps a saved look that names only some strings', () => {
    localStorage.setItem(KEY, JSON.stringify({night: true, strings: {'Teagram.Server.Address': 'Adresse'}}));

    expect(getBootShell()).toEqual({night: true, strings: {'Teagram.Server.Address': 'Adresse'}});
  });
});
