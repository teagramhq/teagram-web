import '@helpers/peerIdPolyfill';
import {createComponent, render} from 'solid-js/web';
import ChatTopbar from '@components/chat/topbar';
import ChatContextMenu from '@components/chat/contextMenu';
import {ChatType} from '@components/chat/chatType';
import {SuggestBirthdayBubble} from '@components/chat/bubbles/suggestBirthday';
import createStickersContextMenu from '@helpers/dom/createStickersContextMenu';
import internalLinkProcessor from '@lib/internalLinkProcessor';
import {INTERNAL_LINK_TYPE} from '@lib/internalLink';
import rootScope from '@lib/rootScope';
import SendMenu from '@components/chat/sendContextMenu';
import DialogsSelection from '@components/dialogsSelection';
import {AppPeersManager} from '@appManagers/appPeersManager';
import showGiftLinkPopup from '@components/popups/giftLink';
import {setAccountSwitchingTo, setCurrentAccount} from '@lib/accounts/getCurrentAccount';
import deferredPromise from '@helpers/cancellablePromise';
import {openSettingsDeepLink} from '@lib/settingsSearch/navigate';
import removedSettingsLinks from '../scripts/in/removed-settings-links.json';

// * the entries the server cannot serve are not built at all

const featureUnavailable = vi.hoisted(() => vi.fn());
const mocks = vi.hoisted(() => ({
  anchors: {} as Record<string, (args: any) => any>,
  contextMenu: undefined as any,
  reactionPickers: vi.fn()
}));

vi.mock('@components/toast', () => ({toast: vi.fn(), toastNew: vi.fn(), hideToast: vi.fn()}));
vi.mock('@components/featureUnavailableToast', () => ({default: featureUnavailable}));
vi.mock('@components/buttonMenu', () => ({default: async() => document.createElement('div'), ButtonMenuSync: () => document.createElement('div')}));
vi.mock('@components/chat/reactionsMenu', () => ({
  REACTION_CONTAINER_SIZE: 36,
  ChatReactionsMenu: class {
    widthContainer = document.createElement('div');
    constructor() {
      mocks.reactionPickers();
    }
    async init() {}
  }
}));
vi.mock('@helpers/dom/createContextMenu', () => ({
  default: (options: any) => {
    mocks.contextMenu = options;
    return {destroy: (): void => undefined};
  }
}));
vi.mock('@helpers/addAnchorListener', () => ({
  default: (options: {name: string, callback: (args: any) => any}) => mocks.anchors[options.name] = options.callback,
  listenForMaskedAnchorAuxClicks: (): void => undefined
}));
vi.mock('@components/sidebarLeft', () => ({default: {}}));
vi.mock('@lib/settingsSearch/navigate', () => ({openSettingsDeepLink: vi.fn(async() => true)}));
vi.mock('@components/sidebarRight', () => ({default: {}}));
vi.mock('@components/lottieAnimation', () => ({default: (): null => null}));
vi.mock('@lib/solidjs/hotReloadGuard', () => ({useHotReloadGuard: () => ({})}));

// * jsdom has no media queries, and one is asked as the header's imports load
vi.mock('@environment/standalone', () => ({default: false}));
vi.mock('@lib/appImManager', () => ({AppImManager: class {}, APP_TABS: {}, default: {}}));
// * the real one starts the workers as it is imported
vi.mock('@lib/apiManagerProxy', () => ({default: {}}));

const headerMenu = () => {
  const topbar = Object.assign(Object.create(ChatTopbar.prototype), {
    chat: {canManageAutoDelete: vi.fn()},
    listenerSetter: {add: () => () => {}},
    menuButtons: [],
    attachClickEvent: vi.fn(),
    // * instance fields the menu binds as it is built
    onCallClick: vi.fn(),
    verifyCallButton: vi.fn(),
    verifyVideoChatButton: vi.fn(),
    verifyRtmpButton: vi.fn(),
    onJoinGroupCallClick: vi.fn(),
    onToggleFeeClick: vi.fn()
  });
  topbar.constructUtils();
  return topbar.menuButtons.map((button: any) => button.text ?? button.options?.text);
};

describe('the chat header menu', () => {
  test.each([
    'DisableSharing',
    'Chat.Menu.SendGift',
    'ReportChat',
    'PeerInfo.Action.LiveStream',
    'PeerInfo.Action.VoiceChat',
    'BoostChannel',
    'BoostGroup'
  ])('has no %s', (text) => {
    expect(headerMenu()).not.toContain(text);
  });

  test('keeps mute, block, clearing and deleting', () => {
    expect(headerMenu()).toEqual(expect.arrayContaining([
      'ChatList.Context.Mute',
      'BlockUser',
      'ClearHistory',
      'Delete'
    ]));
  });
});

