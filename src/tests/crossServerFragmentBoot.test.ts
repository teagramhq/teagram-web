import {afterEach, describe, expect, it, vi} from 'vitest';

const handoffMocks = vi.hoisted(() => ({
  prepare: vi.fn(),
  reject: vi.fn()
}));

vi.mock('@helpers/privateUsernameInviteHandoff', () => ({
  isPrivateUsernameInviteAccountHandoffPending: () => false,
  preparePrivateUsernameInviteAccountHandoff: handoffMocks.prepare,
  rejectPrivateUsernameInviteAccountHandoff: handoffMocks.reject
}));

import {createBootCrossServerRouter, createPendingTransferFailure} from '@/lib/crossServerFragmentBoot';
import {encodeFragmentLink} from '@/tests/helpers/fragmentLink';

const HOSTED_INVITE = encodeFragmentLink({type: 5, host: 'chat.example', secret: new Uint8Array(32)});
const SECOND_HOSTED_INVITE = encodeFragmentLink({type: 5, host: 'other.example', secret: new Uint8Array(32)});

function createPanelUi() {
  const errors: string[] = [];
  const showPanel = vi.fn((title: string, description?: string) => {
    document.querySelectorAll('[data-title]').forEach((panel) => panel.remove());
    const shell = document.createElement('div');
    shell.dataset.title = title;
    const card = document.createElement('section');
    if(description) card.textContent = description;
    shell.append(card);
    document.body.append(shell);
    return {shell, card};
  });
  const createButton = (label: string, onClick: () => void) => {
    const button = document.createElement('button');
    button.textContent = label;
    button.addEventListener('click', onClick);
    return button;
  };
  return {
    errors,
    showPanel,
    createButton,
    addError: vi.fn((_card: HTMLElement, message: string) => errors.push(message))
  };
}

async function captureHostedInvite() {
  const runtime = globalThis as typeof globalThis & {__TEAGRAM_ACTIVE_SERVER_ID__?: string};
  runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = `custom-${'a'.repeat(64)}`;
  const capture = await import('@helpers/capturePrivateUsernameInvite');
  await import('@/pages/privateUsernameInvite');
  capture.getCapturedPrivateUsernameInvite(true);
  history.replaceState(history.state, '', '/');
  history.replaceState(history.state, '', `/${HOSTED_INVITE}`);
  return capture;
}

