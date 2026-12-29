import {describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import '@helpers/peerIdPolyfill';

// * what a group's Permissions offers of the things the server cannot do

const mocks = vi.hoisted(() => ({
  chat: undefined as any,
  collected: undefined as Promise<unknown>,
  tab: undefined as any
}));

vi.mock('@lib/apiManagerProxy', () => ({default: {getChat: () => mocks.chat}}));
vi.mock('@lib/rootScope', () => ({default: {myId: 1, managers: {rootScope: {getPremium: async() => false}}, addEventListener: vi.fn()}}));
vi.mock('@stores/premium', () => ({default: () => () => false}));
vi.mock('@components/solidJsTabs/promiseCollector', () => ({
  usePromiseCollector: () => ({collect: (promise: Promise<unknown>) => mocks.collected = promise})
}));
vi.mock('@components/solidJsTabs/superTabProvider', () => ({useSuperTab: () => [mocks.tab]}));
vi.mock('@lib/solidjs/hotReloadGuard', () => ({
  useHotReloadGuard: () => ({HotReloadGuard: (props: any) => props.children})
}));
vi.mock('@lib/solidjs/hotReloadGuardProvider', () => ({
  hotReloadGuard: {appDialogsManager: {createChatList: () => document.createElement('ul'), setListClickListener: (): void => undefined}}
}));
vi.mock('@components/sidebarRight/tabs/groupPermissions/sharedPermissions', () => ({
  ChatPermissions: class {
    takeOut() {
      return {_: 'chatBannedRights', pFlags: {}, until_date: 0};
    }
  },
  createSolidTabState: () => ({
    store: {},
    set: (): void => undefined,
    setInitial: (): void => undefined,
    saveIcon: () => document.createElement('button')
  })
}));
vi.mock('@components/section', () => ({
  default: (props: any) => <section data-name={props.name}>{props.children}</section>
}));
vi.mock('@components/rowTsx', () => {
  const Row: any = (props: any) => <div class="row">{props.children}</div>;
  Row.Title = Row.Subtitle = Row.RightContent = Row.CheckboxFieldToggle = (props: any) => <div>{props.children}</div>;
  Row.Icon = (): null => null;
  return {default: Row};
});
vi.mock('@lib/langPack', () => ({
  i18n: (key: string) => document.createTextNode(key),
  join: (): Node[] => [],
  default: {format: (key: string) => key}
}));

import ListenerSetter from '@helpers/listenerSetter';
import {getMiddleware} from '@helpers/middleware';
import GroupPermissions from '@components/sidebarRight/tabs/groupPermissions/groupPermissions';

/** The sections the screen is left with, and what they read */
const screen = async(chat: any) => {
  mocks.chat = chat;
  mocks.collected = undefined;
  mocks.tab = {
    container: document.createElement('div'),
    header: document.createElement('div'),
    payload: {chatId: 7},
    listenerSetter: new ListenerSetter(),
    middlewareHelper: getMiddleware(),
    scrollable: {container: document.createElement('div')},
    slider: {},
    managers: {
      apiManager: {getConfig: async() => ({megagroup_size_max: 200000}), getAppConfig: async() => ({})},
      appProfileManager: {
        getChatFull: async() => ({_: 'channelFull', slowmode_seconds: 30, boosts_unrestrict: 1, pFlags: {}}),
        getChannelParticipants: async() => ({participants: [] as any[], count: 0})
      },
      appChatsManager: {isChannel: async() => chat._ === 'channel'}
    }
  };

  const root = document.createElement('div');
  document.body.append(root);
  const dispose = render(() => <GroupPermissions />, root);
  // * the screen is filled by what it starts once it is up
  expect(mocks.collected).toBeDefined();
  await mocks.collected;
  const shown = {
    sections: [...root.querySelectorAll('section')].map((section) => section.dataset.name),
    text: root.textContent
  };
  dispose();
  root.remove();
  return shown;
};

describe('Permissions', () => {
  it('of a supergroup has slow mode and exceptions, and neither paid messages nor boosters', async() => {
    const shown = await screen({_: 'channel', id: 7, pFlags: {megagroup: true, creator: true}, participants_count: 2});

    expect(shown.sections).toEqual(['ChannelPermissionsHeader', 'Slowmode', 'PrivacyExceptions']);
    expect(shown.text).toContain('ChannelAddException');
    expect(shown.text).not.toContain('PaidMessages.ChargeForMessages');
    expect(shown.text).not.toContain('DoNotRestrictBoosters');
  });

  it('of a basic group has no slow mode or exceptions', async() => {
    const shown = await screen({_: 'chat', id: 7, pFlags: {creator: true}, participants_count: 2});

    expect(shown.sections).toEqual(['ChannelPermissionsHeader']);
  });
});
