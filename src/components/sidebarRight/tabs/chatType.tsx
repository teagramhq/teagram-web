import {Component, createEffect, createSignal, Show} from 'solid-js';
import {copyTextToClipboard} from '@helpers/clipboard';
import {wrapSolidComponent} from '@helpers/solid/wrapSolidComponent';
import {Chat, ChatFull} from '@layer';
import Button from '@components/button';
import {setButtonLoader} from '@components/putPreloader';
import CheckboxFieldTsx from '@components/checkboxFieldTsx';
import RadioFormTsx, {type RadioFormTsxValue} from '@components/radioFormTsx';
import Row from '@components/rowTsx';
import {toastNew} from '@components/toast';
import {UsernameInputField} from '@components/usernameInputField';
import {i18n} from '@lib/langPack';
import ButtonCorner from '@components/buttonCorner';
import {attachClickEvent} from '@helpers/dom/clickEvent';
import rootScope from '@lib/rootScope';
import Section from '@components/section';
import UsernamesSection from '@components/usernamesSection';
import getPeerEditableUsername from '@appManagers/utils/peers/getPeerEditableUsername';
import getPeerActiveUsernames from '@appManagers/utils/peers/getPeerActiveUsernames';
import {purchaseUsernameCaption} from '@components/sidebarLeft/tabs/purchaseUsernameCaption';
import confirmationPopup from '@components/confirmationPopup';
import {handleChannelsTooMuch} from '@components/popups/channelsTooMuch';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import {usePromiseCollector} from '@components/solidJsTabs/promiseCollector';
import {useHotReloadGuard} from '@lib/solidjs/hotReloadGuard';
import {type AppChatTypeTab} from '@components/solidJsTabs/tabs';
import createChatInviteLink from './createChatInviteLink';

