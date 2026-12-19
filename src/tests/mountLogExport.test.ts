import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  mtprotoInvoke: vi.fn(),
  serviceInvoke: vi.fn()
}));

vi.mock('@config/debug', async(importOriginal) => ({
  ...await importOriginal<typeof import('@config/debug')>(),
  DEBUG: false
}));

vi.mock('@lib/debug/exportLogs', () => {
  throw new Error('export chunk unavailable');
});

type RuntimeGlobal = typeof globalThis & {
  __TEAGRAM_ACTIVE_SERVER_ID__?: string,
  __TEAGRAM_ACTIVE_MTPROTO_TARGET__?: unknown
};
type RuntimeWindow = Window & {apiManagerProxy?: any};

describe('log export bootstrap', () => {
  const storageListeners: EventListenerOrEventListenerObject[] = [];
  const runtimeWindow = window as RuntimeWindow;
  let addEventListener: typeof window.addEventListener;
  let originalApiManagerProxy: any;

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    localStorage.clear();
    localStorage.setItem('experimental_flags', JSON.stringify(['logs']));
    history.replaceState(history.state, '', '/');
    delete (globalThis as RuntimeGlobal).__TEAGRAM_ACTIVE_SERVER_ID__;
    delete (globalThis as RuntimeGlobal).__TEAGRAM_ACTIVE_MTPROTO_TARGET__;
    originalApiManagerProxy = runtimeWindow.apiManagerProxy;
    runtimeWindow.apiManagerProxy = {
      invokeVoid: mocks.mtprotoInvoke,
      serviceMessagePort: {invokeVoid: mocks.serviceInvoke}
    };
    storageListeners.length = 0;
    addEventListener = window.addEventListener.bind(window);
    vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      if(type === 'storage') storageListeners.push(listener);
      addEventListener(type, listener, options);
    }) as typeof window.addEventListener);
  });

  afterEach(() => {
    storageListeners.forEach((listener) => window.removeEventListener('storage', listener));
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    localStorage.clear();
    delete (globalThis as RuntimeGlobal).__TEAGRAM_ACTIVE_SERVER_ID__;
    delete (globalThis as RuntimeGlobal).__TEAGRAM_ACTIVE_MTPROTO_TARGET__;
    if(originalApiManagerProxy === undefined) delete runtimeWindow.apiManagerProxy;
    else runtimeWindow.apiManagerProxy = originalApiManagerProxy;
    vi.resetModules();
  });

  it('reconciles a saved opt-out before the listener is installed when debug is off', async() => {
    vi.stubEnv('DEV', false);

    const {setActiveServerContext} = await import('@config/activeServer');
    setActiveServerContext('default', 'example.test', {} as any);

    const modes = await import('@config/modes');
    expect(modes.default.logs).toBe(true);
    modes.default.noWorker = false;
    modes.default.noServiceWorker = false;
    localStorage.setItem('experimental_flags', JSON.stringify([]));

    await import('@lib/debug/mountLogExport');
    const logsBuffer = await import('@lib/debug/logsBuffer');

    expect(modes.default.logs).toBe(false);
    expect(logsBuffer.isLogBufferEnabled()).toBe(false);
    expect(mocks.mtprotoInvoke).toHaveBeenLastCalledWith('setLogBufferEnabled', false);
    expect(mocks.serviceInvoke).toHaveBeenLastCalledWith('setLogBufferEnabled', false);
  });

  it('applies cross-tab opt-outs after flags were applied, even when the export chunk fails', async() => {
    vi.stubEnv('DEV', false);

    const {setActiveServerContext} = await import('@config/activeServer');
    setActiveServerContext('default', 'example.test', {} as any);

    const modes = await import('@config/modes');
    expect(modes.default.logs).toBe(true);
    modes.default.noWorker = false;
    modes.default.noServiceWorker = false;

    await import('@lib/debug/mountLogExport');
    const logsBuffer = await import('@lib/debug/logsBuffer');
    expect(logsBuffer.isLogBufferEnabled()).toBe(true);
    await expect(import('@lib/debug/exportLogs')).rejects.toThrow();

    localStorage.setItem('experimental_flags', JSON.stringify([]));
    window.dispatchEvent(new StorageEvent('storage', {
      key: 'experimental_flags',
      oldValue: JSON.stringify(['logs']),
      newValue: JSON.stringify([])
    }));

    expect(modes.default.logs).toBe(false);
    expect(logsBuffer.isLogBufferEnabled()).toBe(false);
    expect(mocks.mtprotoInvoke).toHaveBeenLastCalledWith('setLogBufferEnabled', false);
    expect(mocks.serviceInvoke).toHaveBeenLastCalledWith('setLogBufferEnabled', false);
  });
});
