import {afterEach, describe, expect, it, vi} from 'vitest';
import appNavigationController, {AppNavigationController, NavigationItem} from '@components/appNavigationController';
import {subscribeToPrivateUsernameV1InviteFragment, takePrivateUsernameV1InviteFragment} from '@/pages/privateUsernameInvite';

describe('AppNavigationController backByItem', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not change browser history when an item refuses to close', () => {
    const item: NavigationItem = {
      type: 'popup',
      onPop: vi.fn(() => false)
    };
    const controller = Object.assign(Object.create(AppNavigationController.prototype), {
      navigations: [item],
      manual: false,
      debug: false,
      log: Object.assign(vi.fn(), {warn: vi.fn()}),
      popping: false
    }) as AppNavigationController;
    const pushState = vi.spyOn(history, 'pushState');

    controller.backByItem(item);

    expect(item.onPop).toHaveBeenCalledOnce();
    expect(controller.getNextIndex()).toBe(1);
    expect(pushState).not.toHaveBeenCalled();
  });
});

describe('AppNavigationController v1 fragment navigation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('routes same-document v1 fragment pushes after navigation commits', () => {
    const controller: any = appNavigationController;
    const originalOnHashChange = controller.onHashChange;
    const onHashChange = vi.fn();
    controller.onHashChange = onHashChange;
    const overrideHash = vi.spyOn(controller, 'overrideHash').mockImplementation(() => {});
    vi.stubGlobal('navigation', {currentEntry: {index: 1}});
    let handler: (() => void) | undefined;

    const event = {
      destination: {
        index: 2,
        url: 'https://web.teagram.io/#~QQHDpNc',
        sameDocument: true,
        getState: () => controller.id
      },
      navigationType: 'push',
      intercept: vi.fn((options: {handler: () => void}) => {
        handler = options.handler;
      })
    } as unknown as NavigationEvent;

    try {
      controller.onNavigate(event);

      expect(event.intercept).toHaveBeenCalledOnce();
      expect(overrideHash).not.toHaveBeenCalled();
      expect(onHashChange).not.toHaveBeenCalled();
      handler?.();
      expect(overrideHash).toHaveBeenCalledWith('#~QQHDpNc');
      expect(onHashChange).toHaveBeenCalledExactlyOnceWith('#~QQHDpNc');
    } finally {
      controller.onHashChange = originalOnHashChange;
    }
  });

  it('passes a captured invite to the hash handler even when a sign-in listener takes it first', () => {
    const controller: any = appNavigationController;
    const originalLog = controller.log;
    const originalOnHashChange = controller.onHashChange;
    const originalCurrentHash = controller.currentHash;
    const originalOverriddenHash = controller.overriddenHash;
    const originalUrl = `${location.pathname}${location.search}${location.hash}`;
    const invite = '#~RQsecret-invite-code';
    history.replaceState(history.state, '', `${location.pathname}${location.search}`);
    controller.currentHash = '';
    controller.overriddenHash = '';
    takePrivateUsernameV1InviteFragment();
    const onInvite = vi.fn((fragment: string) => {
      expect(fragment).toBe(invite);
      expect(location.hash).toBe('');
      expect(takePrivateUsernameV1InviteFragment()).toBe(invite);
    });
    const unsubscribe = subscribeToPrivateUsernameV1InviteFragment(onInvite);
    const onHashChange = vi.fn((capturedFragment?: string) => {
      expect(capturedFragment).toBe(invite);
      expect(location.hash).toBe('');
    });
    controller.onHashChange = onHashChange;
    const logged: unknown[][] = [];
    const log = Object.assign(vi.fn((...args: unknown[]) => logged.push(args)), {
      bindPrefix: vi.fn(() => (...args: unknown[]) => logged.push(args)),
      warn: vi.fn((...args: unknown[]) => logged.push(args))
    });
    controller.log = log;
    const overrideHash = vi.spyOn(controller, 'overrideHash').mockImplementation(() => {});
    vi.stubGlobal('navigation', {currentEntry: {index: 1, url: `${location.origin}/?debug=1${invite}`}});
    let handler: (() => void) | undefined;

    const replaceEvent = {
      destination: {
        index: 1,
        url: `${location.origin}/?debug=1`,
        sameDocument: true,
        getState: () => controller.id
      },
      navigationType: 'replace',
      intercept: vi.fn()
    } as unknown as NavigationEvent;
    const originalReplaceState = history.replaceState.bind(history);
    const replaceStateSpy = vi.spyOn(history, 'replaceState').mockImplementation((state, unused, url) => {
      originalReplaceState(state, unused, url);
      if(String(url).includes('?debug=1') && !String(url).includes('#')) controller.onNavigate(replaceEvent);
    });

    const event = {
      destination: {
        index: 2,
        url: `${location.origin}/?debug=1${invite}`,
        sameDocument: true,
        getState: () => controller.id
      },
      navigationType: 'push',
      intercept: vi.fn((options: {handler: () => void}) => {
        handler = options.handler;
      })
    } as unknown as NavigationEvent;

    try {
      controller.onNavigate(event);
      handler?.();

      expect(takePrivateUsernameV1InviteFragment()).toBeUndefined();
      expect(onInvite).toHaveBeenCalledExactlyOnceWith(invite);
      expect(location.hash).toBe('');
      expect((window as any).__teagramPrivateUsernameInvitePending).toBeUndefined();
      expect(overrideHash).not.toHaveBeenCalled();
      expect(onHashChange).toHaveBeenCalledOnce();
      expect(logged.flat().join(' ')).not.toContain('secret-invite-code');
    } finally {
      takePrivateUsernameV1InviteFragment();
      unsubscribe();
      history.replaceState(history.state, '', originalUrl);
      controller.currentHash = originalCurrentHash;
      controller.overriddenHash = originalOverriddenHash;
      controller.onHashChange = originalOnHashChange;
      controller.log = originalLog;
      replaceStateSpy.mockRestore();
    }
  });

  it('does not log a v1 invite destination URL', () => {
    const logged: unknown[][] = [];
    const log = Object.assign(vi.fn((...args: unknown[]) => logged.push(args)), {
      bindPrefix: vi.fn(() => (...args: unknown[]) => logged.push(args))
    });
    const controller = appNavigationController as any;
    const originalLog = controller.log;
    controller.log = log;
    vi.stubGlobal('navigation', {currentEntry: {index: 1}});
    const event = {
      destination: {
        index: 2,
        url: 'https://web.teagram.io/?debug=1#~RQsecret-invite-code',
        sameDocument: true,
        getState: () => 1
      },
      navigationType: 'push',
      intercept: vi.fn()
    } as unknown as NavigationEvent;

    try {
      controller.onNavigate(event);
      expect(logged.flat().join(' ')).not.toContain('secret-invite-code');
      expect(logged).toHaveLength(1);
    } finally {
      controller.log = originalLog;
    }
  });

  it('captures and clears a v1 invite before logging a legacy popstate with debug enabled', () => {
    const invite = '#~RQsecret-invite-code';
    const originalUrl = `${location.pathname}${location.search}${location.hash}`;
    history.replaceState(history.state, '', `/?debug=1${invite}`);
    takePrivateUsernameV1InviteFragment();

    const logged: unknown[][] = [];
    const log = Object.assign(vi.fn((...args: unknown[]) => logged.push(args)), {
      warn: vi.fn((...args: unknown[]) => logged.push(args))
    });
    const controller: any = Object.assign(Object.create(AppNavigationController.prototype), {
      navigations: [],
      id: 0,
      debug: true,
      log,
      currentHash: '#previous',
      overriddenHash: '',
      isPossibleSwipe: false,
      onHashChange: vi.fn((capturedFragment?: string) => {
        expect(capturedFragment).toBe(invite);
        expect(location.hash).toBe('');
        expect(takePrivateUsernameV1InviteFragment()).toBeUndefined();
      }),
      pushState: vi.fn()
    });
    const onInvite = vi.fn((fragment: string) => {
      expect(fragment).toBe(invite);
      expect(location.hash).toBe('');
      expect(takePrivateUsernameV1InviteFragment()).toBe(invite);
    });
    const unsubscribe = subscribeToPrivateUsernameV1InviteFragment(onInvite);

    try {
      controller._onPopState(invite, 0);

      expect(location.search).toBe('?debug=1');
      expect(location.hash).toBe('');
      expect(onInvite).toHaveBeenCalledExactlyOnceWith(invite);
      expect(logged.flat().join(' ')).not.toContain('secret-invite-code');
    } finally {
      takePrivateUsernameV1InviteFragment();
      unsubscribe();
      history.replaceState(history.state, '', originalUrl);
    }
  });

  it('dispatches a captured invite on Firefox popstate even when both hashes are empty', () => {
    const invite = '#~RQsecret-invite-code';
    const originalUrl = `${location.pathname}${location.search}${location.hash}`;
    const controller: any = Object.assign(Object.create(AppNavigationController.prototype), {
      navigations: [],
      id: 1,
      debug: false,
      log: Object.assign(vi.fn(), {warn: vi.fn()}),
      currentHash: '',
      overriddenHash: '',
      isPossibleSwipe: false,
      onHashChange: vi.fn((capturedFragment?: string) => {
        expect(capturedFragment).toBe(invite);
        expect(location.hash).toBe('');
        expect(takePrivateUsernameV1InviteFragment()).toBeUndefined();
      }),
      pushState: vi.fn()
    });
    const onInvite = vi.fn((fragment: string) => {
      expect(fragment).toBe(invite);
      expect(location.hash).toBe('');
      expect(takePrivateUsernameV1InviteFragment()).toBe(invite);
    });
    const unsubscribe = subscribeToPrivateUsernameV1InviteFragment(onInvite);

    try {
      history.replaceState(history.state, '', `/?debug=1`);
      controller._onPopState(invite, 0);

      expect(onInvite).toHaveBeenCalledExactlyOnceWith(invite);
      expect(controller.onHashChange).toHaveBeenCalledExactlyOnceWith(invite);
      expect(controller.pushState).not.toHaveBeenCalled();
    } finally {
      takePrivateUsernameV1InviteFragment();
      unsubscribe();
      history.replaceState(history.state, '', originalUrl);
    }
  });

  it('dispatches a captured invite once while closing an open popup during traversal', () => {
    const invite = '#~RQsecret-invite-code';
    const originalUrl = `${location.pathname}${location.search}${location.hash}`;
    const popup: NavigationItem = {
      type: 'popup',
      onPop: vi.fn(() => true)
    };
    const controller: any = Object.assign(Object.create(AppNavigationController.prototype), {
      navigations: [popup],
      id: 1,
      debug: false,
      log: Object.assign(vi.fn(), {warn: vi.fn()}),
      currentHash: '',
      overriddenHash: '',
      isPossibleSwipe: false,
      onHashChange: vi.fn(),
      pushState: vi.fn()
    });

    try {
      history.replaceState(history.state, '', '/?debug=1');
      controller._onPopState(invite, 0, true);

      expect(controller.onHashChange).toHaveBeenCalledExactlyOnceWith(invite);
      expect(popup.onPop).toHaveBeenCalledOnce();
      expect(location.hash).toBe('');
    } finally {
      takePrivateUsernameV1InviteFragment();
      history.replaceState(history.state, '', originalUrl);
    }
  });

  it('routes a v1 hashchange on browsers without the Navigation API', () => {
    const previousUrl = location.href;
    const previousState = history.state;
    const controller: any = new AppNavigationController();
    const onHashChange = vi.fn();
    controller.onHashChange = onHashChange;
    controller.currentHash = location.hash;

    try {
      history.replaceState(history.state, '', '#~QQHDpNc');
      window.dispatchEvent(new HashChangeEvent('hashchange'));

      expect(onHashChange).toHaveBeenCalledOnce();
      expect(controller.currentHash).toBe('#~QQHDpNc');
    } finally {
      window.removeEventListener('hashchange', controller.onHashChangeEvent);
      window.removeEventListener('popstate', controller.onPopState);
      history.replaceState(previousState, '', previousUrl);
    }
  });

  it('routes a v1 fragment replacement when the Navigation API is available', async() => {
    const previousUrl = location.href;
    const previousState = history.state;
    const originalNavigation = appNavigationController as any;
    window.removeEventListener('hashchange', originalNavigation.onHashChangeEvent);
    const navigationApi = {
      currentEntry: {index: 1},
      navigate: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    };
    vi.stubGlobal('navigation', navigationApi);
    vi.resetModules();
    const {default: controller} = await import('@components/appNavigationController');
    const onHashChange = vi.fn();
    (controller as any).onHashChange = onHashChange;
    (controller as any).currentHash = '#@previous';
    (controller as any).overriddenHash = '#@previous';
    const overrideHash = vi.spyOn(controller, 'overrideHash');

    try {
      history.replaceState(history.state, '', '#~QQHDpNc');
      window.dispatchEvent(new HashChangeEvent('hashchange'));

      expect(onHashChange).toHaveBeenCalledOnce();
      expect(overrideHash).not.toHaveBeenCalled();
      expect((controller as any).currentHash).toBe('#~QQHDpNc');
      expect((controller as any).overriddenHash).toBe('');
    } finally {
      window.removeEventListener('hashchange', (controller as any).onHashChangeEvent);
      navigationApi.removeEventListener('navigate', (controller as any).onNavigate);
      history.replaceState(previousState, '', previousUrl);
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it('restores Navigation API handling when guarded navigation is cancelled', async() => {
    const previousUrl = location.href;
    const previousState = history.state;
    const originalController = appNavigationController as any;
    window.removeEventListener('hashchange', originalController.onHashChangeEvent);
    const navigationApi = {
      currentEntry: {index: 1},
      navigate: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    };
    vi.stubGlobal('navigation', navigationApi);
    vi.resetModules();
    const {default: controller} = await import('@components/appNavigationController');
    const navigationController = controller as any;
    const onHashChange = vi.fn();
    navigationController.onHashChange = onHashChange;
    const onNavigate = navigationController.onNavigate;
    const overrideHash = vi.spyOn(controller, 'overrideHash').mockImplementation(() => {});
    navigationApi.addEventListener.mockClear();
    navigationApi.removeEventListener.mockClear();
    vi.useFakeTimers();
    let invitePending = false;

    try {
      navigationController.navigateToUrl('/recovery', () => !invitePending);
      invitePending = true;

      expect(navigationApi.removeEventListener).toHaveBeenCalledExactlyOnceWith('navigate', onNavigate);
      await vi.advanceTimersByTimeAsync(100);
      expect(navigationApi.addEventListener).toHaveBeenCalledExactlyOnceWith('navigate', onNavigate);

      const event = {
        destination: {
          index: 1,
          url: `${location.origin}/#@later`,
          sameDocument: true,
          getState: () => 'another-controller'
        },
        navigationType: 'push',
        intercept: vi.fn()
      } as unknown as NavigationEvent;
      navigationApi.addEventListener.mock.calls[0][1](event);

      expect(overrideHash).toHaveBeenCalledExactlyOnceWith('#@later');
      expect(onHashChange).toHaveBeenCalledExactlyOnceWith('#@later');
      expect(location.href).toBe(previousUrl);
    } finally {
      vi.useRealTimers();
      window.removeEventListener('hashchange', navigationController.onHashChangeEvent);
      navigationApi.removeEventListener('navigate', onNavigate);
      history.replaceState(previousState, '', previousUrl);
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it('pops only one navigation item for a normal fragment traversal', async() => {
    const previousUrl = location.href;
    const previousState = history.state;
    const originalController = appNavigationController as any;
    window.removeEventListener('hashchange', originalController.onHashChangeEvent);
    const navigationApi = {
      currentEntry: {index: 2},
      navigate: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    };
    vi.stubGlobal('navigation', navigationApi);
    vi.resetModules();
    const {default: controller} = await import('@components/appNavigationController');
    const lowerItem: NavigationItem = {type: 'chat', onPop: vi.fn(), noBlurOnPop: true};
    const upperItem: NavigationItem = {type: 'popup', onPop: vi.fn(), noBlurOnPop: true};
    (controller as any).navigations = [lowerItem, upperItem];
    (controller as any).currentHash = '#@current';
    (controller as any).overriddenHash = '#@override';
    vi.spyOn(controller as any, 'modifyHistoryFromEvent').mockImplementation(() => {});

    const event = {
      destination: {
        index: 1,
        url: 'https://web.teagram.io/#@target',
        sameDocument: true,
        getState: () => (controller as any).id
      },
      navigationType: 'traverse',
      intercept: vi.fn()
    } as unknown as NavigationEvent;

    try {
      (controller as any).onNavigate(event);
      history.replaceState(history.state, '', '#@target');
      window.dispatchEvent(new HashChangeEvent('hashchange'));

      expect(upperItem.onPop).toHaveBeenCalledOnce();
      expect(lowerItem.onPop).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('hashchange', (controller as any).onHashChangeEvent);
      navigationApi.removeEventListener('navigate', (controller as any).onNavigate);
      history.replaceState(previousState, '', previousUrl);
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it('pops one dialog when Back traverses with a retained v1 fragment', async() => {
    const previousUrl = location.href;
    const previousState = history.state;
    const originalController = appNavigationController as any;
    window.removeEventListener('hashchange', originalController.onHashChangeEvent);
    const navigationApi = {
      currentEntry: {index: 2},
      navigate: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    };
    vi.stubGlobal('navigation', navigationApi);
    vi.resetModules();
    const {default: controller} = await import('@components/appNavigationController');
    const lowerItem: NavigationItem = {type: 'chat', onPop: vi.fn(), noBlurOnPop: true};
    const dialog: NavigationItem = {type: 'popup', onPop: vi.fn(), noBlurOnPop: true};
    (controller as any).navigations = [lowerItem, dialog];
    (controller as any).currentHash = '#~RfailedFragment';
    (controller as any).overriddenHash = '';
    vi.spyOn(controller as any, 'modifyHistoryFromEvent').mockImplementation(() => {});

    const event = {
      destination: {
        index: 1,
        url: 'https://web.teagram.io/#@previous',
        sameDocument: true,
        getState: () => (controller as any).id
      },
      navigationType: 'traverse',
      intercept: vi.fn()
    } as unknown as NavigationEvent;

    try {
      (controller as any).onNavigate(event);

      expect(dialog.onPop).toHaveBeenCalledOnce();
      expect(lowerItem.onPop).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('hashchange', (controller as any).onHashChangeEvent);
      navigationApi.removeEventListener('navigate', (controller as any).onNavigate);
      history.replaceState(previousState, '', previousUrl);
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it('does not log hashes in popstate diagnostics', () => {
    const secretCode = '#~RsecretInvitePayload';
    const log = Object.assign(vi.fn(), {warn: vi.fn()});
    const controller: any = Object.assign(Object.create(AppNavigationController.prototype), {
      debug: true,
      log,
      isPossibleSwipe: false,
      currentHash: '#previous',
      overriddenHash: '',
      id: 1,
      navigations: [],
      onHashChange: vi.fn()
    });

    controller._onPopState(secretCode, 0);

    expect(`${log.mock.calls.flat().join(' ')} ${log.warn.mock.calls.flat().join(' ')}`).not.toContain('#~');
  });
});
