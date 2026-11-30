import type AppSearchSuper from '@components/appSearchSuper';
import type {SearchSuperMediaType} from '@components/appSearchSuper';
import type SidebarSlider from '@components/slider';
import type AppSharedMediaTab from './sharedMediaTab';

type SharedMediaTabForSearch = Pick<AppSharedMediaTab, 'open' | 'isPrepared' | 'loadSidebarMedia' | 'setSearchTab' | 'searchSuper'> & {
  slider?: Pick<SidebarSlider, 'getHistory' | 'closeTabsUntilTab'>
};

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
  tab: SharedMediaTabForSearch,
  type: SearchSuperMediaType,
  applySearch: (searchSuper: AppSearchSuper) => void
) {
  await toggleSidebar();
  const slider = tab.slider;
  const history = slider?.getHistory?.();
  if(history?.includes(tab as AppSharedMediaTab)) {
    const selected = await slider.closeTabsUntilTab?.(tab as AppSharedMediaTab);
    if(!selected) {
      const {toastNew} = await import('@components/toast');
      toastNew({langPackKey: 'Error.AnError'});
      return;
    }
  }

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

export function replaceHistoryTab(historyTabIds: unknown[], previousTab: unknown, tab?: unknown) {
  const index = historyTabIds.indexOf(previousTab);
  if(index === -1) return -1;

  if(tab !== undefined) historyTabIds[index] = tab;
  else historyTabIds.splice(index, 1);

  return index;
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
