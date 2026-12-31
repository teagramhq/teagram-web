import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import type {ChannelParticipant} from '@layer';
import '@helpers/peerIdPolyfill';

const mocks = vi.hoisted(() => ({
  appConfig: vi.fn(),
  availableReactions: vi.fn(),
  channelParticipants: vi.fn(),
  chat: vi.fn(),
  chatFull: vi.fn(),
  collected: undefined as Promise<void> | undefined,
  joinedCommunities: vi.fn(),
  listeners: new Map<string, Set<(value: any) => void>>(),
  tab: undefined as any
}));

vi.mock('@components/avatarEdit', () => ({
  default: class {
    container = document.createElement('div');
    clear = vi.fn();
    constructor() {}
  }
}));

vi.mock('@components/badge', () => ({default: (): null => null}));
vi.mock('@components/buttonTsx', () => {
  const Button: any = (): null => null;
  Button.Corner = (): null => null;
  return {default: Button};
});
vi.mock('@components/checkboxFieldTsx', () => ({default: (): null => null}));
vi.mock('@components/iconTsx', () => ({IconTsx: (): null => null}));
vi.mock('@components/inputFieldTsx', () => ({InputFieldTsx: (): null => null}));
vi.mock('@components/openBoosts', () => ({default: vi.fn()}));
vi.mock('@components/sidebarLeft', () => ({default: {}}));
vi.mock('@components/sidebarRight', () => ({default: {}}));
vi.mock('@components/popups/channelsTooMuch', () => ({handleChannelsTooMuch: vi.fn()}));
vi.mock('@components/rowTsx', () => {
  const Row = (props: any) => <div class="row">{props.children}</div>;
  Row.Icon = (): null => null;
  Row.Title = (props: any) => <span>{props.children}</span>;
  Row.Subtitle = (props: any) => <span class="subtitle">{props.children}</span>;
  Row.CheckboxFieldToggle = (props: any) => <div>{props.children}</div>;
  return {default: Row};
});
vi.mock('@components/section', () => ({
  default: (props: any) => <section>{props.children}<div class="caption">{props.caption}</div></section>
}));
vi.mock('@components/solidJsTabs', () => ({AppDirectMessagesTab: {}}));
vi.mock('@environment/standalone', () => ({default: false}));
vi.mock('@lib/appImManager', () => ({AppImManager: class {}, APP_TABS: {}, default: {}}));
vi.mock('@components/solidJsTabs/promiseCollector', () => ({
  usePromiseCollector: () => ({
    collect: (promise: Promise<void>) => {
      mocks.collected = promise;
    }
  })
}));
vi.mock('@components/solidJsTabs/superTabProvider', () => ({
  useSuperTab: () => [mocks.tab]
}));
vi.mock('@components/solidJsTabs/tabs', () => {
  const tab = {};
  return {
    AppAdminRecentActionsTab: tab,
    AppChatAdministratorsTab: tab,
    AppChatInviteLinksTab: tab,
    AppChatMembersTab: tab,
    AppChatReactionsTab: tab,
    AppChatRequestsTab: tab,
    AppChatTypeTab: tab,
    AppEditChatTab: class {},
    AppGroupPermissionsTab: tab,
    AppGroupStickersTab: tab,
    AppRemovedUsersTab: tab
  };
});
vi.mock('@components/stars/transactionHistory', () => ({default: (): null => null}));
vi.mock('@appManagers/utils/chats/getParticipantsCount', () => ({default: () => 4}));
vi.mock('@appManagers/utils/chats/hasRights', () => ({default: () => true}));
vi.mock('@helpers/dom/anchorCallback', () => ({default: vi.fn()}));
vi.mock('@helpers/dom/cancelEvent', () => ({default: vi.fn()}));
vi.mock('@helpers/number/numberThousandSplitter', () => ({
  default: (count: number) => String(count),
  numberThousandSplitterForStars: (count: number) => String(count)
}));
vi.mock('@helpers/solid/subscribeOn', () => ({
  subscribeOn: (target: any) => (event: any, callback: (value: any) => void) => {
    target.addEventListener(event, callback);
  }
}));
vi.mock('@lib/appManagers/utils/chats/isParticipantAdmin', () => ({
  isParticipantAdmin: () => false
}));
vi.mock('@lib/appManagers/utils/peers/getPeerActiveUsernames', () => ({
  default: (): string[] => []
}));
vi.mock('@lib/rootScope', () => ({
  default: {
    addEventListener: (event: string, callback: (value: any) => void) => {
      const listeners = mocks.listeners.get(event) ?? new Set();
      listeners.add(callback);
      mocks.listeners.set(event, listeners);
    },
    removeEventListener: (event: string, callback: (value: any) => void) => {
      mocks.listeners.get(event)?.delete(callback);
    },
    dispatchEvent: (event: string, value: any) => {
      mocks.listeners.get(event)?.forEach((callback) => callback(value));
    }
  }
}));
vi.mock('@lib/solidjs/hotReloadGuard', () => ({
  useHotReloadGuard: () => ({
    AvatarNewTsx: (): null => null,
    ChatType: {Logs: 'logs'},
    I18n: {format: (): string => ''},
    PeerTitleTsx: (): null => null,
    PopupElement: {createPopup: vi.fn()},
    apiManagerProxy: {getChat: (): undefined => undefined},
    appDialogsManager: {},
    appImManager: {setInnerPeer: vi.fn()},
    confirmationPopup: vi.fn(),
    hideToast: vi.fn(),
    i18n: (key: string) => key,
    join: () => '',
    toastNew: vi.fn(),
    wrapEmojiText: (text: string) => text
  })
}));
vi.mock('@lib/apiManagerProxy', () => ({default: new Proxy({}, {get: () => vi.fn()})}));
vi.mock('@stores/appSettings', () => ({appSettings: {logsDiffView: false}}));

