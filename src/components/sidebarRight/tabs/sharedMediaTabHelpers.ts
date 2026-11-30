import type AppSearchSuper from '@components/appSearchSuper';
import type {SearchSuperMediaType} from '@components/appSearchSuper';
import type AppSharedMediaTab from './sharedMediaTab';

export async function openThenPrepareSharedMediaTab(
  openTab: () => Promise<unknown>,
  prepare: () => Promise<void>
) {
  await openTab();
  await prepare();
}

export async function applyAfterProfilePreparation<T>(preparation: Promise<T>, applyProfile: () => void) {
  const result = await preparation;
  applyProfile();
  return result;
}

export async function prepareSharedMediaTabForSearch(
  toggleSidebar: () => Promise<unknown>,
  tab: Pick<AppSharedMediaTab, 'open' | 'isPrepared' | 'loadSidebarMedia' | 'setSearchTab' | 'searchSuper'>,
  type: SearchSuperMediaType,
  applySearch: (searchSuper: AppSearchSuper) => void
) {
  await toggleSidebar();
  await tab.open();
  if(!tab.isPrepared) await tab.open();
  if(!tab.isPrepared) {
    const {toastNew} = await import('@components/toast');
    toastNew({langPackKey: 'Error.AnError'});
    return;
  }

  tab.setSearchTab(type);
  await tab.loadSidebarMedia(true);
  applySearch(tab.searchSuper);
}

export async function openStoryAlbumTab(
  toggleSidebar: () => Promise<unknown>,
  tab: Pick<AppSharedMediaTab, 'open' | 'isPrepared' | 'loadSidebarMedia' | 'setSearchTab' | 'searchSuper'>,
  albumId: number
) {
  await prepareSharedMediaTabForSearch(
    toggleSidebar,
    tab,
    'stories',
    (searchSuper) => searchSuper.storiesSetAlbum(albumId)
  );
}

export function openSharedMediaTabIfNeeded(
  sidebarWasHidden: boolean,
  historyTabIds: readonly unknown[],
  tab: Pick<AppSharedMediaTab, 'open' | 'isPrepared'>
) {
  if(!sidebarWasHidden) return;

  if(!historyTabIds.length || (historyTabIds[historyTabIds.length - 1] === tab && !tab.isPrepared)) {
    return tab.open();
  }
}