test('the send menu offers no scheduling, only Send Without Sound and removing an effect', () => {
  const buttons = (SendMenu.prototype as any).createButtons.call({options: {}});
  expect(buttons.map((button: any) => button.text)).toEqual(['Chat.Send.WithoutSound', 'Effect.Remove']);
});

test('a selection of chats cannot be archived', () => {
  const items = (DialogsSelection.prototype as any).getMenuItems.call({});
  expect(items.map((item: any) => item.action)).not.toContain('archive');
});

describe('pinning', () => {
  const manager = Object.assign(new AppPeersManager(), {
    appChatsManager: {hasRights: (chatId: ChatId) => +chatId === 10}
  } as any);

  test('is not offered in a private chat or Saved Messages', () => {
    expect(manager.canPinMessage((5 as UserId).toPeerId(false))).toBe(false);
  });

  test('is still offered in a group or channel to those who may', () => {
    expect(manager.canPinMessage((10 as ChatId).toPeerId(true))).toBe(true);
    expect(manager.canPinMessage((11 as ChatId).toPeerId(true))).toBe(false);
  });
});

describe('the message menu', () => {
  const self = (1 as UserId).toPeerId(false);
  const friend = (2 as UserId).toPeerId(false);

  const buildMenu = async(peerId: PeerId, reactions?: {pFlags: {reactions_as_tags?: true}, results: []}) => {
    rootScope.myId = self;
    mocks.reactionPickers.mockClear();
    const message = {_: 'message', mid: 7, peerId, pFlags: {}, reactions};
    const menu = Object.assign(Object.create(ChatContextMenu.prototype), {
      message,
      chat: {type: ChatType.Chat, selection: {isSelecting: false}},
      middleware: {get: () => () => true},
      managers: {appMessagesManager: {getGroupsFirstMessage: async() => message}},
      cleanup: (): void => undefined,
      setButtons(this: any) {
        this.buttons = [];
      },
      filterButtons: async() => [{}]
    });
    await menu.init();
    return mocks.reactionPickers.mock.calls.length;
  };

  test('has no tags in Saved Messages', async() => {
    expect(await buildMenu(self)).toBe(0);
    expect(await buildMenu(self, {pFlags: {reactions_as_tags: true}, results: []})).toBe(0);
  });

  test('keeps the reaction picker for a Saved Messages message with ordinary reactions', async() => {
    expect(await buildMenu(self, {pFlags: {}, results: []})).toBe(1);
  });

  test('keeps the reaction picker in other chats', async() => {
    expect(await buildMenu(friend)).toBe(1);
  });
});

test('the sticker menu offers no scheduling', () => {
  createStickersContextMenu({listenTo: document.createElement('div'), chatInput: {chat: {peerId: 2}} as any});
  const texts = mocks.contextMenu.buttons.map((button: any) => button.text);
  expect(texts).toContain('Chat.Send.WithoutSound');
  expect(texts).not.toContain('Chat.Send.ScheduledMessage');
});

test('the sticker menu offers no favourites and nothing to take off Recent', () => {
  createStickersContextMenu({listenTo: document.createElement('div'), chatInput: {chat: {peerId: 2}} as any, verifyRecent: () => true});
  const texts = mocks.contextMenu.buttons.map((button: any) => button.text);
  expect(texts).toContain('Context.ViewStickerSet');
  for(const text of ['AddToFavorites', 'DeleteFromFavorites', 'DeleteFromRecent']) {
    expect(texts).not.toContain(text);
  }
});

test.each([
  ['an unsaved', [], 'SaveToGIFs', false],
  ['a saved', [{id: '5'}], 'Message.Context.RemoveGif', true]
])('the GIF menu of %s GIF offers its action, which the server is asked for', async(_, saved, text, unsave) => {
  const saveGif = vi.fn();
  const previous = rootScope.managers;
  rootScope.managers = {
    appDocsManager: {getDoc: async(id: string) => ({id})},
    appGifsManager: {saveGif},
    acknowledged: {appGifsManager: {getGifs: async() => ({cached: true, result: Promise.resolve(saved)})}}
  } as any;
  createStickersContextMenu({listenTo: document.createElement('div'), chatInput: {chat: {peerId: 2}} as any, isGif: true});
  const gif = document.createElement('div');
  gif.classList.add('gif');
  gif.dataset.docId = '5';
  mocks.contextMenu.findElement({target: gif});
  await mocks.contextMenu.onOpen();

  const actions = [];
  for(const button of mocks.contextMenu.buttons) {
    if(['SaveToGIFs', 'Message.Context.RemoveGif'].includes(button.text) && await button.verify()) {
      actions.push(button);
    }
  }
  expect(actions.map((button) => button.text)).toEqual([text]);

  actions[0].onClick();
  expect(saveGif).toHaveBeenCalledWith('5', unsave);
  rootScope.managers = previous;
});