import EditChatTab from '@components/sidebarRight/tabs/editChat';
import rootScope from '@lib/rootScope';

const chatId = 11 as ChatId;
const participantId = 20 as UserId;

function makeBannedParticipant(): ChannelParticipant.channelParticipantBanned {
  return {
    _: 'channelParticipantBanned',
    pFlags: {left: true},
    peer: {_: 'peerUser', user_id: participantId},
    kicked_by: 1 as UserId,
    date: 1,
    banned_rights: {
      _: 'chatBannedRights',
      pFlags: {view_messages: true},
      until_date: 0
    }
  };
}

function findRow(container: HTMLElement, title: string) {
  return Array.from(container.querySelectorAll('.row')).find((element) => {
    return element.textContent?.includes(title);
  });
}

function findRemovedUsersSubtitle(container: HTMLElement) {
  return findRow(container, 'ChannelBlockedUsers')?.querySelector('.subtitle')?.textContent;
}

describe('EditChat removed users summary', () => {
  let container: HTMLDivElement;
  let dispose: VoidFunction;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listeners.clear();
    mocks.collected = undefined;
    mocks.chat.mockResolvedValue({
      _: 'channel',
      id: chatId,
      access_hash: '1',
      title: 'Test channel',
      photo: {_: 'chatPhotoEmpty'},
      date: 1,
      pFlags: {creator: true, broadcast: true}
    });
    mocks.chatFull.mockResolvedValue({
      _: 'channelFull',
      id: chatId,
      about: '',
      pFlags: {},
      participants_count: 4,
      admins_count: 1,
      kicked_count: 0,
      available_reactions: {_: 'chatReactionsNone'}
    });
    mocks.appConfig.mockResolvedValue({
      forum_upgrade_participants_min: 100,
      group_emoji_stickers_level_min: 0,
      channel_autotranslation_level_min: 0
    });
    mocks.availableReactions.mockResolvedValue([]);
    mocks.channelParticipants.mockResolvedValue({
      _: 'channels.channelParticipants',
      count: 1,
      participants: [makeBannedParticipant()],
      chats: [],
      users: []
    });
    mocks.joinedCommunities.mockResolvedValue([]);
    container = document.createElement('div');
    document.body.append(container);
    mocks.tab = {
      close: vi.fn(),
      container: document.createElement('div'),
      content: document.createElement('div'),
      managers: {
        appMessagesManager: {getWelcomeMessages: vi.fn().mockResolvedValue([])},
        appChatsManager: {getChat: mocks.chat},
        appCommunitiesManager: {getJoinedCommunities: mocks.joinedCommunities},
        appProfileManager: {
          getChatFull: mocks.chatFull,
          getChannelParticipants: mocks.channelParticipants
        },
        appReactionsManager: {getAvailableReactions: mocks.availableReactions},
        apiManager: {getAppConfig: mocks.appConfig}
      },
      payload: {chatId},
      slider: {createTab: vi.fn()}
    };
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    document.body.replaceChildren();
    mocks.listeners.clear();
  });

  async function renderTab() {
    dispose = render(() => <EditChatTab />, container);
    await mocks.collected;
  }

  it('shows the banned-member list count when channelFull reports zero', async() => {
    await renderTab();

    expect(findRemovedUsersSubtitle(container)).toBe('1');
    expect(mocks.channelParticipants).toHaveBeenCalledWith({
      id: chatId,
      filter: {_: 'channelParticipantsKicked', q: ''},
      limit: 1,
      offset: 0
    });
  });

  it('refreshes the count after a ban in the current session', async() => {
    mocks.channelParticipants
    .mockResolvedValueOnce({count: 0, participants: []})
    .mockResolvedValueOnce({count: 1, participants: [makeBannedParticipant()]});
    await renderTab();
    expect(findRemovedUsersSubtitle(container)).toBe('NoBlockedUsers');

    rootScope.dispatchEvent('chat_participant', {channel_id: chatId} as any);

    await vi.waitFor(() => {
      expect(findRemovedUsersSubtitle(container)).toBe('1');
    });
  });

  async function rowsOf(chat: {_: 'chat' | 'channel', pFlags: any}, full: object = {}) {
    mocks.chat.mockResolvedValue({id: chatId, title: 'Test', photo: {_: 'chatPhotoEmpty'}, date: 1, ...chat});
    mocks.chatFull.mockResolvedValue({
      _: chat._ === 'chat' ? 'chatFull' : 'channelFull',
      id: chatId,
      about: '',
      pFlags: {},
      participants_count: 4,
      available_reactions: {_: 'chatReactionsNone'},
      ...full
    });
    await renderTab();
    await vi.waitFor(() => expect(container.textContent).toContain('PeerInfo.Administrators'));
    return container.textContent;
  }

  // * every right is held here, so only what the server cannot serve is missing
  const unsupported = [
    'WelcomeMessages.Title',
    'PeerInfo.Discussion',
    'LinkedChannel',
    'ChannelDirectMessages.Settings.Title',
    'RecentActions',
    'ChannelAutotranslation'
  ];

  it('offers a channel its type and invite links, and nothing the server lacks', async() => {
    const text = await rowsOf({_: 'channel', pFlags: {creator: true, broadcast: true}});

    expect(text).toContain('ChannelType');
    expect(text).toContain('InviteLinks');
    for(const key of ['Community.AddChannel', ...unsupported]) {
      expect(text).not.toContain(key);
    }
  });

  it('offers a supergroup its type, invite links, permissions and history', async() => {
    const text = await rowsOf({_: 'channel', pFlags: {creator: true, megagroup: true}});

    for(const key of ['GroupType', 'InviteLinks', 'ChannelPermissions', 'ChatHistory']) {
      expect(text).toContain(key);
    }
    for(const key of ['Community.AddGroup', ...unsupported]) {
      expect(text).not.toContain(key);
    }
  });

  it('offers a basic group no type, invite links or history, which need a supergroup', async() => {
    const text = await rowsOf({_: 'chat', pFlags: {creator: true}});

    expect(text).toContain('ChannelPermissions');
    for(const key of ['GroupType', 'InviteLinks', 'ChatHistory', 'Community.AddGroup', ...unsupported]) {
      expect(text).not.toContain(key);
    }
  });

  // * the server does not list links, so no number would be right
  it('puts no number on the invite links row of a channel', async() => {
    const link = {_: 'chatInviteExported', link: 'https://t.me/+a', pFlags: {}};
    for(const exported_invite of [undefined, link]) {
      await rowsOf({_: 'channel', pFlags: {creator: true, broadcast: true}}, {exported_invite});

      const row = findRow(container, 'InviteLinks');
      expect(row).toBeDefined();
      expect(row.querySelector('.subtitle')).toBeNull();
      dispose();
    }
  });

  it.each([
    ['a channel', {_: 'channel', pFlags: {creator: true, broadcast: true}}, 'Channel.DescriptionHolderDescrpiton'],
    ['a supergroup', {_: 'channel', pFlags: {creator: true, megagroup: true}}, 'PeerInfo.SetAboutDescription'],
    ['a basic group', {_: 'chat', pFlags: {creator: true}}, 'PeerInfo.SetAboutDescription']
  ] as const)('says what the description of %s is for', async(_, chat, key) => {
    await rowsOf(chat);

    expect(container.querySelector('.caption').textContent).toBe(key);
  });
});
