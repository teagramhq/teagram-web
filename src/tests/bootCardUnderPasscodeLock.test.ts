import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {createBootSignInCard, type BootText} from '@/pages/bootSignInCard';

vi.mock('@helpers/themeController', () => ({default: {setThemeListener: vi.fn()}}));
vi.mock('@components/putPreloader', () => ({putPreloader: (element: Element) => element.append(document.createElement('svg'))}));
// a desktop: the card focuses its field as it shows
vi.mock('@environment/touchSupport', () => ({default: false}));

const text: BootText = (key) => [key];
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => document.body.classList.add('has-auth-pages'));
afterEach(() => {
  document.body.replaceChildren();
  document.body.classList.remove('has-auth-pages');
});

describe('the card drawn before the app, when the app opens on its passcode lock', () => {
  // A signed-in user's reload on a server that takes over 1 s: the card is on screen, the app loads,
  // and it shows the lock instead of a sign-in card or the chats
  it('leaves the page, so the keyboard is not left in its username field', async() => {
    const card = createBootSignInCard(text, {submit: vi.fn()});
    card.update({busy: 'Teagram.Server.Connecting'});
    card.show();
    const username = document.querySelector<HTMLInputElement>('#auth-pages input[aria-label="Username"]');
    expect(document.activeElement).toBe(username);

    card.handOver(() => false);
    // as PasscodeLockScreenController mounts it
    const lock = document.createElement('div');
    lock.classList.add('passcode-lock-screen');
    lock.append(document.createElement('input'));
    document.body.append(lock);
    await flush();

    expect(username.isConnected).toBe(false);
    expect(document.activeElement).not.toBe(username);
  });

  // the app's card can still fail to load after the unlock, and one that loads starts with its own text
  it('keeps waiting for the app\'s card, and hands it nothing once it left the page', async() => {
    const submit = vi.fn(() => true);
    const card = createBootSignInCard(text, {submit: vi.fn()});
    card.update({});
    card.show();
    card.username = 'Alice_123';
    card.handOver(submit);
    const lock = document.createElement('div');
    lock.classList.add('passcode-lock-screen');
    document.body.append(lock);
    await flush();
    expect(card.gone).toBe(true);
    lock.remove();

    const app = document.createElement('main');
    app.id = 'auth-pages';
    const field = document.createElement('input');
    field.setAttribute('aria-label', 'Username');
    field.value = 'kept';
    app.append(field);
    document.body.append(app);
    await flush();

    expect(field.value).toBe('kept');
    expect(submit).not.toHaveBeenCalled();
    // the app's card is in: what fails from here on is its own to say
    expect(window.dispatchEvent(new Event('teagram-auth-card-failed', {cancelable: true}))).toBe(true);
  });

  // a tab that has taken an invite: the card stands by for the app's, which comes after the unlock
  it('keeps one that never came on screen waiting, to say that the app\'s card did not load', async() => {
    const card = createBootSignInCard(text, {submit: vi.fn()});
    card.update({});
    const failed = vi.fn(() => card.show());
    card.handOver(() => false, failed);
    const lock = document.createElement('div');
    lock.classList.add('passcode-lock-screen');
    document.body.append(lock);
    await flush();
    lock.remove();
    await flush();

    window.dispatchEvent(new Event('teagram-auth-card-failed', {cancelable: true}));

    expect(failed).toHaveBeenCalledOnce();
    expect(document.querySelector('#auth-pages')).not.toBeNull();
  });
});
