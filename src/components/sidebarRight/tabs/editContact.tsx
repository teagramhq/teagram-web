import {Component, createSignal} from 'solid-js';
import ButtonCorner from '@components/buttonCorner';
import {avatarNew} from '@components/avatarNew';
import CheckboxFieldTsx from '@components/checkboxFieldTsx';
import Button from '@components/button';
import PeerTitle from '@components/peerTitle';
import Row from '@components/rowTsx';
import rootScope from '@lib/rootScope';
import confirmDeleteContacts from '@components/popups/deleteContacts';
import noop from '@helpers/noop';
import {i18n} from '@lib/langPack';
import {attachClickEvent} from '@helpers/dom/clickEvent';
import toggleDisability from '@helpers/dom/toggleDisability';
import {renderComponent} from '@helpers/solid/renderComponent';
import getPeerId from '@appManagers/utils/peers/getPeerId';
import formatUserPhone from '@components/wrappers/formatUserPhone';
import Section from '@components/section';
import {wrapSolidComponent} from '@helpers/solid/wrapSolidComponent';
import {toastNew} from '@components/toast';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import {usePromiseCollector} from '@components/solidJsTabs/promiseCollector';
import type {AppEditContactTab} from '@components/solidJsTabs/tabs';

const EditContact: Component = () => {
  const [tab] = useSuperTab<typeof AppEditContactTab>();
  const promiseCollector = usePromiseCollector();
  const peerId = tab.payload;

  promiseCollector.collect((async() => {
    const userId = peerId.toUserId();
    tab.container.classList.add('edit-peer-container', 'edit-contact-container');
    const isNew = !(await tab.managers.appUsersManager.isContact(userId));
    tab.title.replaceChildren(i18n(isNew ? 'AddContactTitle' : 'Edit'));

    {
      let rowsContainer: HTMLElement;

      if(peerId) {
        const div = document.createElement('div');
        div.classList.add('avatar-edit');
        const avatar = avatarNew({
          middleware: tab.middlewareHelper.get(),
          size: 120,
          peerId
        });
        avatar.node.classList.add('avatar-placeholder');
        div.append(avatar.node);

        const notificationsSignal = createSignal(false);

        tab.listenerSetter.add(rootScope)('notify_settings', async(update) => {
          if(update.peer._ !== 'notifyPeer') return;
          const updatePeerId = getPeerId(update.peer.peer);
          if(updatePeerId === peerId) {
            const enabled = !(await tab.managers.appNotificationsManager.isMuted(update.notify_settings));
            notificationsSignal[1](enabled);
          }
        });

        const profileNameDiv = document.createElement('div');
        profileNameDiv.classList.add('profile-name');
        profileNameDiv.append(new PeerTitle({
          peerId
        }).element);

        tab.scrollable.append(div, profileNameDiv);
        rowsContainer = document.createElement('div');

        if(!isNew) {
          const enabled = !(await tab.managers.appNotificationsManager.isPeerLocalMuted({peerId, respectType: false}));
          notificationsSignal[1](enabled);

          renderComponent({
            element: rowsContainer,
            Component: () => (
              <>
                <Row>
                  <Row.CheckboxFieldToggle>
                    <CheckboxFieldTsx
                      signal={notificationsSignal}
                      toggle
                      onChange={() => tab.managers.appMessagesManager.togglePeerMute({peerId})}
                    />
                  </Row.CheckboxFieldToggle>
                  <Row.Title>{i18n('Notifications')}</Row.Title>
                  <Row.Subtitle>{i18n(notificationsSignal[0]() ? 'Checkbox.Enabled' : 'Checkbox.Disabled')}</Row.Subtitle>
                </Row>
              </>
            ),
            middleware: tab.middlewareHelper.get()
          });
        } else {
          const user = await tab.managers.appUsersManager.getUser(userId);
          renderComponent({
            element: rowsContainer,
            Component: () => (
              <Row>
                <Row.Icon icon="phone_filled" />
                <Row.Title>{user.phone ? <span dir="ltr">{formatUserPhone(user.phone)}</span> : i18n('MobileHidden')}</Row.Title>
                <Row.Subtitle>{
                  user.phone ?
                    i18n('Phone') :
                    i18n('MobileHiddenExceptionInfo', [new PeerTitle({peerId}).element])
                }</Row.Subtitle>
              </Row>
            ),
            middleware: tab.middlewareHelper.get()
          });
        }
      }

      tab.scrollable.append(wrapSolidComponent(() => (
        <Section noDelimiter>
          {rowsContainer}
        </Section>
      ), tab.middlewareHelper.get()));
    }

    if(!isNew) {
      const btnDelete = Button('btn-primary btn-transparent danger', {icon: 'delete', text: 'PeerInfo.DeleteContact'});

      attachClickEvent(btnDelete, () => {
        confirmDeleteContacts([peerId]).then(() => {
          const toggle = toggleDisability([btnDelete], true);

          tab.managers.appUsersManager.deleteContacts([userId]).then(() => {
            tab.close();
          }, () => {
            toggle();
          });
        }, noop);
      }, {listenerSetter: tab.listenerSetter});

      tab.scrollable.append(wrapSolidComponent(() => (
        <Section>
          {btnDelete}
        </Section>
      ), tab.middlewareHelper.get()));
    } else {
      // Only the contact itself is saved, so adding it is all there is to confirm.
      const btnAdd = ButtonCorner({icon: 'check', className: 'is-visible', ariaLabel: 'Save'});
      tab.content.append(btnAdd);

      attachClickEvent(btnAdd, async() => {
        const toggle = toggleDisability([btnAdd], true);

        try {
          const user = await tab.managers.appUsersManager.getUser(userId);
          await tab.managers.appUsersManager.addContact(userId, user.first_name, user.last_name ?? '', user.phone);
        } catch(error) {
          console.error(error);
          toastNew({langPackKey: 'Error.AnError'});
          toggle();
          return;
        }

        tab.close();
      }, {listenerSetter: tab.listenerSetter});
    }
  })());

  return null;
};

export default EditContact;
