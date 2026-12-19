import {installNodeEnv} from './api/nodeEnv';
import {ResizeObserverMock} from './mocks/resizeObserver';
import '@lib/polyfill';

installNodeEnv();

vi.stubGlobal('ResizeObserver', ResizeObserverMock);

if(typeof navigator !== 'undefined' && !navigator.locks) {
  const locks = new Map<string, Promise<void>>();
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: <Result>(name: string, callback: () => Promise<Result>): Promise<Result> => {
        const previous = locks.get(name) ?? Promise.resolve();
        const result = previous.then(callback);
        locks.set(name, result.then((): void => undefined, (): void => undefined));
        return result;
      }
    }
  });
}

class IntersectionObserverMock {
  public constructor(_callback: IntersectionObserverCallback) {}
  public observe() {}
  public unobserve() {}
  public disconnect() {}
  public takeRecords(): IntersectionObserverEntry[] { return []; }
}

Object.defineProperty(globalThis, 'IntersectionObserver', {
  configurable: true,
  writable: true,
  value: IntersectionObserverMock
});

if(typeof window !== 'undefined') {
  Object.defineProperty(window, 'IntersectionObserver', {
    configurable: true,
    writable: true,
    value: IntersectionObserverMock
  });
}
