import {Component, onCleanup} from 'solid-js';
import ContactsList from '@components/sidebarLeft/contactsList';
import ContactsSelection from '@components/contactsSelection';
import attachContactsContextMenu from '@components/sidebarLeft/contactsContextMenu';
import type {DialogsSelectionList} from '@components/dialogsSelectionBase';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import type {AppContactsTab} from '@components/solidJsTabs/tabs';
import type {ContactsSortMode} from '@appManagers/utils/users/sortContacts';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

type PendingContextMenu = {
  peerId: string,
  clientX: number,
  clientY: number,
  ctrlKey: boolean,
  shiftKey: boolean
};

const ContactsFeatureList: Component<{
  query: string,
  sortMode: ContactsSortMode,
  pendingContextMenu?: PendingContextMenu,
  pendingFocusPeerId?: string,
  onEnhancedReady: () => void
}> = (props) => {
  const [tab] = useSuperTab<typeof AppContactsTab>();

  let contactsList: DialogsSelectionList;
  let observer: MutationObserver;
  const selection = new ContactsSelection({
    managers: tab.managers,
    getHeader: () => tab.header,
    getSortedList: () => contactsList,
    getDialogKey: (element) => element.dataset.peerId.toPeerId(),
    listContainer: tab.scrollable.container
  });
  onCleanup(() => selection.cleanup());

  const onList = (list: DialogsSelectionList) => {
    contactsList = list;
    hotReloadGuard.appDialogsManager.setListClickListener({
      list: list.list,
      autonomous: true,
      selection
    });
    attachContactsContextMenu({
      list: list.list,
      selection,
      listenerSetter: tab.listenerSetter
    });

    const showWhenReady = () => {
      const pending = props.pendingContextMenu;
      if(pending) {
        const row = [...list.list.querySelectorAll<HTMLElement>('.chatlist-chat')].find((item) => {
          return item.dataset.peerId === pending.peerId;
        });
        if(!row) return false;

        row.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: pending.clientX,
          clientY: pending.clientY,
          ctrlKey: pending.ctrlKey,
          shiftKey: pending.shiftKey
        }));
      } else if(props.pendingFocusPeerId) {
        const row = [...list.list.querySelectorAll<HTMLElement>('.chatlist-chat')].find((item) => {
          return item.dataset.peerId === props.pendingFocusPeerId;
        });
        if(!row) return false;

        row.focus();
      } else if(!list.list.querySelector('.chatlist-chat')) {
        return false;
      }

      observer.disconnect();
      props.onEnhancedReady();
      return true;
    };

    observer = new MutationObserver(showWhenReady);
    observer.observe(list.list, {childList: true, subtree: true});
    showWhenReady();
  };

  onCleanup(() => observer?.disconnect());

  return (
    <ContactsList
      managers={tab.managers}
      query={props.query}
      sortMode={props.sortMode}
      scrollable={tab.scrollable.container}
      indexContainer={tab.content}
      selection={selection}
      ref={onList}
    />
  );
};

export default ContactsFeatureList;
