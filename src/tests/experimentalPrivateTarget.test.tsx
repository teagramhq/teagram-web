import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';

const mocks = vi.hoisted(() => ({
  privateTarget: true,
  tab: {
    payload: {animationData: {}},
    eventListener: {addEventListener: vi.fn()},
    slider: {createTab: vi.fn(() => ({open: vi.fn()}))}
  }
}));

vi.mock('@config/mtprotoTarget', async(importOriginal) => ({
  ...await importOriginal<typeof import('@config/mtprotoTarget')>(),
  isPrivateMtprotoTarget: () => mocks.privateTarget
}));

vi.mock('@components/solidJsTabs/superTabProvider', () => ({
  useSuperTab: () => [mocks.tab]
}));

vi.mock('@components/toast', () => ({toastNew: vi.fn()}));

vi.mock('@hooks/useIsConfirmationNeededOnClose', () => ({
  default: () => () => false
}));

vi.mock('@lib/apiManagerProxy', () => ({
  default: {}
}));

const hasRow = (container: HTMLElement, title: string) => [...container.querySelectorAll<HTMLElement>('*')].some((element) => {
  return element.children.length === 0 && element.textContent?.trim() === title;
});

describe('Settings → Experimental on each MTProto target', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    vi.stubEnv('VITE_MTPROTO_AUTO', '1');
    vi.stubEnv('VITE_MTPROTO_HAS_HTTP', '1');
    vi.stubEnv('VITE_MTPROTO_HAS_WS', '1');
    container = document.createElement('div');
    document.body.append(container);
  });

  afterEach(() => {
    container.remove();
    localStorage.clear();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('shows neither PFS, the test servers nor the HTTP transport on the private target', async() => {
    mocks.privateTarget = true;
    const {default: ExperimentalTab} = await import('@components/sidebarLeft/tabs/experimental');
    const dispose = render(() => <ExperimentalTab />, container);

    expect(hasRow(container, 'Experimental.Pfs')).toBe(false);
    expect(hasRow(container, 'Experimental.TestServer')).toBe(false);
    expect(hasRow(container, 'Experimental.Transport')).toBe(false);
    expect(container.querySelectorAll('input[type="radio"]')).toHaveLength(0);
    expect(hasRow(container, 'Experimental.Transport.HTTP')).toBe(false);
    expect(hasRow(container, 'Experimental.SharedWorker')).toBe(true);

    dispose();
  });

  it('keeps PFS, the test servers and the transports on the public target', async() => {
    mocks.privateTarget = false;
    const {default: ExperimentalTab} = await import('@components/sidebarLeft/tabs/experimental');
    const dispose = render(() => <ExperimentalTab />, container);

    expect(hasRow(container, 'Experimental.Pfs')).toBe(true);
    expect(hasRow(container, 'Experimental.TestServer')).toBe(true);
    expect(container.querySelectorAll('input[type="radio"]')).toHaveLength(3);
    expect(hasRow(container, 'Experimental.Transport.HTTP')).toBe(true);

    dispose();
  });
});
