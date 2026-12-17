import {scopeServerStorageKey} from '@config/serverContext';
import type {DimensionId} from '@components/bubbleSandbox/states';

export type Stored = {speed?: number, shuffled?: DimensionId[], collapsed?: boolean, customText?: string};

// * per server, like the rest of what a page keeps in localStorage: one server's text is not another's
const STORAGE_KEY = 'bubble-sandbox';

export function readStored(): Stored {
  try {
    return JSON.parse(localStorage.getItem(scopeServerStorageKey(STORAGE_KEY))) || {};
  } catch(err) {
    console.error('could not read the bubble sandbox settings', err);
    return {};
  }
}

export function store(patch: Stored) {
  try {
    localStorage.setItem(scopeServerStorageKey(STORAGE_KEY), JSON.stringify({...readStored(), ...patch}));
  } catch(err) {
    console.error('could not save the bubble sandbox settings', err);
  }
}
