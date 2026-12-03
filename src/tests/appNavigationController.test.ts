import {afterEach, describe, expect, it, vi} from 'vitest';
import appNavigationController, {AppNavigationController, NavigationItem} from '@components/appNavigationController';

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
      expect(onHashChange).toHaveBeenCalledOnce();
    } finally {
      controller.onHashChange = originalOnHashChange;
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
