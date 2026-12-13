import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';

const mocks = vi.hoisted(() => ({
  toastNew: vi.fn(),
  tab: {
    eventListener: {addEventListener: vi.fn()},
    slider: {createTab: vi.fn(() => ({open: vi.fn()}))}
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
  default: {}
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

  beforeEach(() => {
    localStorage.clear();
    container = document.createElement('div');
    document.body.append(container);
  });

  afterEach(() => {
    container.remove();
    localStorage.clear();
    vi.restoreAllMocks();
    mocks.toastNew.mockClear();
  });

  it('puts the RTL switch back to its saved value and shows the error', async() => {
    const {default: ExperimentalTab} = await import('@components/sidebarLeft/tabs/experimental');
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
});
