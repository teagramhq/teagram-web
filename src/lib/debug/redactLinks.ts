// * a fragment link can be a join key: a chat's invite, or an account's. None is written to a log
const LINK = /#~[\w-]*/g;
const MAX_DEPTH = 10;

/**
 * `value` with the fragment links cut out of its text. What holds none is handed back as it is, and
 * nothing is changed in place. Only data is walked: an instance may hold the whole app.
 */
export default function redactLinks(value: any, depth = 0, seen: Map<object, any> = new Map()): any {
  if(typeof value === 'string') return value.includes('#~') ? value.replace(LINK, '[REDACTED]') : value;
  if(!value || typeof value !== 'object' || depth > MAX_DEPTH) return value;

  const isArray = Array.isArray(value);
  const isMap = value instanceof Map;
  const prototype = Object.getPrototypeOf(value);
  if(!isArray && !isMap && prototype !== Object.prototype && prototype !== null) return value;
  if(seen.has(value)) return seen.get(value);
  seen.set(value, value);

  let copy: any;
  const redact = (item: any, write: (redacted: any) => void) => {
    const redacted = redactLinks(item, depth + 1, seen);
    if(redacted !== item) write(redacted);
  };

  if(isMap) {
    value.forEach((item, key) => redact(item, (redacted) => (copy ??= new Map(value)).set(key, redacted)));
  } else {
    for(const key of Object.keys(value)) {
      redact((value as any)[key], (redacted) => (copy ??= isArray ? value.slice() : {...value})[key] = redacted);
    }
  }

  const result = copy ?? value;
  seen.set(value, result);
  return result;
}
