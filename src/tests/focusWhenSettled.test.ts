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

  // stand-in for the card's entrance: an animation that runs for `ms`, then is no longer listed
  const entranceOf = (ms: number) => {
    let done = false;
    const entrance = {
      effect: {getTiming: () => ({iterations: 1})},
      finished: wait(ms).then(() => {
        done = true;
      })
    } as unknown as Animation;
    return () => (done ? [] : [entrance]);
  };

  const stubEntrance = (el: HTMLElement, ms: number) => {
    el.getAnimations = entranceOf(ms);
  };

  it('keeps a field the user focused while the entrance animation is still running', async() => {
    stubEntrance(serverInput, 200);
    const serverFocus = vi.fn();
    serverInput.addEventListener('focus', serverFocus);

    const cancel = focusWhenSettled(serverInput);

    // without the entrance wait the deferred focus would land on the input at about 30 ms
    await wait(100);
    usernameInput.focus();

    await wait(300);

    expect(serverFocus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(usernameInput);
    cancel();
  });

  it('waits out the entrance animation before focusing when nothing else has focus', async() => {
    stubEntrance(serverInput, 200);

    const cancel = focusWhenSettled(serverInput);

    await wait(100);
    expect(document.activeElement).not.toBe(serverInput);

    await wait(150);
    expect(document.activeElement).toBe(serverInput);
    cancel();
  });

  it('waits out an ancestor entrance, the card sliding in around the field', async() => {
    host.getAnimations = entranceOf(200);
    serverInput.getAnimations = () => [];

    const cancel = focusWhenSettled(serverInput);

    await wait(100);
    expect(document.activeElement).not.toBe(serverInput);

    await wait(150);
    expect(document.activeElement).toBe(serverInput);
    cancel();
  });

  it('releases the focus at the settle timeout when an animation never finishes', async() => {
    serverInput.getAnimations = () => [{
      effect: {getTiming: () => ({iterations: 1})},
      finished: new Promise<void>(() => {})
    } as unknown as Animation];
    const focusedAt: number[] = [];
    serverInput.addEventListener('focus', () => focusedAt.push(Date.now()));
    const start = Date.now();

    const cancel = focusWhenSettled(serverInput);

    await wait(800);
    expect(document.activeElement).not.toBe(serverInput);

    await vi.waitFor(() => expect(document.activeElement).toBe(serverInput), {timeout: 1000});
    expect(focusedAt[0] - start).toBeGreaterThanOrEqual(950);
    expect(focusedAt[0] - start).toBeLessThan(1500);
    cancel();
  });

  it('ignores an endless animation and focuses at once', async() => {
    serverInput.getAnimations = () => [{
      effect: {getTiming: () => ({iterations: Infinity})},
      finished: new Promise<void>(() => {})
    } as unknown as Animation];

    const cancel = focusWhenSettled(serverInput);

    await wait(300);
    expect(document.activeElement).toBe(serverInput);
    cancel();
  });

  it('drops its focus listener and logs the error when settling fails', async() => {
    const removeListener = vi.spyOn(document, 'removeEventListener');
    const logError = vi.spyOn(console, 'error').mockImplementation(() => {});
    serverInput.getAnimations = () => {
      throw new Error('no animation timeline');
    };

    const cancel = focusWhenSettled(serverInput);

    await vi.waitFor(() => expect(logError).toHaveBeenCalledWith('focusWhenSettled:', expect.any(Error)));
    expect(removeListener).toHaveBeenCalledWith('focusin', expect.any(Function), true);
    removeListener.mockRestore();
    logError.mockRestore();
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