const ChatType: Component = () => {
  const [tab] = useSuperTab<typeof AppChatTypeTab>();
  const promiseCollector = usePromiseCollector();
  const {apiManagerProxy} = useHotReloadGuard();
  const {chatId, chatFull} = tab.payload;

  promiseCollector.collect((async() => {
    tab.container.classList.add('edit-peer-container', 'group-type-container');

    const isBroadcast = await tab.managers.appChatsManager.isBroadcast(chatId);
    const linkedChatId = (chatFull as ChatFull.channelFull).linked_chat_id;
    const privacySignal = createSignal<'private' | 'public'>();
    const joinToSendSignal = createSignal(false);
    const noForwardsSignal = createSignal(false);
    const noForwardsBusySignal = createSignal(false);
    const privacyValues: RadioFormTsxValue<'private' | 'public'>[] = [{
      langPackKey: isBroadcast ? 'ChannelPrivate' : 'MegaPrivate',
      subtitle: i18n(isBroadcast ? 'ChannelPrivateInfo' : 'MegaPrivateInfo'),
      value: 'private'
    }, {
      langPackKey: isBroadcast ? 'ChannelPublic' : 'MegaPublic',
      subtitle: i18n(isBroadcast ? 'ChannelPublicInfo' : 'MegaPublicInfo'),
      value: 'public'
    }];

    tab.title.replaceChildren(i18n(isBroadcast ? 'ChannelType' : 'GroupType'));

    const publicContainer = document.createElement('div');
    let onChange = () => {};
    // * `picked`: chosen by the admin, not just how the cached chat reads
    let privacyPicked: boolean;
    const onPrivacyChange = (value: 'private' | 'public', picked?: boolean) => {
      privacyPicked ||= picked;
      privacySignal[1](value);
      const a: HTMLElement[][] = [[privateSection], [publicContainer]];
      if(value === 'public') a.reverse();

      a[0].forEach((container) => container.classList.remove('hide'));
      a[1].forEach((container) => container.classList.add('hide'));

      if(value === 'private') {
        if(picked) inviteLink.pickPrivate();
        if(!inviteLink.link()) inviteLink.load();
      }

      onChange();
    };

    const section = wrapSolidComponent(() => (
      <Section name={isBroadcast ? 'ChannelType' : 'GroupType'}>
        <RadioFormTsx
          selected={privacySignal[0]()}
          values={privacyValues}
          onChange={(value) => onPrivacyChange(value, true)}
        />
      </Section>
    ), tab.middlewareHelper.get());

    let chat: Chat = apiManagerProxy.getChat(chatId);

    const chatUpdateListeners: {[type in 'basic']: (() => void)[]} = {basic: []};
    const addChatUpdateListener = (callback: () => void, type: 'basic' = 'basic') => {
      chatUpdateListeners[type].push(callback);
    };

    tab.listenerSetter.add(rootScope)('chat_update', (updatedChatId) => {
      if(chatId === updatedChatId) {
        chat = apiManagerProxy.getChat(chatId) as typeof chat;
        chatUpdateListeners['basic'].forEach((callback) => callback());
      }
    });

    const inviteLink = createChatInviteLink({
      chatId,
      managers: tab.managers,
      listenerSetter: tab.listenerSetter
    });

    const btnRevoke = Button('btn-primary btn-transparent danger', {icon: 'delete', text: 'RevokeLink'});
    attachClickEvent(btnRevoke, inviteLink.revoke, {listenerSetter: tab.listenerSetter});

    const privateSection = wrapSolidComponent(() => {
      createEffect(() => {
        btnRevoke.disabled = inviteLink.revoking();
      });

      return (
        <div>
          <Show when={inviteLink.link()}>
            <Section caption={inviteLink.isOlder() ? <span role="status">{i18n('Teagram.InviteLink.StillWorks')}</span> : undefined}>
              <Row
                clickable={() => {
                  copyTextToClipboard(inviteLink.link());
                  toastNew({langPackKey: 'LinkCopied'});
                }}
              >
                <Row.Title>{inviteLink.link()}</Row.Title>
                <Row.Subtitle>{i18n(isBroadcast ? 'ChannelPrivateLinkHelp' : 'MegaPrivateLinkHelp')}</Row.Subtitle>
              </Row>
              {btnRevoke}
            </Section>
          </Show>
        </div>
      );
    }, tab.middlewareHelper.get());

    const inputWrapper = document.createElement('div');
    inputWrapper.classList.add('input-wrapper');

    let changedPrivacy: boolean, changedJoinToSend: boolean;
    onChange = () => {
      changedPrivacy = (privacySignal[0]() === 'private' && !!originalValue) ||
        (linkInputField.isValidToChange() && linkInputField.input.classList.contains('valid'));
      changedJoinToSend = !!linkedChatId && !isBroadcast && joinToSendSignal[0]() !== originalJoinToSend;
      applyBtn.classList.toggle('is-visible', changedPrivacy || changedJoinToSend);

      const {error} = linkInputField;
      const isPurchase = error?.type === 'USERNAME_PURCHASE_AVAILABLE';
      setUsername(isPurchase ? linkInputField.getValue() : undefined);
    };

    const linkInputField = new UsernameInputField({
      label: 'Username',
      name: 'group-public-link',
      plainText: true,
      listenerSetter: tab.listenerSetter,
      availableText: 'EditProfile.Username.Available',
      invalidText: 'EditProfile.Username.Invalid',
      takenText: 'EditProfile.Username.Taken',
      onChange: onChange,
      peerId: chatId.toPeerId(true)
    }, tab.managers);

    const {setUsername, element: p} = purchaseUsernameCaption();

    let originalValue = getPeerEditableUsername(chat as Chat.channel) || '';

    inputWrapper.append(linkInputField.container);

    const publicSection = wrapSolidComponent(() => (
      <Section
        noDelimiter
        caption={<>
          {p}
          {i18n(isBroadcast ? 'Channel.UsernameAboutChannel' : 'Channel.UsernameAboutGroup')}
        </>}
      >
        {inputWrapper}
      </Section>
    ), tab.middlewareHelper.get());

    const usernamesSection = wrapSolidComponent(
      () => (
        <UsernamesSection
          peerId={chatId.toPeerId(true)}
          peer={chat as Chat.channel}
          usernameInputField={linkInputField}
        />
      ),
      tab.middlewareHelper.get()
    );
    publicContainer.append(publicSection, usernamesSection);

    const applyBtn = ButtonCorner({icon: 'check', className: 'is-visible', ariaLabel: 'Save'});
    tab.content.append(applyBtn);

    const getUsername = () => privacySignal[0]() === 'public' ? linkInputField.getValue() : '';

    const changePrivacy = async() => {
      const username = getUsername();
      const channelId = await tab.managers.appChatsManager.migrateChat(chatId);
      if(!username) {
        return tab.managers.appChatsManager.makeChannelPrivate(channelId);
      } else {
        return tab.managers.appChatsManager.updateUsername(channelId, username);
      }
    };

    const confirmChangingPrivacy = async() => {
      const username = getUsername();
      if(!username) {
        const chat = apiManagerProxy.getChat(chatId);
        const wasUsername = getPeerEditableUsername(chat as Chat.channel);
        if(wasUsername) {
          await confirmationPopup({
            descriptionLangKey: isBroadcast ? 'ChannelVisibility.Confirm.MakePrivate.Channel' : 'ChannelVisibility.Confirm.MakePrivate.Group',
            descriptionLangArgs: [wasUsername],
            button: {
              langKey: 'OK'
            }
          });
        }
      }
    };

    attachClickEvent(applyBtn, async() => {
      if(changedPrivacy) {
        await confirmChangingPrivacy();
      }

      const unsetLoader = setButtonLoader(applyBtn);
      try {
        if(changedPrivacy) {
          await changePrivacy();
        }

        if(changedJoinToSend) {
          const joinToSendValue = joinToSendSignal[0]();
          await handleChannelsTooMuch(() => tab.managers.appChatsManager.toggleJoinToSend(chatId, joinToSendValue));
        }

        tab.close();
      } catch(err) {
        console.error('changePrivacy error', err);
        unsetLoader();
      }
    }, {listenerSetter: tab.listenerSetter});

    tab.scrollable.append(section, privateSection, publicContainer);

    let originalJoinToSend: boolean;
    // * a discussion group's own switch. Join approval is not offered: the server has none
    if(linkedChatId && !isBroadcast) {
      const onChatUpdate = () => {
        originalJoinToSend = !!(chat as Chat.channel).pFlags.join_to_send;
        joinToSendSignal[1](originalJoinToSend);
        onChange();
      };

      const section = wrapSolidComponent(() => (
        <Section name="ChannelSettingsJoinTitle" caption="ChannelSettingsJoinToSendInfo">
          <Row>
            <Row.CheckboxFieldToggle>
              <CheckboxFieldTsx
                signal={joinToSendSignal}
                toggle
                onChange={onChange}
              />
            </Row.CheckboxFieldToggle>
            <Row.Title>{i18n('ChannelSettingsJoinToSend')}</Row.Title>
          </Row>
        </Section>
      ), tab.middlewareHelper.get());

      addChatUpdateListener(onChatUpdate);
      onChatUpdate();

      tab.scrollable.append(section);
    }

    {
      const section = wrapSolidComponent(() => (
        <Section
          name="SavingContentTitle"
          caption={isBroadcast ? 'RestrictSavingContentInfoChannel' : 'RestrictSavingContentInfoGroup'}
        >
          <Row disabled={noForwardsBusySignal[0]()}>
            <Row.CheckboxFieldToggle>
              <CheckboxFieldTsx
                signal={noForwardsSignal}
                toggle
                disabled={noForwardsBusySignal[0]()}
                onChange={(checked) => {
                  noForwardsBusySignal[1](true);
                  tab.managers.appProfileManager.toggleNoForwards(chatId.toPeerId(true), checked).finally(() => {
                    noForwardsBusySignal[1](false);
                  });
                }}
              />
            </Row.CheckboxFieldToggle>
            <Row.Title>{i18n('RestrictSavingContent')}</Row.Title>
          </Row>
        </Section>
      ), tab.middlewareHelper.get());

      const onChatUpdate = () => {
        noForwardsSignal[1](!!(chat as Chat.channel).pFlags.noforwards);
      };

      addChatUpdateListener(onChatUpdate);
      onChatUpdate();

      tab.scrollable.append(section);
    }

    const readPrivacy = () => originalValue || getPeerActiveUsernames(chat as Chat.channel).length ? 'public' : 'private';
    onPrivacyChange(readPrivacy());
    linkInputField.setOriginalValue(originalValue, true);

    // * the cached chat may read as private while the server has it public. What its admin has
    // * picked or typed meanwhile stays
    addChatUpdateListener(() => {
      const username = getPeerEditableUsername(chat as Chat.channel) || '';
      if(username === originalValue) return;

      const typed = linkInputField.getValue() !== originalValue;
      originalValue = username;
      if(typed) linkInputField.originalValue = username;
      else linkInputField.setOriginalValue(username, true);

      if(privacyPicked) onChange();
      else onPrivacyChange(readPrivacy());
    });
  })());

  return null;
};

export default ChatType;
