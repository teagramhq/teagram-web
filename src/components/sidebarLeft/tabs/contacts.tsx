import {Component, createEffect, createSignal, lazy, onCleanup, onMount, Show} from 'solid-js';
import appDialogsManager from '@lib/appDialogsManager';
import InputSearch from '@components/inputSearch';
import {IS_MOBILE} from '@environment/userAgent';
import {canFocus} from '@helpers/dom/canFocus';
import windowSize from '@helpers/windowSize';
import ButtonCorner from '@components/buttonCorner';
import ButtonIcon from '@components/buttonIcon';
import {replaceButtonIcon} from '@components/button';
import {attachClickEvent} from '@helpers/dom/clickEvent';
import showCreateContactPopup from '@components/popups/createContact';
import SortedUserList from '@components/sortedUserList';
import {getMiddleware} from '@helpers/middleware';
import replaceContent from '@helpers/dom/replaceContent';
import rootScope from '@lib/rootScope';
import {useAppSettings} from '@stores/appSettings';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import type {AppContactsTab, AppContactsTabOptions} from '@components/solidJsTabs/tabs';

type PendingContextMenu = {
  peerId: string,
  clientX: number,
  clientY: number,
  ctrlKey: boolean,
  shiftKey: boolean
};

const ContactsFeatureList = lazy(() => import('./contactsFeatureList'));

const Contacts: Component = () => {
  const [tab] = useSuperTab<typeof AppContactsTab>();

  const middlewareHelperLoad = getMiddleware();
  const [query, setQuery] = createSignal('');
  // * by last seen until switched, and then the way it was switched to on the next visit too
  const [appSettings, setAppSettings] = useAppSettings();
  const sortMode = () => appSettings.contactsSortMode;
  const [enhanced, setEnhanced] = createSignal(sortMode() === 'name');

  let inputSearch: InputSearch;
  let sortedUserList: SortedUserList;
  let listsContainer: HTMLDivElement;
  let pendingContextMenu: PendingContextMenu;
  let pendingFocusPeerId: string;

  const openContacts = (searchQuery?: string) => {
    middlewareHelperLoad.clean();
    const middleware = middlewareHelperLoad.get();
    tab.scrollable.onScrolledBottom = null;
    listsContainer.replaceChildren();

    tab.managers.appUsersManager.getContactsPeerIds(searchQuery, undefined, 'online').then((contacts) => {
      if(!middleware()) return;

      sortedUserList = createList();

      let renderPage = () => {
        const pageCount = windowSize.height / 56 * 1.25 | 0;
        const arr = contacts.splice(0, pageCount);

        arr.forEach((peerId) => sortedUserList.add(peerId));

        if(!contacts.length) {
          renderPage = undefined;
          tab.scrollable.onScrolledBottom = null;
        }
      };

      renderPage();
      tab.scrollable.onScrolledBottom = () => {
        if(renderPage) renderPage();
        else tab.scrollable.onScrolledBottom = null;
      };

      replaceContent(listsContainer, sortedUserList.list);
    });
  };

  const createList = () => {
    const list = new SortedUserList({
      managers: tab.managers,
      middleware: tab.middlewareHelper.get()
    });
    list.list.id = 'contacts';
    list.list.classList.add('contacts-container');
    appDialogsManager.setListClickListener({
      list: list.list,
      autonomous: true
    });
    list.list.addEventListener('contextmenu', (event) => {
      const target = event.target as HTMLElement;
      const row = target.closest<HTMLElement>('.chatlist-chat');
      if(!row?.dataset.peerId || enhanced()) return;

      event.preventDefault();
      pendingContextMenu = {
        peerId: row.dataset.peerId,
        clientX: event.clientX,
        clientY: event.clientY,
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey
      };
      setEnhanced(true);
    }, {capture: true});
    list.list.addEventListener('focusin', (event) => {
      const target = event.target as HTMLElement;
      const row = target.closest<HTMLElement>('.chatlist-chat');
      if(!row?.dataset.peerId || enhanced()) return;

      pendingFocusPeerId = row.dataset.peerId;
      setEnhanced(true);
    });
    list.list.addEventListener('wheel', () => setEnhanced(true), {passive: true});
    list.list.addEventListener('touchstart', () => setEnhanced(true), {passive: true});
    return list;
  };

  // * tdesktop's button: it shows the order it switches to, not the one that is on
  const sortButton = ButtonIcon('sort_name sidebar-header-right', {noRipple: true, ariaLabel: 'AccDescrContactSorting'});
  createEffect(() => {
    replaceButtonIcon(sortButton, sortMode() === 'online' ? 'sort_name' : 'sort_online');
  });
  attachClickEvent(sortButton, () => {
    setAppSettings('contactsSortMode', sortMode() === 'online' ? 'name' : 'online');
    setEnhanced(true);
  }, {listenerSetter: tab.listenerSetter});
  sortButton.addEventListener('pointerenter', () => setEnhanced(true));
  sortButton.addEventListener('focusin', () => setEnhanced(true));

  onMount(() => {
    tab.container.id = 'contacts-container';

    const btnAdd = ButtonCorner({icon: 'add', className: 'is-visible', ariaLabel: 'AddContact'});
    tab.content.append(btnAdd);

    attachClickEvent(btnAdd, () => {
      showCreateContactPopup();
    }, {listenerSetter: tab.listenerSetter});

    inputSearch = new InputSearch({
      placeholder: 'Search',
      onChange: (value) => {
        setQuery(value);
        if(!enhanced()) openContacts(value);
      }
    });

    tab.listenerSetter.add(rootScope)('contacts_update', async(userId) => {
      if(enhanced() || !sortedUserList) return;

      const isContact = await tab.managers.appUsersManager.isContact(userId);
      const peerId = userId.toPeerId();
      if(isContact) sortedUserList.add(peerId);
      else sortedUserList.delete(peerId);
    });

    tab.title.replaceWith(inputSearch.container);

    listsContainer = document.createElement('div');
    tab.scrollable.append(listsContainer);
    tab.header.append(sortButton);
    if(!enhanced()) openContacts();

    // Focusing while the tab is still sliding in scrolls it, so the field waits
    // for the tab to be on screen — the promise the slider resolves for it.
    tab.shown.then(() => {
      // a link that names the sort button points at it rather than at the field
      if((tab.payload as AppContactsTabOptions)?.highlight === 'sort') {
        void import('@lib/settingsSearch/highlight').then(({flashControl}) => {
          flashControl(sortButton, tab.middlewareHelper.get());
        });
        return;
      }

      if(IS_MOBILE || !canFocus(true)) return;
      inputSearch.input.focus();
    });
  });

  onCleanup(() => {
    middlewareHelperLoad.clean();
    sortedUserList?.clear();
  });

  return <Show when={enhanced()}>
    <ContactsFeatureList
      query={query()}
      sortMode={sortMode()}
      pendingContextMenu={pendingContextMenu}
      pendingFocusPeerId={pendingFocusPeerId}
      onEnhancedReady={() => {
        sortedUserList?.clear();
        listsContainer.replaceChildren();
        listsContainer.hidden = true;
        pendingContextMenu = undefined;
        pendingFocusPeerId = undefined;
      }}
    />
  </Show>;
};

export default Contacts;
