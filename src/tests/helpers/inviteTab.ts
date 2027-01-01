import {vi} from 'vitest';

// The two ends of an invite handoff in one jsdom window: the tab as its sender holds it, and the
// sender as the tab sees it in `window.opener`. Each end tells the other's messages by their source
export function createInviteTab() {
  const deliver = (source: object) => vi.fn((data: unknown, origin: string) => {
    queueMicrotask(() => window.dispatchEvent(new MessageEvent('message', {data, origin, source: source as MessageEventSource})));
  });
  const tab = {
    name: '',
    sessionStorage: window.sessionStorage,
    location: {replace: vi.fn()},
    close: vi.fn(),
    postMessage: undefined as ReturnType<typeof deliver>
  };
  const sender = {postMessage: deliver(tab)};
  tab.postMessage = deliver(sender);

  return {
    tab,
    sender,
    open: vi.fn((_url: string, name: string) => {
      tab.name = name;
      return tab;
    }),
    // from here on this window is the tab's
    arrive(url: string) {
      window.name = tab.name;
      Object.defineProperty(window, 'opener', {configurable: true, writable: true, value: sender});
      history.replaceState(history.state, '', url);
    },
    leave() {
      window.name = '';
      Object.defineProperty(window, 'opener', {configurable: true, writable: true, value: null});
      history.replaceState(history.state, '', '/');
    }
  };
}
