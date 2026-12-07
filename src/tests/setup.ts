import {installNodeEnv} from './api/nodeEnv';
import {ResizeObserverMock} from './mocks/resizeObserver';
import '@lib/polyfill';

installNodeEnv();

vi.stubGlobal('ResizeObserver', ResizeObserverMock);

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
