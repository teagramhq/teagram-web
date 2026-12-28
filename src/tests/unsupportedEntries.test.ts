import {readFileSync} from 'node:fs';
import '@helpers/peerIdPolyfill';
import ChatTopbar from '@components/chat/topbar';
import SendMenu from '@components/chat/sendContextMenu';
import DialogsSelection from '@components/dialogsSelection';
import ChatContextMenu from '@components/chat/contextMenu';
import rootScope from '@lib/rootScope';
import {AppPeersManager} from '@appManagers/appPeersManager';

// * the entries the server cannot serve are not built at all

// * jsdom has no media queries, and one is asked as the header's imports load
vi.mock('@environment/standalone', () => ({default: false}));
vi.mock('@lib/appImManager', () => ({AppImManager: class {}, APP_TABS: {}, default: {}}));
// * the real one starts the workers as it is imported
vi.mock('@lib/apiManagerProxy', () => ({default: {}}));

const read = (path: string) => readFileSync('src/' + path, 'utf8');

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

describe('reactions in Saved Messages', () => {
  const self = (1 as UserId).toPeerId(false);
  const isSavedTags = (peerId: PeerId, reactions?: {pFlags: {reactions_as_tags?: true}}) => {
    rootScope.myId = self;
    const menu = Object.assign(Object.create(ChatContextMenu.prototype), {message: {peerId, reactions}});
    return menu.isSavedTags();
  };

  test('are tags, with no picker, until a message has ordinary ones', () => {
    expect(isSavedTags(self)).toBe(true);
    expect(isSavedTags(self, {pFlags: {reactions_as_tags: true}})).toBe(true);
    expect(isSavedTags(self, {pFlags: {}})).toBe(false);
  });

  test('keep the picker out of the message menu only for tags', () => {
    expect(read('components/chat/contextMenu.ts')).toMatch(/!this\.isSavedTags\(\) &&\s*!this\.reactionElement/);
  });

  test('are never tags anywhere else', () => {
    expect(isSavedTags((2 as UserId).toPeerId(false))).toBe(false);
  });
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

test.each([
  'BOOST',
  'VOICE_CHAT',
  'CONFERENCE_CALL',
  'ADD_LIST',
  'UNIQUE_STAR_GIFT',
  'STAR_GIFT_COLLECTION',
  'STORY_ALBUM'
])('a %s link says the server does not have the feature, and asks it nothing', (type) => {
  expect(read('lib/internalLinkProcessor.ts'))
  .toContain(`[INTERNAL_LINK_TYPE.${type}]: showFeatureUnavailableToast`);
});

// * entries built deep inside a chat or a page that cannot be put up here: their source holds no trace
test.each([
  ['Schedule Message in the sticker menu', 'helpers/dom/createStickersContextMenu.ts', 'Chat.Send.ScheduledMessage'],
  ['Set a Reminder on a date', 'lib/appImManager.ts', 'Chat.Send.SetReminder'],
  ['scheduling in the composer', 'components/chat/input.ts', 'onScheduleClick'],
  ['Checklist in the attach menu', 'components/chat/input.ts', 'standaloneChecklist'],
  ['Send a Gift in the composer', 'components/chat/input.ts', 'showSendGiftPopup'],
  ['Allow Adding Options', 'components/popups/createPoll/pollSettingsSectionContent.tsx', 'NewPoll.AllowAddingOptions'],
  ['Add an Option on a poll', 'components/chat/bubbleParts/pollMessageContent/PollMessageContent.tsx', 'AddOption'],
  ['Send a Gift in a profile', 'components/peerProfile.tsx', 'showSendGiftPopup'],
  ['Report in a profile', 'components/peerProfile.tsx', 'showPeerReport'],
  ['video chat and live stream in a profile', 'components/peerProfile.tsx', 'joinGroupCall'],
  ['editing the birthday from a profile', 'components/peerProfile.tsx', 'showBirthdayPopup'],
  ['Report in a mini app', 'components/webApp.tsx', 'showPeerReport'],
  ['the invite link of a folder', 'components/sidebarLeft/tabs/editFolder.tsx', 'exportChatlistInvite'],
  ['the Posts search tab', 'components/sidebarLeft/index.ts', 'type: \'posts\''],
  ['the Apps search tab', 'components/sidebarLeft/index.ts', 'type: \'apps\''],
  ['Calls in the menu', 'components/sidebarLeft/index.ts', 'AppCallsTab'],
  ['starting a group call', 'components/sidebarLeft/index.ts', 'createConference'],
  ['My Stories in the menu', 'components/sidebarLeft/index.ts', 'AppMyStoriesTab'],
  ['Add Contact by phone number', 'components/sidebarLeft/tabs/contacts.tsx', 'showCreateContactPopup'],
  ['ADD on a shared contact', 'components/chat/bubbles.ts', 'SharedContactAdd'],
  ['calling back from a call message', 'components/chat/bubbles.ts', 'callUser('],
  ['tags in the message menu', 'components/chat/contextMenu.ts', 'isTags'],
  ['story albums and archive in a profile', 'components/sidebarRight/tabs/sharedMedia.tsx', 'profileStoriesButtonMenu'],
  ['Charge for messages in Permissions', 'components/sidebarRight/tabs/groupPermissions/groupPermissions.tsx', 'createChargeForMessagesSection'],
  ['Do not restrict boosters in Permissions', 'components/sidebarRight/tabs/groupPermissions/groupPermissions.tsx', 'BoostersSection'],
  ['a new contact from a link', 'lib/internalLinkProcessor.ts', 'showCreateContactPopup'],
  ['Send a Gift from a link', 'lib/internalLinkProcessor.ts', 'showSendGift'],
  ['the birthday from a link', 'lib/internalLinkProcessor.ts', 'showBirthdayPopup'],
  ['answering a birthday suggestion', 'components/chat/bubbles/suggestBirthday.tsx', 'showBirthdayPopup']
])('%s is gone', (_, path, trace) => {
  expect(read(path)).not.toContain(trace);
});

describe('a basic group, which the server cannot turn into a supergroup', () => {
  test('has no slow mode or exceptions in Permissions, and a supergroup keeps both', () => {
    const source = read('components/sidebarRight/tabs/groupPermissions/groupPermissions.tsx');
    expect(source).toMatch(/<Show when=\{isChannel\}>\s*<Section name="Slowmode"/);
    expect(source).toMatch(/<Show when=\{isChannel\}>\s*<Section name="PrivacyExceptions">/);
  });

  test('has no Hide Members switch', () => {
    expect(read('components/sidebarRight/tabs/chatMembers.tsx'))
    .toContain('const canHideMembers = chat._ === \'channel\' && !isBroadcast');
  });
});
