import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import focusWhenSettled from '@helpers/dom/focusWhenSettled';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('focusWhenSettled', () => {
  let host: HTMLDivElement;
  let serverInput: HTMLInputElement;
  let usernameInput: HTMLInputElement;

  beforeEach(() => {
    host = document.createElement('div');
    serverInput = document.createElement('input');
    serverInput.id = 'server-address';
    usernameInput = document.createElement('input');
    usernameInput.id = 'username';
    host.append(serverInput, usernameInput);
    document.body.append(host);
  });

  afterEach(() => {
    host.remove();
  });

  it('focuses the element once it is attached when nothing else has focus', async() => {
    const cancel = focusWhenSettled(serverInput);

    await wait(200);

    expect(document.activeElement).toBe(serverInput);
    cancel();
  });

  it('keeps a field the user focused before the deferred focus fires', async() => {
    const cancel = focusWhenSettled(serverInput);

    // the user tabs into Username before the card's deferred focus has fired
    usernameInput.focus();
    usernameInput.value = 'Guest_Test_123';

    await wait(200);

    expect(document.activeElement).toBe(usernameInput);
    expect(usernameInput.value).toBe('Guest_Test_123');
    expect(serverInput.value).toBe('');
    cancel();
  });

  it('keeps a field the user focused while the entrance animation is still running', async() => {
    // stand-in for the card's entrance: an animation that ends after 200 ms
    const entrance = {
      effect: {getTiming: () => ({iterations: 1})},
      finished: wait(200)
    } as unknown as Animation;
    host.getAnimations = () => [entrance];

    const cancel = focusWhenSettled(serverInput);

    await wait(20);
    usernameInput.focus();

    await wait(300);

    expect(document.activeElement).toBe(usernameInput);
    cancel();
  });

  it('keeps the choice when the user focuses a field and then leaves it before the deferred focus fires', async() => {
    const cancel = focusWhenSettled(serverInput);

    usernameInput.focus();
    usernameInput.blur();

    await wait(200);

    expect(document.activeElement).toBe(document.body);
    expect(serverInput.matches(':focus')).toBe(false);
    cancel();
  });

  it('lets a later deferred focus land over an earlier one, as the Change server button does', async() => {
    // the card focuses its input on mount; a button that mounts after it is meant to take focus last
    const cardFocus = focusWhenSettled(usernameInput);
    const changeServerFocus = focusWhenSettled(serverInput);

    await wait(200);

    expect(document.activeElement).toBe(serverInput);
    cardFocus();
    changeServerFocus();
  });
});
