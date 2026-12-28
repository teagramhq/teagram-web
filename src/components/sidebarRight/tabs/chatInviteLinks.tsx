import {Component, createEffect, createSignal, Show} from 'solid-js';
import getPeerActiveUsernames from '@appManagers/utils/peers/getPeerActiveUsernames';
import {i18n} from '@lib/langPack';
import lottieLoader from '@lib/lottie/lottieLoader';
import {ButtonMenuItemOptionsVerifiable} from '@components/buttonMenu';
import Section from '@components/section';
import {ChatInviteLink, getChatInviteLinksInitArgs} from './chatInviteLinkShared';
import createChatInviteLink from './createChatInviteLink';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import {usePromiseCollector} from '@components/solidJsTabs/promiseCollector';
import rootScope from '@lib/rootScope';
import {wrapSolidComponent} from '@helpers/solid/wrapSolidComponent';
import {logger} from '@lib/logger';
import type {AppChatInviteLinksTab} from '@components/solidJsTabs/tabs';

const log = logger('INVITE-LINKS');

const ChatInviteLinks: Component = () => {
  const [tab] = useSuperTab<typeof AppChatInviteLinksTab>();
  const promiseCollector = usePromiseCollector();
  const {chatId} = tab.payload;
  const p = tab.payload.p ?? getChatInviteLinksInitArgs();

  // a public chat's link is its username, an invite link of its own is not made here
  const [username, setUsername] = createSignal<string>();
  // * its row waits for the link: one that cannot be built leaves no empty row
  const [usernameShown, setUsernameShown] = createSignal(false);
  const readUsername = async() => {
    const chat = await tab.managers.appChatsManager.getChat(chatId);
    const wasPublic = !!username();
    setUsername(getPeerActiveUsernames(chat)[0]);
    // * no link was asked for while the chat was public
    if(wasPublic && !username()) invite.load();
  };

  // * a fresh read of the chat can say it is public while the cached one did not
  const followUsername = (updatedChatId: ChatId) => {
    if(updatedChatId !== chatId) return;
    readUsername().catch((error: ApiError) => {
      // * the type or name only: no invite link is logged
      log.error('chat username not read', error?.type ?? error?.name);
    });
  };
  tab.listenerSetter.add(rootScope)('chat_full_update', followUsername);
  // * a rename comes with the chat alone
  tab.listenerSetter.add(rootScope)('chat_update', followUsername);

  const invite = createChatInviteLink({
    chatId,
    managers: tab.managers,
    listenerSetter: tab.listenerSetter
  });

  promiseCollector.collect((async() => {
    const [, isBroadcast] = await Promise.all([
      readUsername(),
      tab.managers.appChatsManager.isBroadcast(chatId)
    ]);

    // title is set by the scaffold (title: 'InviteLinks')
    tab.container.classList.add('chat-folders-container', 'chat-discussion-container');

    const stickerContainer = document.createElement('div');
    stickerContainer.classList.add('sticker-container');

    const caption = document.createElement('div');
    caption.classList.add('caption');
    caption.append(i18n(isBroadcast ? 'ChannelLinkInfo' : 'Teagram.GroupLinkInfo'));

    const canRevoke = () => !username() && !!invite.link() && !invite.revoking();
    const menuButtons: ButtonMenuItemOptionsVerifiable[] = [{
      icon: 'copy',
      text: 'CopyLink',
      onClick: () => inviteLink.copyLink(),
      verify: () => !!inviteLink.url
    }, {
      icon: 'forward',
      text: 'ShareLink',
      onClick: () => inviteLink.shareLink(),
      verify: () => !!inviteLink.url
    }, {
      icon: 'delete',
      className: 'danger',
      text: 'RevokeLink',
      // * asked again on the click: the chat may have turned public while the menu was open
      onClick: () => canRevoke() && invite.revoke(),
      verify: canRevoke
    }];

    const inviteLink = new ChatInviteLink({
      buttons: menuButtons,
      listenerSetter: tab.listenerSetter
    });

    const inviteLinkSection = wrapSolidComponent(() => {
      createEffect(() => {
        const name = username();
        if(name) {
          setUsernameShown(false);
          inviteLink.setUsername(name).then(() => setUsernameShown(!!inviteLink.url));
          return;
        }

        // * a username link still being built is not put over the invite link
        ++inviteLink.usernameBuildId;
        const link = invite.link();
        if(link) inviteLink.setUrl(link);
        else inviteLink.clearUrl();
      });

      return (
        <div>
          <Show when={username() ? usernameShown() : invite.link()}>
            <Section
              name="InviteLink"
              caption={!username() && invite.isOlder() ? <span role="status">{i18n('Teagram.InviteLink.StillWorks')}</span> : undefined}
            >
              {inviteLink.container}
            </Section>
          </Show>
        </div>
      );
    }, tab.middlewareHelper.get());

    tab.scrollable.append(stickerContainer, caption, inviteLinkSection);

    if(!username()) invite.load();

    const player = await (await p.animationData)({
      container: stickerContainer,
      loop: true,
      autoplay: true,
      width: 120,
      height: 120
    });

    await lottieLoader.waitForFirstFrame(player);
  })());

  return null;
};

export default ChatInviteLinks;
