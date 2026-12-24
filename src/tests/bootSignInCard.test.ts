import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {createBootSignInCard, type BootText} from '@/pages/bootSignInCard';

vi.mock('@helpers/themeController', () => ({default: {setThemeListener: vi.fn()}}));
vi.mock('@components/putPreloader', () => ({putPreloader: (element: Element) => element.append(document.createElement('svg'))}));
vi.mock('@environment/touchSupport', () => ({default: true}));

const text: BootText = (key) => [key];

function appCard() {
  const host = document.createElement('main');
  host.id = 'auth-pages';
  const input = document.createElement('input');
  input.setAttribute('aria-label', 'Username');
  host.append(input);
  return {host, input};
}

const bootCard = () => document.querySelector<HTMLElement>('#auth-pages:not(main)');
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => document.body.classList.add('has-auth-pages'));
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
  document.body.classList.remove('has-auth-pages');
});

describe('the card drawn before the app', () => {
  it('hands the typed name, the focus and a pressed "Next" to the app\'s card when it is visible', async() => {
    const card = createBootSignInCard(text, {submit: vi.fn()});
    card.update({});
    card.show();
    const typed = bootCard().querySelector<HTMLInputElement>('input[aria-label="Username"]');
    typed.value = 'Alice_123';
    typed.focus();

    const app = appCard();
    app.host.style.opacity = '0';
    const submitted = vi.fn();
    app.input.addEventListener('keydown', (event) => event.key === 'Enter' && submitted(app.input.value));
    card.handOver(() => true);
    document.body.append(app.host);
    await flush();
    // the app's card is not on screen yet
    expect(bootCard()).not.toBeNull();

    app.host.style.opacity = '';
    await flush();
    expect(bootCard()).toBeNull();
    expect(app.input.value).toBe('Alice_123');
    expect(document.activeElement).toBe(app.input);
    expect(submitted).toHaveBeenCalledExactlyOnceWith('Alice_123');
  });

  it('never appears after something replaced it, however late its delay ends', async() => {
    vi.useFakeTimers();
    const card = createBootSignInCard(text, {submit: vi.fn()});
    card.update({});
    card.show(1000);
    card.handOver(() => false);
    document.body.classList.remove('has-auth-pages');
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2000);

    expect(bootCard()).toBeNull();
  });

  it('does not appear while the app loads when the server check passed before its delay', async() => {
    vi.useFakeTimers();
    const card = createBootSignInCard(text, {submit: vi.fn()});
    card.update({});
    // a signed-in reload: the card is only for a check that takes over a second
    card.show(1000);
    card.handOver(() => false);
    await vi.advanceTimersByTimeAsync(5000);

    expect(bootCard()).toBeNull();
  });

  it('keeps "Next" disabled for an invalid name and never offers an empty one beside progress', () => {
    const card = createBootSignInCard(text, {submit: vi.fn()});
    card.update({});
    card.show();
    const next = [...bootCard().querySelectorAll('button')].find((button) => button.textContent === 'Next');
    expect(next.disabled).toBe(true);
    card.username = 'Alice_123';
    expect(next.disabled).toBe(false);
    card.patch({busy: 'Teagram.Server.Connecting', usernameReadOnly: true});
    expect(card.username).toBe('Alice_123');
    expect(next.textContent).toBe('Teagram.Server.Connecting');
    expect(next.getAttribute('aria-disabled')).toBe('true');
  });

  it('shows the server field\'s placeholder only while the field is empty', () => {
    const card = createBootSignInCard(text, {submit: vi.fn()});
    card.update({field: 'entry'});
    card.show();
    const shown = () => bootCard().querySelector('.input-field-placeholder').classList.contains('is-empty');
    const field = bootCard().querySelector<HTMLInputElement>('#server-address');
    expect(shown()).toBe(true);

    field.value = 'chat.example';
    field.dispatchEvent(new Event('input', {bubbles: true}));
    expect(shown()).toBe(false);
    card.host = '';
    expect(shown()).toBe(true);
    card.host = 'chat.example';
    expect(shown()).toBe(false);
  });
});
