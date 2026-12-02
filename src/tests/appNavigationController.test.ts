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
      history.replaceState(history.state, '', `/?debug=1${invite}`);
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
});
