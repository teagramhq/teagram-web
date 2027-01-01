import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import '@helpers/peerIdPolyfill';

// * what a profile offers of the things the server cannot do

const mocks = vi.hoisted(() => {
  // * the profile's imports ask for assets, which no server here serves
  vi.stubGlobal('fetch', () => new Promise(() => {}));
  return {
    menu: [] as any[],
    rowMenus: [] as any[],
    showSendGiftPopup: vi.fn(),
    showBirthdayPopup: vi.fn()
  };
});

vi.mock('@stores/appSettings', async(importOriginal) => ({
  ...await importOriginal<typeof import('@stores/appSettings')>(),
  useAppSettings: () => [{translations: {showInMenu: true, doNotTranslate: [] as string[], peers: {}, enabledPeers: {}}}]
}));
vi.mock('@lib/tinyld/detect', () => ({default: async() => 'fr'}));
vi.mock('@environment/callSupport', () => ({default: true}));
vi.mock('@environment/groupCallSupport', () => ({default: true}));
vi.mock('@environment/liveStreamSupport', () => ({IS_LIVE_STREAM_SUPPORTED: true}));
vi.mock('@components/buttonMenuToggle', async(importOriginal) => ({
  ...await importOriginal<typeof import('@components/buttonMenuToggle')>(),
  default: ({buttons}: {buttons: any[]}) => {
    mocks.menu = buttons;
  }
}));
vi.mock('@lib/solidjs/hotReloadGuard', async() => {
  const {default: rootScope} = await import('@lib/rootScope');
  const {default: I18n} = await import('@lib/langPack');
  return {
    useHotReloadGuard: () => ({
      rootScope,
      I18n,
      i18n: (key: string) => key,
      wrapEmojiText: (text: string) => text,
      appImManager: {},
      toastNew: (): void => undefined,
      wrapRichText: (text: string) => text,
      showSendGiftPopup: mocks.showSendGiftPopup,
      showBirthdayPopup: mocks.showBirthdayPopup
    })
  };
});
vi.mock('@components/rowTsx', () => {
  const Row: any = (props: any) => {
    if(props.contextMenu) mocks.rowMenus.push(props.contextMenu);
    return <div class="row" onClick={() => typeof(props.clickable) === 'function' && props.clickable()}>{props.children}</div>;
  };
  Row.Title = (props: any) => <div class="row-title">{props.children}</div>;
  Row.Subtitle = (props: any) => <div>{props.children}</div>;
  Row.Icon = (): null => null;
  return {default: Row};
});

import PeerProfile from '@components/peerProfile';
import {setAppStateSilent} from '@stores/appState';
import rootScope from '@lib/rootScope';
import {reconcilePeer} from '@stores/peers';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

PeerProfile.AutoAvatar = PeerProfile.UnofficialWarning = PeerProfile.PersonalChannel =
  PeerProfile.BotMainApp = PeerProfile.LinkedCommunity = PeerProfile.BotVerification =
  PeerProfile.BotPermissions = PeerProfile.QrButton = (): null => null;
PeerProfile.MainSection = () => (
  <>
    <PeerProfile.Actions />
    <PeerProfile.Birthday />
    <PeerProfile.Bio />
  </>
);

