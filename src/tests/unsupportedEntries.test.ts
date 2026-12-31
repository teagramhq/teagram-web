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
import {toastNew} from '@components/toast';
import {getWebLanguages} from '@lib/languageScreen';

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

  // * the links to the rows of the issue's table, written out: one the processor forgets fails here
  test.each([
    ['Profile: birthday, personal channel', 'edit?highlight=EditProfile.AddBirthdayRow'],
    ['Profile: birthday, personal channel', 'edit?highlight=EditProfile.PersonalChannel.Add'],
    ['Profile: birthday, personal channel', 'edit?highlight=EditProfile.PersonalChannel.Label'],
    ['Profile: birthday, personal channel', 'edit?highlight=EditProfile.PersonalChannel.PickerTitle'],
    ['Profile: birthday, personal channel', 'edit?highlight=EditProfile.PersonalChannel.Remove'],
    ['Notifications: contact joined, reactions', 'notifications/new-contacts'],
    ['Notifications: contact joined, reactions', 'notifications?highlight=ContactJoined'],
    ['Notifications: contact joined, reactions', 'notifications?highlight=NotificationsOther'],
    ['Notifications: contact joined, reactions', 'notifications?highlight=Reactions'],
    ['Notifications: contact joined, reactions', 'notifications?highlight=ReactionsNotifyContacts'],
    ['Notifications: contact joined, reactions', 'notifications?highlight=ReactionsNotifyEveryone'],
    ['Notifications: contact joined, reactions', 'notifications?highlight=ReactionsNotifyFrom'],
    ['Notifications: contact joined, reactions', 'notifications?highlight=ReactionsNotifyMessages'],
    ['Notifications: contact joined, reactions', 'notifications?highlight=ReactionsNotifyStories'],
    ['Privacy: who sees and reaches the account', 'privacy/phone-number'],
    ['Privacy: who sees and reaches the account', 'privacy/phone-number/always'],
    ['Privacy: who sees and reaches the account', 'privacy/phone-number/never'],
    ['Privacy: who sees and reaches the account', 'privacy/profile-photos'],
    ['Privacy: who sees and reaches the account', 'privacy/profile-photos/always'],
    ['Privacy: who sees and reaches the account', 'privacy/profile-photos/never'],
    ['Privacy: who sees and reaches the account', 'privacy/bio'],
    ['Privacy: who sees and reaches the account', 'privacy/bio/always'],
    ['Privacy: who sees and reaches the account', 'privacy/bio/never'],
    ['Privacy: who sees and reaches the account', 'privacy/calls'],
    ['Privacy: who sees and reaches the account', 'privacy/calls/always'],
    ['Privacy: who sees and reaches the account', 'privacy/calls/never'],
    ['Privacy: who sees and reaches the account', 'privacy/calls/p2p'],
    ['Privacy: who sees and reaches the account', 'privacy/calls/p2p/always'],
    ['Privacy: who sees and reaches the account', 'privacy/calls/p2p/never'],
    ['Privacy: who sees and reaches the account', 'privacy/forwards'],
    ['Privacy: who sees and reaches the account', 'privacy/forwards/always'],
    ['Privacy: who sees and reaches the account', 'privacy/forwards/never'],
    ['Privacy: who sees and reaches the account', 'privacy/invites'],
    ['Privacy: who sees and reaches the account', 'privacy/invites/always'],
    ['Privacy: who sees and reaches the account', 'privacy/invites/never'],
    ['Privacy: who sees and reaches the account', 'privacy/birthday'],
    ['Privacy: who sees and reaches the account', 'privacy/birthday/always'],
    ['Privacy: who sees and reaches the account', 'privacy/birthday/never'],
    ['Privacy: who sees and reaches the account', 'privacy?highlight=PrivacyPhoneTitle'],
    ['Privacy: who sees and reaches the account', 'privacy?highlight=PrivacyProfilePhotoTitle'],
    ['Privacy: who sees and reaches the account', 'privacy?highlight=Privacy.BioRow'],
    ['Privacy: who sees and reaches the account', 'privacy?highlight=WhoCanCallMe'],
    ['Privacy: who sees and reaches the account', 'privacy?highlight=FilterChats'],
    ['Privacy: who sees and reaches the account', 'privacy?highlight=WhoCanAddMe'],
    ['Privacy: who sees and reaches the account', 'privacy?highlight=Privacy.BirthdayRow'],
    ['Privacy: who sees and reaches the account', 'privacy?highlight=Privacy.GiftsRow'],
    ['Privacy: who sees and reaches the account', 'privacy?highlight=Privacy.SavedMusicRow'],
    ['Privacy: voice messages, who can send me messages', 'privacy/voice'],
    ['Privacy: voice messages, who can send me messages', 'privacy/voice/always'],
    ['Privacy: voice messages, who can send me messages', 'privacy/voice/never'],
    ['Privacy: voice messages, who can send me messages', 'privacy/messages'],
    ['Privacy: voice messages, who can send me messages', 'privacy/messages/set-price'],
    ['Privacy: voice messages, who can send me messages', 'privacy/messages/remove-fee'],
    ['Privacy: hide read time', 'privacy/last-seen/hide-read-time'],
    ['Privacy: hide read time', 'privacy/last-seen?highlight=HideReadTime'],
    ['Privacy: auto-delete messages', 'privacy?highlight=AutoDeleteMessages'],
    ['Privacy: cloud drafts, payment info', 'privacy/data-settings/delete-cloud-drafts'],
    ['Privacy: cloud drafts, payment info', 'privacy/data-settings/clear-payment-info'],
    ['Privacy: cloud drafts, payment info', 'privacy?highlight=PrivacyDeleteCloudDrafts'],
    ['Privacy: cloud drafts, payment info', 'privacy?highlight=PrivacyPayments'],
    ['Privacy: cloud drafts, payment info', 'privacy?highlight=PrivacyPaymentsClear'],
    ['Privacy: cloud drafts, payment info', 'privacy?highlight=PrivacyClearPayment'],
    ['Privacy: cloud drafts, payment info', 'privacy?highlight=PrivacyClearShipping'],
    ['General: chat wallpaper', 'appearance/wallpapers/choose-photo'],
    ['General: chat wallpaper', 'appearance/wallpapers?highlight=ChatBackground.UploadWallpaper'],
    ['General: chat wallpaper', 'appearance/wallpapers?highlight=ChatBackground.Blur'],
    ['Stickers: quick reaction', 'appearance/stickers-and-emoji/emoji/quick-reaction'],
    ['Stickers: quick reaction', 'appearance/stickers-and-emoji?highlight=DoubleTapSetting'],
    ['Folders: show folder tags', 'folders/show-tags'],
    ['Folders: show folder tags', 'folders?highlight=FolderShowTags'],
    ['Premium', 'premium'],
    ['Premium: Business', 'devices?highlight=ChatAutomation.Session'],
    ['Premium: Business', 'edit?highlight=TelegramBusiness'],
    ['Premium: Business', 'edit?highlight=BusinessHours'],
    ['Premium: Business', 'edit?highlight=BusinessHoursProfileFullOpen'],
    ['Premium: Business', 'edit?highlight=BusinessLocation'],
    ['Premium: Business', 'edit?highlight=ChatAutomation.Title'],
    ['Premium: Business', 'edit?highlight=ChatAutomation.Off'],
    ['Premium: Business', 'edit?highlight=ChatAutomation.ProfileLabel'],
    ['Premium: Business', 'edit?highlight=ChatAutomation.LoadFailed'],
    ['Premium: Send a Gift', 'send-gift'],
    ['Premium: Send a Gift', 'send-gift/self']
  ])('%s: tg://settings/%s', async(_, link) => {
    const [path, highlight] = link.split('?highlight=');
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

  test.each([
    ['language', {}],
    ['devices', undefined]
  ])('tg://settings/%s that fails to open says the link is not supported', async(path, appConfig) => {
    vi.mocked(toastNew).mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(openSettingsDeepLink).mockRejectedValueOnce(new Error('chunk unavailable'));
    await useServer(appConfig ?? {}, () => mocks.anchors.settings({pathnameParams: [path], uriParams: {}}));
    await vi.waitFor(() => expect(toastNew).toHaveBeenCalledWith({langPackKey: 'Link.NotSupported'}));
  });

  // * the tab switches accounts while the link waits for what its screen needs
  test.each([
    ['its requests are dropped', (opened: any) => opened.reject({type: 'MIDDLEWARE'}), () => setCurrentAccount(2)],
    ['the screen is not found', (opened: any) => opened.resolve(false), () => setAccountSwitchingTo(2)]
  ])('tg://settings/devices says nothing to the next account: %s', async(_, settle, leave) => {
    vi.mocked(toastNew).mockClear();
    const opened = deferredPromise<boolean>();
    vi.mocked(openSettingsDeepLink).mockClear().mockReturnValueOnce(opened);
    const done = mocks.anchors.settings({pathnameParams: ['devices'], uriParams: {}});
    await vi.waitFor(() => expect(openSettingsDeepLink).toHaveBeenCalled());

    leave();
    settle(opened);
    await done;

    setAccountSwitchingTo(undefined);
    setCurrentAccount(1);
    expect(toastNew).not.toHaveBeenCalled();
  });

  // * nothing to tell the next account, but a fault is not to vanish
  test('tg://settings/devices keeps the trace of a failure that lands after a switch of account', async() => {
    vi.mocked(toastNew).mockClear();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const opened = deferredPromise<boolean>();
    vi.mocked(openSettingsDeepLink).mockClear().mockReturnValueOnce(opened);
    const done = mocks.anchors.settings({pathnameParams: ['devices'], uriParams: {}});
    await vi.waitFor(() => expect(openSettingsDeepLink).toHaveBeenCalled());

    const failure = new Error('boom');
    setCurrentAccount(2);
    opened.reject(failure);
    await done;

    setCurrentAccount(1);
    expect(logged).toHaveBeenCalledWith('settings link failed', 'devices', failure);
    expect(toastNew).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  test('tg://settings/devices opens nothing once the tab has left the account', async() => {
    vi.mocked(openSettingsDeepLink).mockClear();
    const done = mocks.anchors.settings({pathnameParams: ['devices'], uriParams: {}});
    setCurrentAccount(2);
    await done;

    setCurrentAccount(1);
    expect(openSettingsDeepLink).not.toHaveBeenCalled();
  });

  // * a rejection can carry no value
  test('a language list refused with nothing passes the refusal on', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const previous = rootScope.managers;
    rootScope.managers = {apiManager: {invokeApiCacheable: () => Promise.reject(), clearCache: async() => {}}} as any;
    const languages = getWebLanguages();
    rootScope.managers = previous;
    await expect(languages).rejects.toBeUndefined();
  });

  test('tg://settings/language opens the screen when the app config is refused with nothing', async() => {
    vi.mocked(openSettingsDeepLink).mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const previous = rootScope.managers;
    rootScope.managers = {apiManager: {getAppConfig: () => Promise.reject(), invokeApiCacheable: async(): Promise<unknown[]> => [], clearCache: async() => {}}} as any;
    await mocks.anchors.settings({pathnameParams: ['language'], uriParams: {}});
    rootScope.managers = previous;
    await vi.waitFor(() => expect(openSettingsDeepLink).toHaveBeenCalledWith('language', undefined, expect.anything()));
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
    ['settings', 'language/do-not-translate']
  ])('tg://%s/%s', async(name, link) => {
    const [path, highlight] = link.split('?highlight=');
    const args = {pathnameParams: path.split('/'), uriParams: {highlight}};
    await Promise.resolve(mocks.anchors[name](args)).catch((): void => undefined);
    expectUnavailable();
  });
});
