import {createRoot} from 'solid-js';
import {render} from 'solid-js/web';
import {getMiddleware} from '@helpers/middleware';

// The server leaves out a custom emoji it does not have, so everything that draws one is handed
// nothing. Each place has to leave its spot empty.

const mocks = vi.hoisted(() => {
  class Observer {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  class WorkerStub {
    addEventListener() {}
    removeEventListener() {}
    postMessage() {}
  }

  vi.stubGlobal('IntersectionObserver', Observer);
  vi.stubGlobal('ResizeObserver', Observer);
  vi.stubGlobal('Worker', WorkerStub);
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener() {}, removeEventListener() {}}));
  vi.stubGlobal('CSS', {supports: () => false, escape: (value: string) => value});

  return {
    wrapSticker: vi.fn(),
    wrapEmojiPattern: vi.fn(),
    getReaction: vi.fn(),
    rootScope: {
      myId: 1,
      premium: false,
      // * the premium store asks as soon as it is imported
      managers: {rootScope: {getPremium: async() => false}} as any,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      dispatchEventSingle: vi.fn()
    }
  };
});

vi.mock('@lib/rootScope', () => ({default: mocks.rootScope}));
vi.mock('@lib/apiManagerProxy', () => ({default: {getReaction: mocks.getReaction, addEventListener: vi.fn()}}));
vi.mock('@lib/appImManager', () => ({default: {}}));
vi.mock('@components/sidebarLeft', () => ({default: {}}));
vi.mock('@components/sidebarRight', () => ({default: {}}));
vi.mock('@components/wrappers/sticker', () => ({default: mocks.wrapSticker}));
vi.mock('@components/wrappers/emojiPattern', () => ({default: mocks.wrapEmojiPattern}));
vi.mock('@components/wrappers/peerTitle', () => ({default: async() => document.createTextNode('Alice')}));
vi.mock('@components/popups/indexTsx', () => ({default: Object.assign(() => null as any, {CloseButton: () => null as any})}));
vi.mock('@components/popups/stickers', () => ({default: vi.fn()}));
vi.mock('@components/popups/giftLink', () => ({shareGiftLink: vi.fn()}));
vi.mock('@components/premium/premiumOptionsForm', () => ({default: () => null as any}));
vi.mock('@components/sidebarLeft/tabs/inviteLink', () => ({InviteLink: class {}}));
vi.mock('@components/mediaViewer', () => ({onMediaCaptionClick: vi.fn()}));
vi.mock('@hooks/useProfileColors', () => ({
  usePeerProfileAppearance: () => () => ({bgColors: [0xffffff], backgroundEmojiId: '42'})
}));
vi.mock('@hooks/useIsNightTheme', () => ({default: () => () => false}));

// the component asked first, so it has had the answer by the time this has
const answered = async(mock: {mock: {results: {value: unknown}[]}}) => {
  await vi.waitFor(() => expect(mock.mock.results.length).toBeGreaterThan(0));
  await mock.mock.results[0].value;
};
const absent = () => Promise.resolve(undefined as any);