test('a birthday suggestion is not answered: its button says the server does not have the feature', () => {
  featureUnavailable.mockClear();
  const container = document.createElement('div');
  document.body.append(container);
  const dispose = render(() => createComponent(SuggestBirthdayBubble, {birthday: {_: 'birthday', day: 1, month: 2}, title: document.createElement('div'), outgoing: false}), container);

  container.querySelector<HTMLElement>('.bubble-service-button').click();

  expect(featureUnavailable).toHaveBeenCalled();
  dispose();
  container.remove();
});

describe('a link to something the server does not have says so, and asks the server nothing', () => {
  const asked = vi.fn();
  const manager = (name: string): any => new Proxy({}, {get: (_, method: string) => () => {
    asked(`${name}.${method}`);
    return Promise.resolve({});
  }});

  let managers: typeof rootScope.managers;
  afterAll(() => {
    rootScope.managers = managers;
  });

  beforeAll(() => {
    // * the Language links ask for the app config before they answer
    managers = rootScope.managers;
    rootScope.managers = {apiManager: {getAppConfig: async() => ({}), invokeApiCacheable: async(): Promise<unknown[]> => []}} as any;
    internalLinkProcessor.construct({apiManager: {getConfig: async() => ({})}} as any);
    (internalLinkProcessor as any).managers = new Proxy({}, {get: (_, name: string) => manager(name)});
  });

  beforeEach(() => {
    featureUnavailable.mockClear();
    asked.mockClear();
  });

  const expectUnavailable = () => {
    expect(featureUnavailable).toHaveBeenCalled();
    expect(asked).not.toHaveBeenCalled();
  };

  test.each([
    'GIFT_CODE',
    'BOOST',
    'VOICE_CHAT',
    'CONFERENCE_CALL',
    'ADD_LIST',
    'UNIQUE_STAR_GIFT',
    'STAR_GIFT_COLLECTION',
    'STORY_ALBUM'
  ] as const)('%s', async(type) => {
    const link = {_: INTERNAL_LINK_TYPE[type], domain: 'somewhere', slug: 'abcdefghijklmnop', id: '1'};
    await Promise.resolve(internalLinkProcessor.processInternalLink(link as any)).catch((): void => undefined);
    expectUnavailable();
  });

  // * the links copied from the search before these rows were removed
  test.each([
    ['notifications', 'ReactionsNotifyMessages'],
    ['privacy/last-seen', 'HideReadTime'],
    ['edit', 'BusinessHours']
  ])('tg://settings/%s?highlight=%s', async(path, highlight) => {
    await Promise.resolve(mocks.anchors.settings({pathnameParams: path.split('/'), uriParams: {highlight}})).catch((): void => undefined);
    expectUnavailable();
  });

  // * an old gift code message and a giveaway's prize open this one
  test('a gift code', async() => {
    const previous = rootScope.managers;
    rootScope.managers = new Proxy({}, {get: (_, name: string) => manager(name)}) as any;
    await Promise.resolve(showGiftLinkPopup('abcdefghijklmnop')).catch((): void => undefined);
    rootScope.managers = previous;
    expectUnavailable();
  });

  // * the app config can still be on its way when a link arrives, so it is the one asked
  const useServer = async(appConfig: object, run: () => unknown) => {
    const previous = rootScope.managers;
    rootScope.managers = {apiManager: {getAppConfig: async() => appConfig, invokeApiCacheable: async() => [{lang_code: 'en'}], clearCache: async() => {}}} as any;
    await run();
    rootScope.managers = previous;
  };

  const manual = {translations_manual_enabled: 'enabled'};
  const whole = {...manual, translations_auto_enabled: 'enabled'};
  const auto = {translations_auto_enabled: 'enabled'};

  test.each([
    ['language/show-button', undefined, {}],
    ['language/do-not-translate', undefined, {}],
    ['language/translate-chats', undefined, manual],
    ['language', 'TranslateMessages', {}],
    ['language', 'ShowTranslateButton', {}],
    ['language', 'DoNotTranslate', {}],
    ['language', 'ShowTranslateChatButton', {}],
    ['language', 'ShowTranslateChatButton', manual],
    ['language/show-button', undefined, auto]
  ])('tg://settings/%s (highlight: %s) opens nothing on a server with %o', async(path, highlight, appConfig) => {
    vi.mocked(openSettingsDeepLink).mockClear();
    await useServer(appConfig, () => mocks.anchors.settings({pathnameParams: path.split('/'), uriParams: {highlight}}));
    expectUnavailable();
    expect(openSettingsDeepLink).not.toHaveBeenCalled();
  });

  test.each([
    ['language/show-button', undefined, manual],
    ['language/do-not-translate', undefined, manual],
    ['language/translate-chats', undefined, whole],
    ['language', 'ShowTranslateChatButton', whole],
    ['language/translate-chats', undefined, auto],
    ['language/do-not-translate', undefined, auto],
    ['language', 'TranslateMessages', auto],
    ['language', undefined, {}]
  ])('tg://settings/%s (highlight: %s) opens on a server with %o, known only once its config is in', async(path, highlight, appConfig) => {
    vi.mocked(openSettingsDeepLink).mockClear();
    await useServer(appConfig, () => mocks.anchors.settings({pathnameParams: path.split('/'), uriParams: {highlight}}));
    expect(featureUnavailable).not.toHaveBeenCalled();
    expect(openSettingsDeepLink).toHaveBeenCalledWith(path, highlight, expect.anything());
  });

  // * no config is kept yet and the request fails: the screen reports that and offers a retry
  test.each([
    ['language/show-button'],
    ['language/translate-chats'],
    ['language/do-not-translate'],
    ['language']
  ])('tg://settings/%s opens the screen while it is unknown whether the server translates', async(path) => {
    vi.mocked(openSettingsDeepLink).mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const previous = rootScope.managers;
    rootScope.managers = {apiManager: {getAppConfig: () => Promise.reject({type: 'INTERNAL'}), invokeApiCacheable: async(): Promise<unknown[]> => [], clearCache: async() => {}}} as any;
    await mocks.anchors.settings({pathnameParams: path.split('/'), uriParams: {}});
    rootScope.managers = previous;
    expect(featureUnavailable).not.toHaveBeenCalled();
    expect(openSettingsDeepLink).toHaveBeenCalledWith(path, undefined, expect.anything());
  });

  // * the account the link was opened on is gone before the server answers
  test.each([
    ['the request is dropped', (answer: any) => answer.reject({type: 'MIDDLEWARE'}), () => setCurrentAccount(2)],
    ['the answer still arrives', (answer: any) => answer.resolve([]), () => setAccountSwitchingTo(2)]
  ])('tg://settings/language does nothing after a switch of account: %s', async(_, settle, leave) => {
    const previous = rootScope.managers;
    vi.mocked(openSettingsDeepLink).mockClear();
    const answer = deferredPromise<unknown[]>();
    rootScope.managers = {apiManager: {getAppConfig: async() => ({}), invokeApiCacheable: () => answer, clearCache: async() => {}}} as any;
    const opened = mocks.anchors.settings({pathnameParams: ['language'], uriParams: {}});
    await new Promise((resolve) => setTimeout(resolve, 0));

    leave();
    settle(answer);
    await opened;

    setAccountSwitchingTo(undefined);
    setCurrentAccount(1);
    rootScope.managers = previous;
    expect(featureUnavailable).not.toHaveBeenCalled();
    expect(openSettingsDeepLink).not.toHaveBeenCalled();
  });

  // * the config is what a link waits for first: nothing is asked of the account shown after it
  test.each([
    ['the request is dropped', (config: any) => config.reject({type: 'MIDDLEWARE'}), () => setCurrentAccount(2)],
    ['the answer still arrives', (config: any) => config.resolve({}), () => setAccountSwitchingTo(2)]
  ])('tg://settings/language asks for no languages after a switch of account before the config: %s', async(_, settle, leave) => {
    vi.mocked(openSettingsDeepLink).mockClear();
    const previous = rootScope.managers;
    const config = deferredPromise<object>();
    const invokeApiCacheable = vi.fn(async(): Promise<unknown[]> => []);
    rootScope.managers = {apiManager: {getAppConfig: () => config, invokeApiCacheable, clearCache: async() => {}}} as any;
    const opened = mocks.anchors.settings({pathnameParams: ['language'], uriParams: {}});

    leave();
    settle(config);
    await opened;

    setAccountSwitchingTo(undefined);
    setCurrentAccount(1);
    rootScope.managers = previous;
    expect(invokeApiCacheable).not.toHaveBeenCalled();
    expect(featureUnavailable).not.toHaveBeenCalled();
    expect(openSettingsDeepLink).not.toHaveBeenCalled();
  });

  test.each([
    ['new', 'contact'],
    ['contacts', 'new'],
    ['settings', 'edit/birthday'],
    ['settings', 'edit/channel'],
    ['settings', 'my-profile/posts/all-stories'],
    ['settings', 'my-profile/archived-posts'],
    ['settings', 'language/show-button'],
    ['settings', 'language/translate-chats'],
    ['settings', 'language/do-not-translate'],
    ...removedSettingsLinks.map((path) => ['settings', path])
  ])('tg://%s/%s', async(name, link) => {
    const [path, highlight] = link.split('?highlight=');
    const args = {pathnameParams: path.split('/'), uriParams: {highlight}};
    await Promise.resolve(mocks.anchors[name](args)).catch((): void => undefined);
    expectUnavailable();
  });
});
