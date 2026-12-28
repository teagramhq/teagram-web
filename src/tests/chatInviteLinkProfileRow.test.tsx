import {describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import '@helpers/peerIdPolyfill';

vi.hoisted(() => {
  // * the profile's imports ask for assets, which no server here serves
  vi.stubGlobal('fetch', () => new Promise(() => {}));
});

vi.mock('@lib/solidjs/hotReloadGuard', () => ({
  useHotReloadGuard: () => ({rootScope: {myId: 1}, i18n: (key: string) => key})
}));
vi.mock('@components/rowTsx', () => {
  const Row: any = (props: any) => <div>{props.children}</div>;
  Row.Title = (props: any) => <div class="row-title">{props.children}</div>;
  Row.Subtitle = (props: any) => <div>{props.children}</div>;
  Row.Icon = (): null => null;
  return {default: Row};
});

import {AppProfileManager} from '@appManagers/appProfileManager';
import PeerProfile from '@components/peerProfile';
import {createFragmentLink, encodeFragmentLink} from '@lib/fragmentLink';
import rootScope from '@lib/rootScope';
import {reconcilePeer} from '@stores/peers';

const CHAT_ID = 7 as ChatId;

const inviteLink = (byte: number) => {
  const link = createFragmentLink({type: 4, hash: new Uint8Array(16).fill(byte)});
  return `https://web.teagram.io/${encodeFragmentLink(link)}`;
};

const OLD = inviteLink(1);
const NEW = inviteLink(3);

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// the server holds the link, and the manager reads it into its cached full chat
function createManager(link: string) {
  let live = link;
  let fullChat: any;
  const chat = {_: 'channel', id: CHAT_ID, pFlags: {creator: true, broadcast: true}};
  const manager = new AppProfileManager() as any;
  Object.assign(manager, {
    rootScope,
    log: {error: vi.fn()},
    apiUpdatesManager: {addMultipleEventsListeners: vi.fn()},
    appStateManager: {getState: async() => ({botCommands: {}})},
    appChatsManager: {
      getChat: () => chat,
      getChannelInput: (): any => ({_: 'inputChannel'}),
      isChannel: () => true,
      isCommunity: () => false
    },
    appMessagesManager: {
      getChannelAvailableMinIdRequestGeneration: () => 0,
      applyChannelAvailableMinId: vi.fn()
    },
    appPeersManager: {getInputPeerById: (): any => ({_: 'inputPeerChannel'})},
    apiManager: {
      invokeApi: async(method: string) => {
        if(method === 'messages.exportChatInvite') {
          live = NEW;
          return {_: 'chatInviteExported', link: live, pFlags: {}};
        }

        live = undefined;
        return true;
      },
      invokeApiSingleProcess: async({processResult}: any) => processResult({full_chat: {
        _: 'channelFull',
        exported_invite: live ? {_: 'chatInviteExported', link: live, pFlags: {}} : undefined
      }})
    },
    saveFullPeerResult: (_peerId: PeerId, result: any) => {
      fullChat = result.full_chat;
      rootScope.dispatchEvent('chat_full_update', CHAT_ID);
      return fullChat;
    },
    modifyCachedFullChat: (_id: ChatId, modify: (full: any) => void) => {
      modify(fullChat);
      rootScope.dispatchEvent('chat_full_update', CHAT_ID);
    },
    expireCachedFullChat: vi.fn(),
    // * a copy of what is cached, as the tab gets it from the worker
    getProfileByPeerId: async() => structuredClone(fullChat)
  });

  // * the manager's own wiring from a published full chat to the peer's update
  manager.after();
  return {manager: manager as AppProfileManager, chat};
}

describe('the link row of the profile', () => {
  it('drops a revoked link and shows the new one, without a reload', async() => {
    const {manager, chat} = createManager(OLD);
    const peerId = CHAT_ID.toPeerId(true);
    rootScope.managers = {appProfileManager: manager} as any;
    // * to this tab only: there is no worker to pass an event on to the others
    const dispatchHere: any = rootScope.dispatchEventSingle.bind(rootScope);
    vi.spyOn(rootScope, 'dispatchEvent').mockImplementation(dispatchHere);
    reconcilePeer(peerId, chat as any);

    // * the rest of the profile is not under test
    PeerProfile.AutoAvatar = PeerProfile.UnofficialWarning = PeerProfile.PersonalChannel =
      PeerProfile.BotMainApp = PeerProfile.LinkedCommunity = PeerProfile.BotVerification =
      PeerProfile.BotPermissions = PeerProfile.QrButton = (): null => null;
    PeerProfile.MainSection = () => <PeerProfile.Link />;

    await manager.getChatInviteLink(CHAT_ID);
    const root = document.createElement('div');
    const dispose = render(() => (
      <PeerProfile peerId={peerId} scrollable={undefined} setCollapsedOn={document.createElement('div')} />
    ), root);
    const rows = () => Array.from(root.querySelectorAll('.row-title')).map((row) => row.textContent);
    await settle();
    expect(rows()).toEqual([OLD]);

    await manager.revokeChatInviteLink(CHAT_ID, OLD);
    await settle();
    expect(rows()).toEqual([NEW]);

    dispose();
  });
});