// each case imports its component, which alone can outlast the default limit
describe('a custom emoji the server does not have', {timeout: 90_000}, () => {
  let host: HTMLElement;
  let dispose: () => void;

  const getCustomEmojiDocument = vi.fn(absent);
  const acknowledged = vi.fn(async() => ({cached: true, result: absent()}));

  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(mocks.rootScope.managers, {
      appEmojiManager: {
        getCustomEmojiDocument,
        getEmojiGroups: async() => [{group: {_: 'emojiGroup', title: 'Animals', icon_emoji_id: '42'}}]
      },
      acknowledged: {appEmojiManager: {getCustomEmojiDocument: acknowledged}}
    });
    host = document.body.appendChild(document.createElement('div'));
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    host.remove();
    vi.restoreAllMocks();
  });

  test('leaves an adaptive emoji empty', async() => {
    const {wrapAdaptiveCustomEmoji} = await import('@components/wrappers/customEmojiSimple');
    const {container, loadPromise} = wrapAdaptiveCustomEmoji({docId: '42', size: 24});

    await expect(loadPromise).resolves.toBeUndefined();
    expect(mocks.wrapSticker).not.toHaveBeenCalled();
    expect(container.childElementCount).toBe(0);
  });

  test('draws no emoji pattern', async() => {
    const {default: wrapEmojiPattern} = await vi.importActual<typeof import('@components/wrappers/emojiPattern')>('@components/wrappers/emojiPattern');

    await expect(wrapEmojiPattern({
      docId: '42',
      middleware: getMiddleware().get(),
      positions: [],
      canvasWidth: 10,
      canvasHeight: 10,
      emojiSize: 10
    })).resolves.toBeUndefined();
    expect(mocks.wrapSticker).not.toHaveBeenCalled();
  });

  test('gives a topic icon no plain text', async() => {
    const {wrapTopicIcon} = await import('@components/wrappers/messageActionTextNewUnsafe');

    await expect(wrapTopicIcon({topic: {id: 7, icon_emoji_id: '42'} as any, plain: true})).resolves.toBe('');
  });

  test('leaves a search category without its icon', async() => {
    const {default: EmoticonsSearch} = await import('@components/emoticonsDropdown/search');
    dispose = render(() => <EmoticonsSearch type="emoji" onValue={() => {}} onGroup={() => {}} />, host);

    await vi.waitFor(() => expect(host.querySelectorAll('.emoticons-search-input-category')).toHaveLength(1));
    expect(mocks.wrapSticker).not.toHaveBeenCalled();
  });

  test('draws no pattern behind a profile photo', async() => {
    const context = {
      createRadialGradient: () => ({addColorStop() {}}),
      beginPath() {},
      arc() {},
      fill() {},
      drawImage: vi.fn()
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as any);
    mocks.wrapEmojiPattern.mockImplementation(absent);
    const {default: PeerProfileAvatars} = await import('@components/peerProfileAvatars');
    const middlewareHelper = getMiddleware();

    createRoot((_dispose) => {
      dispose = _dispose;
      (PeerProfileAvatars.prototype as any)._applyAppearance.call({
        middlewareHelper,
        peerId: 5,
        container: host,
        setCollapsed: () => {},
        isCollapsed: () => false
      });
    });
    await answered(mocks.wrapEmojiPattern);

    expect(context.drawImage).not.toHaveBeenCalled();
  });

  test('draws no pattern on a gift backdrop', async() => {
    // * a thenable that answers at once and keeps what the callback throws: Solid would swallow it
    let failure: unknown;
    mocks.wrapEmojiPattern.mockReturnValue({then: (callback: (canvas: undefined) => void) => {
      try {
        callback(undefined);
      } catch(err) {
        failure = err;
      }
    }});
    const {StarGiftBackdrop} = await import('@components/stargifts/stargiftBackdrop');
    const backdrop = {pattern_color: 0, edge_color: 0, center_color: 0} as any;
    // * one object: Solid would build an inline literal anew on every read
    const emoji = {id: '42'} as any;

    dispose = render(() => <StarGiftBackdrop backdrop={backdrop} patternEmoji={emoji} />, host);

    expect(mocks.wrapEmojiPattern).toHaveBeenCalled();
    expect(failure).toBeUndefined();
    expect(host.querySelector('canvas')).toBeNull();
  });

  const showPromo = async(peerId?: PeerId) => {
    const {default: PromoSlide} = await import('@components/premium/promoSlide');
    const data = {
      emojiStatusId: '42',
      peerId,
      type: 'premium',
      isPremiumActive: true,
      middleware: getMiddleware().get(),
      features: [],
      order: [],
      premiumPromo: {period_options: []}
    } as any;
    dispose = render(() => <PromoSlide data={data} onSelectFeature={() => {}} onSelectPeriod={() => {}} onClose={() => {}} />, host);
    await answered(getCustomEmojiDocument);
  };

  test('leaves the premium header without the status', async() => {
    await showPromo();

    expect(getCustomEmojiDocument).toHaveBeenCalledOnce();
    expect(mocks.wrapSticker).not.toHaveBeenCalled();
  });

  test('titles the premium popup of a peer without naming a pack', async() => {
    await showPromo(5 as PeerId);

    await vi.waitFor(() => expect(host.querySelector('.popup-premium-heading-text-container').textContent).toContain('TelegramPremiumPeerTitleEmojiStatusNoPack'));
  });

  test('draws no story reaction', async() => {
    const {renderStoryReaction} = await import('@components/stories/viewer');
    const div = host.appendChild(document.createElement('div'));

    await createRoot((_dispose) => {
      dispose = _dispose;
      return renderStoryReaction({
        reaction: {_: 'reactionCustomEmoji', document_id: '42'},
        uReaction: vi.fn() as any,
        div,
        size: 24,
        textColor: 'primary-text-color',
        play: false
      });
    });

    expect(acknowledged).toHaveBeenCalled();
    expect(mocks.getReaction).not.toHaveBeenCalled();
    expect(mocks.wrapSticker).not.toHaveBeenCalled();
  });
});
