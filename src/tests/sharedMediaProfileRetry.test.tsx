import {createRoot} from 'solid-js';
import {afterEach, describe, expect, it, vi} from 'vitest';
import '@helpers/peerIdPolyfill';
import SharedMedia from '@components/sidebarRight/tabs/sharedMedia';

const mocks = vi.hoisted(() => ({
  tab: undefined as any,
  profileRenderCount: 0,
  canEdit: vi.fn(),
  menu: [] as {text?: string}[]
}));

vi.mock('@environment/webpSupport', () => ({default: false}));
vi.mock('@environment/standalone', () => ({default: false}));
vi.mock('@components/sidebarRight', () => ({default: {}}));
vi.mock('@lib/apiManagerProxy', () => ({default: {}, apiManagerProxy: {}}));
vi.mock('@lib/rootScope', () => ({default: {myId: 1, addEventListener: vi.fn()}}));
vi.mock('@hooks/usePeerTranslation', () => ({default: vi.fn()}));
vi.mock('@stores/premium', () => ({default: vi.fn()}));
vi.mock('@components/slider', () => ({
  default: class SidebarSlider {},
  SliderSuperTab: class SliderSuperTab {
    public init(..._args: any[]) {}
    public async open() {}
  }
}));
vi.mock('@lib/solidjs/hotReloadGuardProvider', () => ({default: (props: {children: unknown}) => props.children}));
vi.mock('@components/solidJsTabs/promiseCollector', () => ({PromiseCollector: {createHelper: () => ({onCollect: vi.fn(), await: async() => {}})}}));
vi.mock('@components/solidJsTabs/superTabProvider', () => ({
  useSuperTab: () => [mocks.tab],
  SuperTabProvider: (props: {children: unknown}) => props.children
}));
vi.mock('@lib/solidjs/hotReloadGuard', () => ({
  useHotReloadGuard: () => ({
    HotReloadGuard: () => {
      mocks.profileRenderCount++;
      const profile = document.createElement('div');
      profile.classList.add('profile-container');
      return profile;
    },
    apiManagerProxy: {},
    appImManager: {}
  })
}));
vi.mock('@components/appSearchSuper', () => ({
  default: class AppSearchSuper {
    public container = document.createElement('div');
    public nav = document.createElement('div');
    public navScrollableContainer = document.createElement('div');
    public mediaTabs: any[] = [];
    public middleware = {get: () => () => true};
    public stargiftsActions = {};
    public stargiftsStore = {};
    public canViewMembers = async() => false;
    public cleanupHTML() {}
  },
  isCounterDrivenMediaTab: () => false
}));
vi.mock('@components/sharedMediaFilters', () => ({
  getSharedMediaFilters: () => ({photos: true, videos: true}),
  getSharedMediaInputFilter: (): undefined => undefined
}));
vi.mock('@components/transition', () => ({
  default: () => Object.assign(() => {}, {prevId: () => 0})
}));
vi.mock('@components/solidJsTabs/tabs', () => ({
  AppEditBotTab: class {},
  AppEditChatTab: class {},
  AppEditContactTab: class {},
  AppEditTopicTab: class {}
}));
vi.mock('@components/button', () => ({default: () => document.createElement('button')}));
vi.mock('@components/buttonIcon', () => ({default: () => document.createElement('button')}));
vi.mock('@lib/langPack', () => ({
  default: {
    format: (key: string) => key,
    IntlElement: class {
      public element = document.createElement('span');
      public compareAndUpdate() {}
    }
  },
  i18n: (key: string) => document.createTextNode(key)
}));
vi.mock('@components/buttonCorner', () => ({default: () => document.createElement('button')}));
vi.mock('@helpers/dom/clickEvent', () => ({attachClickEvent: vi.fn()}));
vi.mock('@appManagers/utils/messages/getMessageThreadId', () => ({default: (): undefined => undefined}));
vi.mock('@helpers/liteMode', () => ({default: {isAvailable: () => false}}));
vi.mock('@components/addChatUsers', () => ({default: vi.fn()}));
vi.mock('@appManagers/utils/peers/getPeerId', () => ({default: () => 1}));
vi.mock('@components/wrappers/peerTitle', () => ({default: () => document.createTextNode('Peer')}));
vi.mock('@components/buttonMenuToggle', () => ({
  default: ({buttons}: {buttons: {text?: string}[]}) => {
    mocks.menu = buttons;
    return document.createElement('div');
  },
  createButtonMenuVisibility: () => () => {}
}));
vi.mock('@stores/appState', () => ({
  appState: {},
  useAppConfig: () => ({}),
  useAppState: () => [{accountContentSettings: {value: {}}, ageVerification: false}],
  useIsFrozen: () => false
}));
vi.mock('@stores/contentSettings', () => ({
  default: () => ({
    sensitiveEnabled: () => false,
    sensitiveCanChange: () => false,
    needAgeVerification: () => false,
    ageVerified: () => false,
    ignoreRestrictionReasons: (): never[] => []
  })
}));
vi.mock('@stores/stars', () => ({default: () => () => 0, hasTonTransactions: () => false}));
vi.mock('@components/solidJsTabs/providedTabs', () => ({providedTabs: {}}));
vi.mock('@components/solidJsTabs', () => ({providedTabs: {}}));
vi.mock('@components/stargifts/profileList', () => ({profileStarGiftsButtonMenu: (): never[] => []}));
vi.mock('@components/stories/profileList', () => ({profileStoriesButtonMenu: () => [{text: 'story-albums-and-archive'}]}));
vi.mock('@helpers/namedPromises', () => ({
  default: async(values: Record<string, unknown>) => Object.fromEntries(await Promise.all(
    Object.entries(values).map(async([key, value]) => [key, await value])
  ))
}));
vi.mock('@lib/appManagers/utils/chats/hasRights', () => ({default: () => false}));
vi.mock('@components/buttonMenuCheckboxFilters', () => ({
  default: () => ({
    checkboxFields: {photos: {checked: true}, videos: {checked: true}},
    toggleFilter: () => {}
  })
}));
vi.mock('@helpers/dom/createContextMenu', () => ({default: vi.fn()}));
vi.mock('@helpers/dom/findUpClassName', () => ({default: (): undefined => undefined}));
vi.mock('@components/toast', () => ({toastNew: vi.fn()}));
vi.mock('@components/sharedMediaProfileTab', () => ({
  canSetMainProfileTabForMediaType: () => false,
  getMediaTypeForProfileTab: (): undefined => undefined,
  getProfileTabForMediaType: (): undefined => undefined
}));

