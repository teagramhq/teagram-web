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

export async function prepareSharedMediaTabForSearch(
  toggleSidebar: () => Promise<unknown>,
  tab: Pick<AppSharedMediaTab, 'ensureRendered' | 'setSearchTab' | 'searchSuper'>,
  type: SearchSuperMediaType,
  applySearch: (searchSuper: AppSearchSuper) => void
) {
  await toggleSidebar();
  await tab.ensureRendered();
  tab.setSearchTab(type);
  applySearch(tab.searchSuper);
}

export async function openStoryAlbumTab(
  toggleSidebar: () => Promise<unknown>,
  tab: Pick<AppSharedMediaTab, 'ensureRendered' | 'setSearchTab' | 'searchSuper'>,
  albumId: number
) {
  await prepareSharedMediaTabForSearch(
    toggleSidebar,
    tab,
    'stories',
    (searchSuper) => searchSuper.storiesSetAlbum(albumId)
  );
}