describe('a profile', () => {
  let root: HTMLElement;
  let dispose: VoidFunction;

  beforeEach(() => {
    mocks.menu = [];
    mocks.rowMenus = [];
    mocks.showSendGiftPopup.mockClear();
    mocks.showBirthdayPopup.mockClear();
    root = document.createElement('div');
    document.body.append(root);
  });

  afterEach(() => {
    dispose();
    root.remove();
  });

  const show = async(peerId: PeerId, peer: any, fullPeer: any) => {
    rootScope.myId = (1 as UserId).toPeerId(false);
    rootScope.managers = {
      appProfileManager: {getProfileByPeerId: async() => fullPeer, getCachedFullUser: async() => fullPeer},
      appUsersManager: {isRegularUser: async() => true, isContact: async() => true, getUser: async() => peer},
      appNotificationsManager: {isPeerLocalMuted: async() => false},
      appPeersManager: {isContact: async() => true},
      appGroupCallsManager: {getGroupCallFull: async() => ({pFlags: {}})}
    } as any;
    reconcilePeer(peerId, peer);
    dispose = render(() => <PeerProfile peerId={peerId} scrollable={undefined} setCollapsedOn={document.createElement('div')} />, root);
    await settle();
    await settle();
  };

  /** The tiles under the name and the entries of their More menu */
  const actions = async() => {
    const tiles = [...root.querySelectorAll('.profile-actions > *')].map((tile) => tile.textContent);
    const menu: string[] = [];
    for(const button of mocks.menu) {
      if(!button.verify || await button.verify()) menu.push(button.text);
    }

    return [...tiles, ...menu];
  };

  it('of a person offers no gift and no report', async() => {
    const userId = 5 as UserId;
    await show(userId.toPeerId(false), {_: 'user', id: userId, first_name: 'Ada', pFlags: {contact: true}}, {_: 'userFull', id: userId, pFlags: {}});

    const shown = await actions();
    expect(shown).toContain('BlockUser');
    expect(shown).not.toContain('Chat.Menu.SendGift');
    expect(shown).not.toContain('ReportChat');
  });

  it('of a person whose last seen is hidden from me shows the status and no way to see the time', async() => {
    const userId = 5 as UserId;
    // * the header the status stands in is left out of this file's profile, so it is drawn by itself
    const mainSection = PeerProfile.MainSection;
    PeerProfile.MainSection = () => <PeerProfile.SubtitleStatus />;
    await show(userId.toPeerId(false), {
      _: 'user', id: userId, first_name: 'Ada', pFlags: {}, status: {_: 'userStatusRecently', pFlags: {by_me: true}}
    }, {_: 'userFull', id: userId, pFlags: {}});
    PeerProfile.MainSection = mainSection;

    expect(root.querySelector('.profile-subtitle-text')).not.toBeNull();
    expect(root.querySelector('.show-when')).toBeNull();
    expect(root.textContent).not.toContain('StatusHiddenShow');
  });

  it('of a channel with a live stream offers no gift, report, stream or video chat', async() => {
    const chatId = 7 as ChatId;
    await show(chatId.toPeerId(true), {
      _: 'channel', id: chatId, title: 'News', pFlags: {broadcast: true, call_active: true},
      admin_rights: {_: 'chatAdminRights', pFlags: {manage_call: true}}
    }, {_: 'channelFull', id: chatId, pFlags: {}, call: {_: 'inputGroupCall', id: '1', access_hash: '2'}});

    const shown = await actions();
    expect(shown.length).toBeGreaterThan(0);
    for(const entry of ['Chat.Menu.SendGift', 'ReportChat', 'PeerInfo.Action.LiveStream', 'PeerInfo.Action.VoiceChat']) {
      expect(shown).not.toContain(entry);
    }
  });

  it.each([
    ['neither a policy URL nor a /privacy command', {}, false],
    ['a policy URL', {privacy_policy_url: 'https://example.com/policy'}, true],
    ['a /privacy command', {commands: [{_: 'botCommand', command: 'privacy', description: 'Policy'}]}, true]
  ])('of a bot with %s shows the Privacy Policy row only if there is a policy', async(_, botInfo, shown) => {
    const userId = 9 as UserId;
    const mainSection = PeerProfile.MainSection;
    PeerProfile.MainSection = () => <PeerProfile.BotPrivacyPolicy />;
    await show(userId.toPeerId(false), {_: 'user', id: userId, first_name: 'Robo', pFlags: {bot: true}}, {
      _: 'userFull', id: userId, pFlags: {}, bot_info: {_: 'botInfo', pFlags: {}, ...botInfo}
    });
    PeerProfile.MainSection = mainSection;

    expect(root.textContent.includes('BotPrivacyPolicy')).toBe(shown);
  });

  it.each([
    ['off', {}, false],
    ['on', {translations_manual_enabled: 'enabled'}, true],
    ['on for a frozen account', {translations_manual_enabled: 'enabled', freeze_since_date: 1}, false]
  ])('offers to translate a bio only while translation is on: %s', async(_, appConfig, offered) => {
    setAppStateSilent('appConfig', appConfig as any);
    const userId = 5 as UserId;
    await show(userId.toPeerId(false), {_: 'user', id: userId, first_name: 'Ada', pFlags: {}}, {_: 'userFull', id: userId, about: 'Bonjour tout le monde', pFlags: {}});

    const translate = mocks.rowMenus.flatMap((menu) => menu.buttons).find((button: any) => button.text === 'TranslateMessage');
    expect(!!await translate.verify()).toBe(offered);
  });

  it.each([
    ['my own', 1],
    ['someone else\'s on the day', 5]
  ])('copies %s birthday on a click, and opens nothing to edit it or to send a gift', async(_, id) => {
    const userId = id as UserId;
    const today = new Date();
    await show(userId.toPeerId(false), {_: 'user', id: userId, first_name: 'Ada', pFlags: {}}, {
      _: 'userFull', id: userId, pFlags: {}, birthday: {_: 'birthday', day: today.getDate(), month: today.getMonth() + 1}
    });

    const row = root.querySelector<HTMLElement>('.row');
    expect(row).not.toBeNull();
    row.click();

    expect(mocks.showBirthdayPopup).not.toHaveBeenCalled();
    expect(mocks.showSendGiftPopup).not.toHaveBeenCalled();
  });
});