vi.hoisted(() => {
  class TestIntersectionObserver {
    constructor(_callback: IntersectionObserverCallback) {}
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  Object.assign(globalThis, {
    Worker: class Worker {},
    IntersectionObserver: TestIntersectionObserver
  });
  Object.assign(window, {IntersectionObserver: TestIntersectionObserver});
});

describe('shared-media profile preparation', () => {
  let dispose: VoidFunction;

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    document.body.replaceChildren();
    mocks.profileRenderCount = 0;
    vi.clearAllMocks();
  });

  it('does not append a second real profile header when profile fill retries', async() => {
    const scrollable = document.createElement('div') as HTMLDivElement & {onAdditionalScroll?: () => void};
    const container = document.createElement('div');
    const profileError = new Error('profile request failed');
    mocks.canEdit.mockRejectedValueOnce(profileError).mockResolvedValue(false);

    const peerId = 2 as PeerId;
    const tab = {
      peerId,
      threadId: undefined,
      peerChanged: true,
      isFirst: false,
      noProfile: false,
      container,
      closeBtn: document.createElement('button'),
      title: document.createElement('div'),
      header: document.createElement('div'),
      content: document.createElement('div'),
      scrollable,
      listenerSetter: {add: () => () => {}},
      middlewareHelper: {get: () => () => true, onDestroy: vi.fn()},
      managers: {
        appUsersManager: {canEdit: mocks.canEdit},
        appPeersManager: {
          isForum: async() => false,
          isBotforum: async() => false,
          isBroadcast: async() => false,
          isBot: async() => false
        }
      },
      slider: {}
    } as any;
    mocks.tab = tab;

    dispose = createRoot((disposeRoot) => {
      SharedMedia({} as any);
      return disposeRoot;
    });

    const fillProfile = async() => {
      try {
        return await tab._impl.fillProfileElements();
      } catch(error) {
        tab.peerChanged = true;
        throw error;
      }
    };

    await expect(fillProfile()).rejects.toBe(profileError);
    expect(tab.peerChanged).toBe(true);
    expect(mocks.profileRenderCount).toBe(0);
    expect(scrollable.querySelectorAll('.profile-container')).toHaveLength(0);

    await fillProfile();

    expect(mocks.profileRenderCount).toBe(1);
    expect(scrollable.querySelectorAll('.profile-container')).toHaveLength(1);
    expect(mocks.canEdit).toHaveBeenCalledTimes(2);
  });
});

test('the profile\'s menu offers no story albums or archive', () => {
  mocks.tab = {
    peerId: 2 as PeerId,
    container: document.createElement('div'),
    closeBtn: document.createElement('button'),
    title: document.createElement('div'),
    header: document.createElement('div'),
    content: document.createElement('div'),
    scrollable: document.createElement('div'),
    listenerSetter: {add: () => () => {}},
    middlewareHelper: {get: () => () => true, onDestroy: vi.fn()},
    managers: {},
    slider: {}
  };

  createRoot((dispose) => {
    SharedMedia({} as any);
    dispose();
  });

  const texts = mocks.menu.map((button) => button.text);
  expect(texts).toContain('SavedViewAsMessages');
  expect(texts).not.toContain('story-albums-and-archive');
});
