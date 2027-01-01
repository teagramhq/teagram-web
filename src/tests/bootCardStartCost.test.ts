import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

// What a start on Teagram's server pays before it asks for the server, and what the card before the
// app keeps behind it
const mocks = vi.hoisted(() => ({
  languageLoaded: false,
  cleanup: vi.fn(),
  createBootWallpaper: vi.fn(),
  resolveServerProfile: vi.fn(() => new Promise(() => {}))
}));

vi.mock('@/lang', async(importOriginal) => {
  mocks.languageLoaded = true;
  return importOriginal();
});
vi.mock('@/pages/bootWallpaper', () => ({createBootWallpaper: mocks.createBootWallpaper}));
vi.mock('@helpers/themeController', () => ({default: {setThemeListener: vi.fn()}}));
vi.mock('@components/putPreloader', () => ({putPreloader: (element: Element) => element.append(document.createElement('svg'))}));
vi.mock('@config/serverSelection', async(importOriginal) => ({
  ...await importOriginal<typeof import('@config/serverSelection')>(),
  resolveServerProfile: mocks.resolveServerProfile
}));

import {createBootSignInCard, loadBootText} from '@/pages/bootSignInCard';
import {createServerCard} from '../bootstrapServerCard';

beforeEach(() => {
  document.body.classList.add('has-auth-pages');
  mocks.cleanup.mockReset();
  mocks.createBootWallpaper.mockReset().mockImplementation(() => ({layer: document.createElement('div'), cleanup: mocks.cleanup}));
});

afterEach(() => {
  document.body.replaceChildren();
  document.body.classList.remove('has-auth-pages');
});

describe('a start on Teagram\'s server', () => {
  it('asks for the server without loading the language module', async() => {
    const card = createServerCard({
      setServerSelectionPolicy: vi.fn(),
      probeWebSocket: vi.fn(async() => true),
      unregisterServiceWorkers: vi.fn(async() => {}),
      routeLink: vi.fn(async() => true),
      dropWaitingLink: vi.fn(async() => {}),
      addingAccount: () => false,
      startApp: vi.fn(async() => {})
    });

    void card.own('web.teagram.io', {delay: 1000, signedIn: true});
    await vi.waitFor(() => expect(mocks.resolveServerProfile).toHaveBeenCalled());

    expect(mocks.languageLoaded).toBe(false);
  });
});

describe('the wallpaper of the card drawn before the app', () => {
  it('is drawn when the card is shown, and given up with it', async() => {
    const card = createBootSignInCard(await loadBootText(), {submit: vi.fn()});
    card.update({});
    expect(mocks.createBootWallpaper).not.toHaveBeenCalled();

    card.show();
    card.show();
    expect(mocks.createBootWallpaper).toHaveBeenCalledOnce();
    expect(mocks.cleanup).not.toHaveBeenCalled();

    document.body.classList.remove('has-auth-pages');
    card.handOver(() => false);

    expect(mocks.cleanup).toHaveBeenCalledOnce();
  });

  it('is never drawn for a card the app replaces before it is shown', async() => {
    const card = createBootSignInCard(await loadBootText(), {submit: vi.fn()});
    card.update({});
    card.show(1000);
    document.body.classList.remove('has-auth-pages');

    card.handOver(() => false);

    expect(mocks.createBootWallpaper).not.toHaveBeenCalled();
    expect(mocks.cleanup).not.toHaveBeenCalled();
  });
});
