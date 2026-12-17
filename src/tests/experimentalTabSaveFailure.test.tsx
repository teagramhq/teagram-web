import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import {MOUNT_CLASS_TO} from '@config/debug';
import apiManagerProxy from '@lib/apiManagerProxy';
import ExperimentalTab from '@components/sidebarLeft/tabs/experimental';
import {LogTypes} from '@lib/logger';

const mocks = vi.hoisted(() => ({
  toastNew: vi.fn(),
  mtprotoInvoke: vi.fn(),
  serviceInvoke: vi.fn(),
  tab: {
    eventListener: {addEventListener: vi.fn()},
    slider: {createTab: vi.fn(() => ({open: vi.fn()}))},
    payload: {animationData: undefined as unknown as import('@components/solidJsTabs/tabs').ExperimentalTabPayload['animationData']}
  }
}));

vi.mock('@components/solidJsTabs/superTabProvider', () => ({
  useSuperTab: () => [mocks.tab]
}));

vi.mock('@components/toast', () => ({
  toastNew: mocks.toastNew
}));

vi.mock('@hooks/useIsConfirmationNeededOnClose', () => ({
  default: () => () => false
}));

vi.mock('@lib/apiManagerProxy', () => ({
  default: {
    invokeVoid: mocks.mtprotoInvoke,
    serviceMessagePort: {invokeVoid: mocks.serviceInvoke}
  }
}));

vi.mock('@lib/mainWorker/mainMessagePort', () => ({
  default: {getMasterInstance: () => ({invokeVoid: mocks.mtprotoInvoke})}
}));

vi.mock('@config/debug', async(importOriginal) => ({
  ...await importOriginal<typeof import('@config/debug')>(),
  DEBUG: false
}));

const STORAGE_KEY = 'experimental_flags';

const rowInputOf = (container: HTMLElement, title: string) => {
  const row = [...container.querySelectorAll<HTMLElement>('*')].find((element) => {
    return element.children.length === 0 && element.textContent?.trim() === title;
  })?.closest<HTMLElement>('.row');
  return row?.querySelector<HTMLInputElement>('input[type="checkbox"]');
};

describe('Settings → Experimental when the browser refuses to save', () => {
  let container: HTMLDivElement;
  let originalApiManagerProxy: any;

  beforeEach(() => {
    vi.restoreAllMocks();
    originalApiManagerProxy = MOUNT_CLASS_TO.apiManagerProxy;
    MOUNT_CLASS_TO.apiManagerProxy = apiManagerProxy;
    localStorage.clear();
    container = document.createElement('div');
    document.body.append(container);
  });

  afterEach(() => {
    container.remove();
    localStorage.clear();
    vi.restoreAllMocks();
    delete (globalThis as {__TEAGRAM_ACTIVE_SERVER_ID__?: string}).__TEAGRAM_ACTIVE_SERVER_ID__;
    if(originalApiManagerProxy === undefined) delete MOUNT_CLASS_TO.apiManagerProxy;
    else MOUNT_CLASS_TO.apiManagerProxy = originalApiManagerProxy;
    mocks.toastNew.mockClear();
    mocks.mtprotoInvoke.mockClear();
    mocks.serviceInvoke.mockClear();
  });

  it('puts the RTL switch back to its saved value and shows the error', async() => {
    const dispose = render(() => <ExperimentalTab />, container);

    const rtl = rowInputOf(container, 'Experimental.RTL');
    expect(rtl).toBeDefined();
    expect(rtl.checked).toBe(false);

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    rtl.click();

    expect(rtl.checked).toBe(false);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});

    dispose();
  });

  it('updates the live logs switch and both buffers when another same-server tab disables collection', async() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(['logs']));
    const modes = await import('@config/modes');
    await import('@lib/debug/mountLogExport');
    (globalThis as {__TEAGRAM_ACTIVE_SERVER_ID__?: string}).__TEAGRAM_ACTIVE_SERVER_ID__ = 'default';
    modes.applyServerKeptFlags();
    const {capture, clearLogBuffer, getLogEntries, isLogBufferEnabled} = await import('@lib/debug/logsBuffer');
    clearLogBuffer();
    capture(LogTypes.Error, '[test]', []);
    expect(getLogEntries()).toHaveLength(1);
    const dispose = render(() => <ExperimentalTab />, container);

    const logs = rowInputOf(container, 'Experimental.Logs.Collect');
    expect(logs.checked).toBe(true);
    expect(isLogBufferEnabled()).toBe(true);
    expect(modes.default.debug).toBe(false);

    localStorage.setItem(STORAGE_KEY, JSON.stringify([]));
    window.dispatchEvent(new StorageEvent('storage', {
      key: STORAGE_KEY,
      oldValue: JSON.stringify(['logs']),
      newValue: JSON.stringify([])
    }));

    await vi.waitFor(() => {
      expect(logs.checked).toBe(false);
      expect(modes.default.logs).toBe(false);
      expect(isLogBufferEnabled()).toBe(false);
      expect(mocks.mtprotoInvoke).toHaveBeenLastCalledWith('setLogBufferEnabled', false);
      expect(mocks.serviceInvoke).toHaveBeenLastCalledWith('setLogBufferEnabled', false);
    });
    capture(LogTypes.Error, '[test]', []);
    expect(getLogEntries()).toHaveLength(1);

    dispose();
  });
});
