import {afterEach, describe, expect, it} from 'vitest';
import {showBootDialog} from '@/pages/bootDialog';

// jsdom moves no focus on a press: this is what a browser does unless the press is prevented
function press(target: HTMLElement) {
  if(!target.dispatchEvent(new MouseEvent('mousedown', {bubbles: true, cancelable: true}))) return;
  const focusable = target.closest<HTMLElement>('button, [tabindex]');
  if(focusable) focusable.focus();
  else (document.activeElement as HTMLElement).blur();
}

function key(name: string, shiftKey?: boolean) {
  const event = new KeyboardEvent('keydown', {key: name, shiftKey, bubbles: true, cancelable: true});
  document.activeElement.dispatchEvent(event);
  return event;
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

afterEach(() => document.body.replaceChildren());

describe.each([
  ['the backdrop', () => dialog().parentElement],
  ['the title', () => dialog().querySelector('h2')]
])('the dialog drawn before the app, after a press on %s', (_name, target) => {
  function open() {
    const answer = showBootDialog({title: ['Title'], body: [], action: ['Confirm'], cancel: ['Cancel']});
    press(target());
    return answer;
  }

  it('still closes on Escape', async() => {
    const answer = open();

    key('Escape');

    expect(dialog()).toBeNull();
    await expect(answer).resolves.toBe(false);
  });

  it('keeps Shift+Tab inside', () => {
    void open();

    const event = key('Tab', true);

    expect(event.defaultPrevented).toBe(true);
    expect(dialog().contains(document.activeElement)).toBe(true);
  });
});
