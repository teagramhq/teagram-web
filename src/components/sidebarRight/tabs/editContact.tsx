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
import showBirthdayPopup, {suggestUserBirthday} from '@components/popups/birthday';
import {pickAvatarAndUpload} from '@components/avatarEdit';
import confirmationPopup from '@components/confirmationPopup';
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

    let canSuggestBirthday = false;

    // Tracks the personal/suggest photo section so it can be re-rendered in place
    // after the personal photo is set/suggested/reset.
    let photoSectionContainer: HTMLElement | undefined;

    // Built as a function (not inline) so it can be re-rendered in place after the
    // personal photo is set/reset — e.g. dropping the "Reset" button + flipping
    // "Update Photo" back to "Set Photo" once the custom photo is removed.
    async function buildPhotoSection(): Promise<HTMLElement> {
      const [user, fullUser] = await Promise.all([
        tab.managers.appUsersManager.getUser(userId),
        tab.managers.appProfileManager.getProfile(userId)
      ]);
      const hasPersonal = !!fullUser?.personal_photo;
      const firstName = user.first_name || '';

      const btnSetPhoto = Button('btn-primary btn-transparent', {
        icon: 'cameraadd',
        text: hasPersonal ? 'UserInfo.UpdatePhotoFor' : 'UserInfo.SetPhotoFor',
        textArgs: [firstName]
      });
      attachClickEvent(btnSetPhoto, () => {
        pickAvatarAndUpload({
          managers: tab.managers,
          mode: {userId},
          onUploaded: () => {
            toastNew({langPackKey: 'UserInfo.PhotoSetToast', langPackArguments: [firstName]});
            refreshPhotoSection();
          }
        });
      }, {listenerSetter: tab.listenerSetter});

      const btnSuggestPhoto = Button('btn-primary btn-transparent', {
        icon: 'edit',
        text: 'UserInfo.SuggestPhotoFor',
        textArgs: [firstName]
      });
      attachClickEvent(btnSuggestPhoto, () => {
        pickAvatarAndUpload({
          managers: tab.managers,
          mode: {userId, suggest: true},
          onUploaded: () => {
            toastNew({langPackKey: 'UserInfo.PhotoSuggestedToast', langPackArguments: [firstName]});
            refreshPhotoSection();
          }
        });
      }, {listenerSetter: tab.listenerSetter});

      let btnResetPhoto: HTMLElement;
      if(hasPersonal) {
        btnResetPhoto = Button('btn-primary btn-transparent danger', {
          icon: 'delete',
          text: 'UserInfo.RemovePersonalPhoto'
        });
        attachClickEvent(btnResetPhoto, async() => {
          try {
            await confirmationPopup({
              titleLangKey: 'UserInfo.ResetCustomPhoto',
              descriptionLangKey: 'UserInfo.ResetCustomPhotoDescription',
              button: {langKey: 'Reset', isDanger: true}
            });
          } catch{ return; }
          await tab.managers.appProfileManager.uploadContactProfilePhoto({userId, save: true});
          toastNew({langPackKey: 'UserInfo.PhotoResetToast'});
          refreshPhotoSection();
        }, {listenerSetter: tab.listenerSetter});
      }

      return wrapSolidComponent(() => (
        <Section caption="UserInfo.CustomPhotoHelp">
          {btnSetPhoto}
          {btnSuggestPhoto}
          {btnResetPhoto}
        </Section>
      ), tab.middlewareHelper.get());
    }

    async function refreshPhotoSection() {
      const old = photoSectionContainer;
      if(!old?.isConnected) return;
      // Force-refetch the full user before rebuilding: right after a set/suggest/reset
      // the cached full user is stale (re-populated by the updateUser local update with
      // the old personal_photo), so getProfile() alone would keep the wrong Set/Update
      // label + Reset-button visibility. refreshFullPeer drops the cache + refetches.
      await tab.managers.appProfileManager.refreshFullPeer(peerId);
      if(!old.isConnected) return; // tab closed while the fresh profile loaded
      const fresh = await buildPhotoSection();
      if(!old.isConnected) return;
      old.replaceWith(fresh);
      photoSectionContainer = fresh;
    }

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

          const fullUser = await tab.managers.appProfileManager.getProfile(userId);
          canSuggestBirthday = !fullUser?.birthday;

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
                {canSuggestBirthday && (
                  <Row
                    clickable={() => {
                      showBirthdayPopup({
                        suggestForPeer: peerId,
                        onSave: (it) => suggestUserBirthday(userId, it)
                      });
                    }}
                  >
                    <Row.Icon icon="gift_filled" />
                    <Row.Title>{i18n('SuggestBirthdayRow')}</Row.Title>
                  </Row>
                )}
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
      photoSectionContainer = await buildPhotoSection();
      tab.scrollable.append(photoSectionContainer);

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
