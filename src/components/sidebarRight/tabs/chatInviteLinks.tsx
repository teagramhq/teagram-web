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
import {wrapSolidComponent} from '@helpers/solid/wrapSolidComponent';
import type {AppChatInviteLinksTab} from '@components/solidJsTabs/tabs';

const ChatInviteLinks: Component = () => {
  const [tab] = useSuperTab<typeof AppChatInviteLinksTab>();
  const promiseCollector = usePromiseCollector();
  const {chatId} = tab.payload;
  const p = tab.payload.p ?? getChatInviteLinksInitArgs();

  // * a public chat's row waits for its link: one that cannot be built leaves no empty row
  const [usernameShown, setUsernameShown] = createSignal(false);

  const invite = createChatInviteLink({
    chatId,
    managers: tab.managers,
    listenerSetter: tab.listenerSetter
  });

  promiseCollector.collect((async() => {
    const [chat, isBroadcast] = await Promise.all([
      tab.managers.appChatsManager.getChat(chatId),
      tab.managers.appChatsManager.isBroadcast(chatId)
    ]);

    // a public chat's link is its username, an invite link of its own is not made here
    const username = getPeerActiveUsernames(chat)[0];

    // title is set by the scaffold (title: 'InviteLinks')
    tab.container.classList.add('chat-folders-container', 'chat-discussion-container');

    const stickerContainer = document.createElement('div');
    stickerContainer.classList.add('sticker-container');

    const caption = document.createElement('div');
    caption.classList.add('caption');
    caption.append(i18n(isBroadcast ? 'ChannelLinkInfo' : 'Teagram.GroupLinkInfo'));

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
      onClick: invite.revoke,
      verify: () => !username && !!invite.link() && !invite.revoking()
    }];

    const inviteLink = new ChatInviteLink({
      buttons: menuButtons,
      listenerSetter: tab.listenerSetter
    });

    const inviteLinkSection = wrapSolidComponent(() => {
      createEffect(() => {
        if(username) return;
        const link = invite.link();
        if(link) inviteLink.setUrl(link);
        else inviteLink.clearUrl();
      });

      return (
        <div>
          <Show when={username ? usernameShown() : invite.link()}>
            <Section
              name="InviteLink"
              caption={invite.isOlder() ? <span role="status">{i18n('Teagram.InviteLink.StillWorks')}</span> : undefined}
            >
              {inviteLink.container}
            </Section>
          </Show>
        </div>
      );
    }, tab.middlewareHelper.get());

    tab.scrollable.append(stickerContainer, caption, inviteLinkSection);

    if(username) inviteLink.setUsername(username).then(() => setUsernameShown(!!inviteLink.url));
    else invite.load();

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