describe('cross-server profile boot', () => {
  afterEach(() => {
    handoffMocks.prepare.mockReset();
    handoffMocks.reject.mockReset();
    vi.restoreAllMocks();
    document.body.replaceChildren();
    history.replaceState(history.state, '', '/');
    (window as any).__TEAGRAM_CLEAR_CAPTURED_PRIVATE_USERNAME_INVITE__?.(HOSTED_INVITE);
    (window as any).__TEAGRAM_CLEAR_PRIVATE_USERNAME_INVITE__?.(HOSTED_INVITE);
    delete (globalThis as any).__TEAGRAM_ACTIVE_SERVER_ID__;
  });

  it('stores invite fragments only for retryable transfer failures', () => {
    expect(createPendingTransferFailure(HOSTED_INVITE, 'chat.example', 'server-identity-mismatch')).toEqual({
      host: 'chat.example',
      reason: 'server-identity-mismatch'
    });
    expect(createPendingTransferFailure(HOSTED_INVITE, 'chat.example', 'transfer-failed')).toEqual({
      host: 'chat.example',
      reason: 'transfer-failed',
      fragment: HOSTED_INVITE
    });
  });

  it('does not carry the source account number into the linked profile tab', async() => {
    const replace = vi.fn();
    const targetWindow = {
      sessionStorage: {clear: vi.fn(), setItem: vi.fn()},
      opener: window,
      location: {replace},
      close: vi.fn()
    } as unknown as Window;
    vi.spyOn(window, 'open').mockReturnValue(targetWindow);

    const ui = createPanelUi();
    const router = createBootCrossServerRouter('web.teagram.io', ui);
    const fragment = encodeFragmentLink({type: 1, host: 'chat.example', username: 'alice'});
    history.replaceState(history.state, '', `/?account=2${fragment}`);

    try {
      const routing = router.route(fragment);
      await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Confirm and open')).toBe(true));
      Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Confirm and open')!.click();
      await routing;

      expect(replace).toHaveBeenCalledOnce();
      expect(new URL(replace.mock.calls[0][0]).searchParams.has('account')).toBe(false);
    } finally {
      router.dispose();
    }
  });

  it('discards a captured hosted invite when the user cancels confirmation', async() => {
    const capture = await captureHostedInvite();
    const clearAppInvite = vi.spyOn(window as any, '__TEAGRAM_CLEAR_PRIVATE_USERNAME_INVITE__');
    const ui = createPanelUi();
    const router = createBootCrossServerRouter('web.teagram.io', ui);

    try {
      const routing = router.route(HOSTED_INVITE, true);
      await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Cancel')).toBe(true));
      Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Cancel')!.click();
      await expect(routing).resolves.toBe(false);

      expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
      expect(clearAppInvite).toHaveReturnedWith(true);
      expect((window as any).__TEAGRAM_CLEAR_PRIVATE_USERNAME_INVITE__(HOSTED_INVITE)).toBe(false);
      expect(handoffMocks.prepare).not.toHaveBeenCalled();
    } finally {
      router.dispose();
    }
  });

  it('discards a captured hosted invite when a hashchange replaces confirmation', async() => {
    const capture = await captureHostedInvite();
    const clearAppInvite = vi.spyOn(window as any, '__TEAGRAM_CLEAR_PRIVATE_USERNAME_INVITE__');
    const router = createBootCrossServerRouter('web.teagram.io', createPanelUi());
    router.listen(window);

    try {
      const routing = router.route(HOSTED_INVITE, true);
      await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Confirm and open')).toBe(true));
      history.replaceState(history.state, '', '/#replaced');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await routing;
      await vi.waitFor(() => expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined());

      expect(clearAppInvite).toHaveReturnedWith(true);
      expect((window as any).__TEAGRAM_CLEAR_PRIVATE_USERNAME_INVITE__(HOSTED_INVITE)).toBe(false);
      expect(handoffMocks.prepare).not.toHaveBeenCalled();
    } finally {
      router.dispose();
    }
  });

  it('shows a retry and keeps a captured invite when transfer fails, then consumes it after retry succeeds', async() => {
    const capture = await captureHostedInvite();
    const ui = createPanelUi();
    const targetWindows = [0, 1].map(() => ({
      sessionStorage: {clear: vi.fn(), setItem: vi.fn()},
      opener: window,
      location: {replace: vi.fn()},
      close: vi.fn()
    } as unknown as Window));
    let targetWindowIndex = 0;
    vi.spyOn(window, 'open').mockImplementation(() => targetWindows[targetWindowIndex++] || null);
    handoffMocks.prepare
    .mockReturnValueOnce({transferTo: vi.fn(async() => false), cancel: vi.fn()})
    .mockReturnValueOnce({transferTo: vi.fn(async() => true), cancel: vi.fn()});
    const router = createBootCrossServerRouter('web.teagram.io', ui);

    try {
      const firstRouting = router.route(HOSTED_INVITE, true);
      await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Confirm and open')).toBe(true));
      Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Confirm and open')!.click();
      await firstRouting;

      await vi.waitFor(() => expect(ui.errors.some((message) => message.toLowerCase().includes('try again'))).toBe(true));
      expect(capture.getCapturedPrivateUsernameInvite()).toBe(HOSTED_INVITE);
      expect(targetWindows[0].close).toHaveBeenCalledOnce();
      expect(handoffMocks.prepare).toHaveBeenCalledOnce();

      Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Try again')!.click();
      await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Confirm and open')).toBe(true));
      Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Confirm and open')!.click();
      await vi.waitFor(() => expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined());

      expect(handoffMocks.prepare).toHaveBeenCalledTimes(2);
    } finally {
      router.dispose();
    }
  });

  it('waits for a failed invite only while it can still be tried again', async() => {
    await captureHostedInvite();
    const targetWindow = {
      sessionStorage: {clear: vi.fn(), setItem: vi.fn()},
      opener: window,
      location: {replace: vi.fn()},
      close: vi.fn()
    } as unknown as Window;
    vi.spyOn(window, 'open').mockReturnValue(targetWindow);
    handoffMocks.prepare.mockReturnValue({transferTo: vi.fn(async() => false), cancel: vi.fn()});
    const router = createBootCrossServerRouter('web.teagram.io', createPanelUi());
    const button = (label: string) => Array.from(document.querySelectorAll('button'))
    .find((element) => element.textContent === label);

    try {
      const routing = router.route(HOSTED_INVITE, true);
      await vi.waitFor(() => expect(button('Confirm and open')).toBeDefined());
      button('Confirm and open')!.click();
      await routing;
      await vi.waitFor(() => expect(button('Try again')).toBeDefined());
      await expect(router.handedOver()).resolves.toBe(false);

      button('Try again')!.click();
      await vi.waitFor(() => expect(button('Cancel')).toBeDefined());
      await expect(router.handedOver()).resolves.toBe(false);
      button('Cancel')!.click();

      await vi.waitFor(async() => expect(await router.handedOver()).toBe(true));
    } finally {
      router.dispose();
    }
  });

  it.each(['Cancel', 'Confirm and open'])('stops waiting for a failed invite whose retry a newer link replaced, after "%s"', async(answer) => {
    await captureHostedInvite();
    const targetWindow = {
      sessionStorage: {clear: vi.fn(), setItem: vi.fn()},
      opener: window,
      location: {replace: vi.fn()},
      close: vi.fn()
    } as unknown as Window;
    vi.spyOn(window, 'open').mockReturnValue(targetWindow);
    handoffMocks.prepare
    .mockReturnValueOnce({transferTo: vi.fn(async() => false), cancel: vi.fn()})
    .mockReturnValueOnce({transferTo: vi.fn(async() => true), cancel: vi.fn()});
    const router = createBootCrossServerRouter('web.teagram.io', createPanelUi());
    const button = (label: string) => Array.from(document.querySelectorAll('button'))
    .find((element) => element.textContent === label);

    try {
      const routing = router.route(HOSTED_INVITE, true);
      await vi.waitFor(() => expect(button('Confirm and open')).toBeDefined());
      button('Confirm and open')!.click();
      await routing;
      await vi.waitFor(() => expect(button('Try again')).toBeDefined());

      history.replaceState(history.state, '', `/${SECOND_HOSTED_INVITE}`);
      const later = router.route(SECOND_HOSTED_INVITE, true);
      await vi.waitFor(() => expect(button('Confirm and open')).toBeDefined());
      expect(button('Try again')).toBeUndefined();
      button(answer)!.click();
      await later;

      await vi.waitFor(async() => expect(await router.handedOver()).toBe(true));
    } finally {
      router.dispose();
    }
  });

  it('reports a pending transfer failure after router invalidation without silently discarding the invite', async() => {
    const capture = await captureHostedInvite();
    const ui = createPanelUi();
    const targetWindow = {
      sessionStorage: {clear: vi.fn(), setItem: vi.fn()},
      opener: window,
      location: {replace: vi.fn()},
      close: vi.fn()
    } as unknown as Window;
    vi.spyOn(window, 'open').mockReturnValue(targetWindow);
    let resolveTransfer: ((transferred: boolean) => void) | undefined;
    const cancel = vi.fn(() => resolveTransfer?.(false));
    handoffMocks.prepare.mockReturnValue({
      transferTo: vi.fn(() => new Promise<boolean>((resolve) => { resolveTransfer = resolve; })),
      cancel
    });
    const router = createBootCrossServerRouter('web.teagram.io', ui);
    router.listen(window);

    try {
      const routing = router.route(HOSTED_INVITE, true);
      await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Confirm and open')).toBe(true));
      Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Confirm and open')!.click();
      await routing;
      expect(resolveTransfer).toBeDefined();

      history.replaceState(history.state, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
      expect(targetWindow.close).not.toHaveBeenCalled();
      resolveTransfer!(false);

      await vi.waitFor(() => expect(ui.errors.some((message) => message.toLowerCase().includes('try again'))).toBe(true));
      expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Try again')).toBe(true);
      expect(targetWindow.close).toHaveBeenCalledOnce();
      expect(capture.getCapturedPrivateUsernameInvite()).toBe(HOSTED_INVITE);
    } finally {
      router.dispose();
    }
  });

  it('defers an earlier transfer failure until the newer consent dialog closes', async() => {
    const ui = createPanelUi();
    const targetWindows = [0, 1].map(() => ({
      sessionStorage: {clear: vi.fn(), setItem: vi.fn()},
      opener: window,
      location: {replace: vi.fn()},
      close: vi.fn()
    } as unknown as Window));
    vi.spyOn(window, 'open').mockImplementation((..._args: Parameters<typeof window.open>) => targetWindows[0]);
    let resolveTransfer: ((transferred: boolean) => void) | undefined;
    handoffMocks.prepare
    .mockReturnValueOnce({
      transferTo: vi.fn(() => new Promise<boolean>((resolve) => { resolveTransfer = resolve; })),
      cancel: vi.fn()
    });
    const router = createBootCrossServerRouter('web.teagram.io', ui);
    history.replaceState(history.state, '', `/${HOSTED_INVITE}`);

    try {
      const firstRouting = router.route(HOSTED_INVITE, true);
      await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Confirm and open')).toBe(true));
      Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Confirm and open')!.click();
      await firstRouting;

      history.replaceState(history.state, '', `/${SECOND_HOSTED_INVITE}`);
      const secondRouting = router.route(SECOND_HOSTED_INVITE, true);
      await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Confirm and open')).toBe(true));
      const newerConsent = document.querySelector('[data-title="Open link on another server"]');
      expect(newerConsent).not.toBeNull();

      resolveTransfer!(false);
      await Promise.resolve();

      expect(newerConsent?.isConnected).toBe(true);
      expect(ui.showPanel.mock.calls.map(([title]) => title)).not.toContain('Could not open this server');
      expect(targetWindows[0].close).toHaveBeenCalledOnce();

      Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Cancel')!.click();
      await expect(secondRouting).resolves.toBe(false);

      await vi.waitFor(() => expect(ui.errors.some((message) => message.toLowerCase().includes('try again'))).toBe(true));
      expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Try again')).toBe(true);
    } finally {
      router.dispose();
    }
  });

  it('reports an earlier transfer failure after a newer consent dialog is cancelled', async() => {
    const ui = createPanelUi();
    const targetWindow = {
      sessionStorage: {clear: vi.fn(), setItem: vi.fn()},
      opener: window,
      location: {replace: vi.fn()},
      close: vi.fn()
    } as unknown as Window;
    vi.spyOn(window, 'open').mockReturnValue(targetWindow);
    let resolveTransfer: ((transferred: boolean) => void) | undefined;
    handoffMocks.prepare.mockReturnValue({
      transferTo: vi.fn(() => new Promise<boolean>((resolve) => { resolveTransfer = resolve; })),
      cancel: vi.fn()
    });
    const router = createBootCrossServerRouter('web.teagram.io', ui);
    history.replaceState(history.state, '', `/${HOSTED_INVITE}`);

    try {
      const firstRouting = router.route(HOSTED_INVITE, true);
      await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Confirm and open')).toBe(true));
      Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Confirm and open')!.click();
      await firstRouting;

      history.replaceState(history.state, '', `/${SECOND_HOSTED_INVITE}`);
      const secondRouting = router.route(SECOND_HOSTED_INVITE, true);
      await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Cancel')).toBe(true));
      Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Cancel')!.click();
      await expect(secondRouting).resolves.toBe(false);

      resolveTransfer!(false);

      await vi.waitFor(() => expect(ui.errors.some((message) => message.toLowerCase().includes('try again'))).toBe(true));
      expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Try again')).toBe(true);
      expect(targetWindow.close).toHaveBeenCalledOnce();
    } finally {
      router.dispose();
    }
  });

  it('discards an identity-rejected invite while a newer consent dialog is open', async() => {
    const capture = await captureHostedInvite();
    const ui = createPanelUi();
    const targetWindows = [0, 1].map(() => ({
      sessionStorage: {clear: vi.fn(), setItem: vi.fn()},
      opener: window,
      location: {replace: vi.fn()},
      close: vi.fn()
    } as unknown as Window));
    vi.spyOn(window, 'open').mockImplementation((..._args: Parameters<typeof window.open>) => targetWindows.shift() || null);
    let rejectFirstTransfer: (() => void) | undefined;
    handoffMocks.prepare
    .mockImplementationOnce((_secret: string, _source: Window, options: {onIdentityMismatch?: () => void}) => ({
      transferTo: vi.fn(() => new Promise<boolean>((resolve) => {
        rejectFirstTransfer = () => {
          options.onIdentityMismatch?.();
          resolve(false);
        };
      })),
      cancel: vi.fn()
    }))
    .mockReturnValueOnce({transferTo: vi.fn(async() => true), cancel: vi.fn()});
    const router = createBootCrossServerRouter('web.teagram.io', ui);
    history.replaceState(history.state, '', `/${HOSTED_INVITE}`);

    try {
      const firstRouting = router.route(HOSTED_INVITE, true);
      await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Confirm and open')).toBe(true));
      Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Confirm and open')!.click();
      await firstRouting;

      history.replaceState(history.state, '', `/${SECOND_HOSTED_INVITE}`);
      const secondRouting = router.route(SECOND_HOSTED_INVITE, true);
      await vi.waitFor(() => expect(document.querySelector('[data-title="Open link on another server"]')).not.toBeNull());

      rejectFirstTransfer!();
      await vi.waitFor(() => expect(capture.getCapturedPrivateUsernameInvite()).toBe(SECOND_HOSTED_INVITE));
      expect(document.querySelector('[data-title="Open link on another server"]')).not.toBeNull();
      // the failure still waits to be told
      await expect(router.handedOver()).resolves.toBe(false);

      Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Cancel')!.click();
      await expect(secondRouting).resolves.toBe(false);
      await vi.waitFor(() => expect(ui.errors.some((message) => message.includes('identity changed'))).toBe(true));
      expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
      expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Try again')).toBe(false);
    } finally {
      router.dispose();
    }
  });

  it('discards a captured invite when the confirmed server rejects its identity', async() => {
    const capture = await captureHostedInvite();
    const ui = createPanelUi();
    const targetWindow = {
      sessionStorage: {clear: vi.fn(), setItem: vi.fn()},
      opener: window,
      location: {replace: vi.fn()},
      close: vi.fn()
    } as unknown as Window;
    vi.spyOn(window, 'open').mockReturnValue(targetWindow);
    handoffMocks.prepare.mockImplementation((_secret: string, _source: Window, options: {onIdentityMismatch?: () => void}) => ({
      transferTo: vi.fn(async() => {
        options.onIdentityMismatch?.();
        return false;
      }),
      cancel: vi.fn()
    }));
    const router = createBootCrossServerRouter('web.teagram.io', ui);

    try {
      const routing = router.route(HOSTED_INVITE, true);
      await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Confirm and open')).toBe(true));
      Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Confirm and open')!.click();
      await routing;

      await vi.waitFor(() => expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined());
      expect(ui.errors.some((message) => message.includes('identity changed'))).toBe(true);
      expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Try again')).toBe(false);
      // the failure is told on this page, so a reload must not take it away
      await expect(router.handedOver()).resolves.toBe(false);

      // a newer link's panel takes the failure's place, which leaves nothing to keep the page for
      history.replaceState(history.state, '', `/${SECOND_HOSTED_INVITE}`);
      const later = router.route(SECOND_HOSTED_INVITE, true);
      await vi.waitFor(() => expect(document.querySelector('[data-title="Open link on another server"]')).not.toBeNull());
      Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Cancel')!.click();
      await expect(later).resolves.toBe(false);
      await expect(router.handedOver()).resolves.toBe(true);
      expect(handoffMocks.prepare).toHaveBeenCalledOnce();
    } finally {
      router.dispose();
    }
  });

  it('shows a non-retryable message when the target has no server identity', async() => {
    const ui = createPanelUi();
    const targetWindow = {
      sessionStorage: {clear: vi.fn(), setItem: vi.fn()},
      opener: window,
      location: {replace: vi.fn()},
      close: vi.fn()
    } as unknown as Window;
    vi.spyOn(window, 'open').mockReturnValue(targetWindow);
    handoffMocks.prepare.mockImplementation((_secret: string, _source: Window, options: {onTargetUnavailable?: () => void}) => ({
      transferTo: vi.fn(async() => {
        options.onTargetUnavailable?.();
        return false;
      }),
      cancel: vi.fn()
    }));
    const router = createBootCrossServerRouter('web.teagram.io', ui);

    try {
      const routing = router.route(HOSTED_INVITE, true);
      await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Confirm and open')).toBe(true));
      Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Confirm and open')!.click();
      await routing;

      await vi.waitFor(() => expect(ui.errors.some((message) => message.includes('chat.example'))).toBe(true));
      expect(ui.errors.some((message) => /open it on/i.test(message))).toBe(true);
      expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Try again')).toBe(false);
      expect(targetWindow.close).toHaveBeenCalledOnce();
    } finally {
      router.dispose();
    }
  });

  it('explains that a rejected invite belongs to another server without offering retry', async() => {
    const ui = createPanelUi();
    const targetWindow = {
      sessionStorage: {clear: vi.fn(), setItem: vi.fn()},
      opener: window,
      location: {replace: vi.fn()},
      close: vi.fn()
    } as unknown as Window;
    vi.spyOn(window, 'open').mockReturnValue(targetWindow);
    handoffMocks.prepare.mockImplementation((_secret: string, _source: Window, options: {onInviteForOtherServer?: () => void}) => ({
      transferTo: vi.fn(async() => {
        options.onInviteForOtherServer?.();
        return false;
      }),
      cancel: vi.fn()
    }));
    const router = createBootCrossServerRouter('web.teagram.io', ui);

    try {
      const routing = router.route(HOSTED_INVITE, true);
      await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Confirm and open')).toBe(true));
      Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Confirm and open')!.click();
      await routing;

      await vi.waitFor(() => expect(ui.errors.some((message) => message.includes('chat.example'))).toBe(true));
      expect(ui.errors.some((message) => /different server/i.test(message))).toBe(true);
      expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Try again')).toBe(false);
    } finally {
      router.dispose();
    }
  });
});
