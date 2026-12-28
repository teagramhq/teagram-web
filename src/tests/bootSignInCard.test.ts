import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {createBootSignInCard, type BootText} from '@/pages/bootSignInCard';
import {createServerFoot} from '@/pages/serverFoot';
import {getRefusedServerLink, refuseServerLink, subscribeToRefusedServerLink} from '@helpers/refusedServerLink';
import focusWhenSettled from '@helpers/dom/focusWhenSettled';

vi.mock('@helpers/themeController', () => ({default: {setThemeListener: vi.fn()}}));
vi.mock('@components/putPreloader', () => ({putPreloader: (element: Element) => element.append(document.createElement('svg'))}));
vi.mock('@environment/touchSupport', () => ({default: true}));

const text: BootText = (key) => [key];

function appCard() {
  const host = document.createElement('main');
  host.id = 'auth-pages';
  host.dataset.app = '';
  const input = document.createElement('input');
  input.setAttribute('aria-label', 'Username');
  host.append(input);
  return {host, input};
}

const bootCard = () => document.querySelector<HTMLElement>('#auth-pages:not([data-app])');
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

  it.each([
    ['the foot link', 'foot', 'after the card is visible', false],
    ['the foot link', 'foot', 'while the card is still fading in', true],
    ['"Next"', 'next', 'after the card is visible', false],
    ['"Next"', 'next', 'while the card is still fading in', true]
  ])('leaves the focus on %s (%s) when the app\'s deferred focus runs %s', async(_name, control, _when, hidden) => {
    const card = createBootSignInCard(text, {submit: vi.fn()});
    card.update({foot: 'Teagram.Server.UseAnother'});
    card.show();
    card.username = 'Alice_123';
    bootCard().querySelector<HTMLButtonElement>(`[data-hand-over="${control}"]`).focus();

    const app = appCard();
    const foot = createServerFoot(() => {});
    // as the app's "Next": disabled until the name is there
    const next = document.createElement('button');
    next.dataset.handOver = 'next';
    next.disabled = true;
    app.input.addEventListener('input', () => next.disabled = !app.input.value);
    const submitted = vi.fn();
    app.input.addEventListener('keydown', submitted);
    app.host.append(next, foot.element);
    app.host.style.opacity = hidden ? '0' : '';
    card.handOver(() => false);
    document.body.append(app.host);
    // as the app's card does when it mounts
    focusWhenSettled(app.input);
    const deferred = () => new Promise((resolve) => setTimeout(resolve, 150));
    if(hidden) {
      await deferred();
      app.host.style.opacity = '';
    }
    await deferred();

    expect(bootCard()).toBeNull();
    expect(app.input.value).toBe('Alice_123');
    expect(document.activeElement).toBe(control === 'next' ? next : foot.button);
    expect(submitted).not.toHaveBeenCalled();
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

  it('is laid out right to left under "?rtl=1" and shows focus under "?a11y=1", as the app\'s card does', async() => {
    vi.resetModules();
    vi.stubGlobal('location', new URL('https://web.teagram.io/?rtl=1&a11y=1'));
    document.head.insertAdjacentHTML('beforeend', '<meta name="viewport" content="width=device-width,maximum-scale=1,user-scalable=no">');
    const fresh = await import('@/pages/bootSignInCard');
    fresh.createBootSignInCard(text, {submit: vi.fn()}).show();

    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.classList.contains('is-rtl')).toBe(true);
    // the focus rings hang on this class, which the app sets only once it loads
    expect(document.documentElement.classList.contains('a11y')).toBe(true);
    // pinch zoom, and the landmark the app's card has
    expect(document.querySelector<HTMLMetaElement>('meta[name="viewport"]').content).toBe('width=device-width');
    expect(bootCard().tagName).toBe('MAIN');
    document.querySelector('meta[name="viewport"]').remove();
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute('dir');
    document.documentElement.classList.remove('is-rtl', 'a11y');
  }, 60_000);

  // the saved strings of a right-to-left pack hold English for the keys it lacks
  it('keeps each message in its own direction, so English keeps its full stop in place', () => {
    const card = createBootSignInCard(text, {submit: vi.fn()});
    card.update({error: {key: 'Teagram.Server.OwnUnreachable'}, refused: {key: 'Teagram.Server.LinkUnopened'}});
    card.show();

    for(const selector of ['[role="alert"]:not([hidden])', '[role="status"]']) {
      const line = bootCard().querySelector(selector);
      expect(line.firstElementChild.tagName).toBe('BDI');
      expect(line.textContent).toBe(line.firstElementChild.textContent);
    }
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

describe('the line about a refused link on the card drawn before the app', () => {
  const HOST = 'chat.example';
  const element = <T extends Element = HTMLElement>(selector: string) => bootCard().querySelector<T & HTMLElement>(selector);
  const type = (selector: string) => {
    const input = element<HTMLInputElement>(selector);
    input.value = 'a';
    input.dispatchEvent(new Event('input', {bubbles: true}));
  };
  const click = (label: string) => [...bootCard().querySelectorAll('button')]
  .find((button) => button.textContent === label).click();

  it.each([
    ['an edit of the username', () => type('input[aria-label="Username"]')],
    ['an edit of the server address', () => type('#server-address')],
    ['"Next"', () => element<HTMLButtonElement>('[data-hand-over="next"]').click()],
    ['Enter in the username', () => element('input[aria-label="Username"]')
    .dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}))],
    ['"Create account"', () => click('Teagram.Registration.CreateAccount')],
    ['"Cancel"', () => click('Cancel')],
    ['the foot link', () => click('Teagram.Server.UseAnother')]
  ])('goes, from the card and from storage, on %s', (_name, act) => {
    refuseServerLink('Teagram.Server.LinkRefused', HOST);
    const heard = vi.fn();
    const unsubscribe = subscribeToRefusedServerLink(heard);
    const card = createBootSignInCard(text, {submit: vi.fn()});
    card.update({field: 'entry', createAccount: true, cancel: true, foot: 'Teagram.Server.UseAnother', refused: {key: 'Teagram.Server.LinkRefused'}});
    card.host = HOST;
    card.username = 'alice_123';
    card.show();

    act();

    expect(element('[role="status"]').hidden).toBe(true);
    expect(card.state.refused).toBeUndefined();
    expect(getRefusedServerLink(HOST)).toBeUndefined();
    expect(heard).toHaveBeenCalledOnce();
    unsubscribe();
  });
});
