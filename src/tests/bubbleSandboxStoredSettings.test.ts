// * the bubble sandbox keeps its text and settings per server: a custom server's edits are not the default server's

import {readStored, store} from '@components/bubbleSandbox/storedSettings';

const CUSTOM_ID = `custom-${'a'.repeat(64)}`;
const STORAGE_KEY = 'bubble-sandbox';

type RuntimeGlobal = typeof globalThis & {__TEAGRAM_ACTIVE_SERVER_ID__?: string};

describe('bubble sandbox stored settings', () => {
  afterEach(() => {
    delete (globalThis as RuntimeGlobal).__TEAGRAM_ACTIVE_SERVER_ID__;
    localStorage.clear();
  });

  it('keeps each server\'s custom text and settings apart', () => {
    (globalThis as RuntimeGlobal).__TEAGRAM_ACTIVE_SERVER_ID__ = CUSTOM_ID;
    store({customText: 'custom text', speed: 0.5});

    (globalThis as RuntimeGlobal).__TEAGRAM_ACTIVE_SERVER_ID__ = 'default';
    expect(readStored()).toEqual({});
    store({customText: 'default text'});

    (globalThis as RuntimeGlobal).__TEAGRAM_ACTIVE_SERVER_ID__ = CUSTOM_ID;
    expect(readStored()).toEqual({customText: 'custom text', speed: 0.5});

    (globalThis as RuntimeGlobal).__TEAGRAM_ACTIVE_SERVER_ID__ = 'default';
    expect(readStored()).toEqual({customText: 'default text'});
  });

  it('writes the default server under the unscoped key, and the custom server under its own', () => {
    (globalThis as RuntimeGlobal).__TEAGRAM_ACTIVE_SERVER_ID__ = CUSTOM_ID;
    store({customText: 'custom text'});

    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(`teagram-${CUSTOM_ID}:${STORAGE_KEY}`)).toBe(JSON.stringify({customText: 'custom text'}));
  });
});
