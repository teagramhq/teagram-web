import {KEPT_FLAGS, KEPT_FLAGS_KEY, readKeptFlags} from '@config/modes';
import type {KeptFlag} from '@config/modes';
import {scopeServerStorageKey} from '@config/serverContext';

if(import.meta.hot) import.meta.hot.accept();

/** A read-modify-write caller must distinguish an empty setting from a failed read. */
export function getKeptFlagsForUpdate(): Set<KeptFlag> | undefined {
  try {
    return readKeptFlags();
  } catch(err) {
    console.error('could not read the experimental flags', err);
    return undefined;
  }
}

/** Whether the flags were saved: false when the browser refused the write, and the stored ones stay as they were */
export function setKeptFlags(flags: ReadonlySet<KeptFlag>): boolean {
  const list = KEPT_FLAGS.filter((flag) => flags.has(flag));
  const key = scopeServerStorageKey(KEPT_FLAGS_KEY);
  try {
    if(list.length) localStorage.setItem(key, JSON.stringify(list));
    else localStorage.removeItem(key);
    return true;
  } catch(err) {
    console.error('could not save the experimental flags', err);
    return false;
  }
}

export function setKeptFlag(flag: KeptFlag, on: boolean): boolean {
  const flags = getKeptFlagsForUpdate();
  if(!flags) return false;

  if(on) flags.add(flag);
  else flags.delete(flag);
  return setKeptFlags(flags);
}
