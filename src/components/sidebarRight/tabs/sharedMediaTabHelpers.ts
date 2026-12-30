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

export function replaceHistoryTab(historyTabIds: unknown[], previousTab: unknown, tab?: unknown) {
  const index = historyTabIds.indexOf(previousTab);
  if(index === -1) return -1;

  if(tab !== undefined) historyTabIds[index] = tab;
  else historyTabIds.splice(index, 1);

  return index;
}

export function openSharedMediaTabIfNeeded(
  sidebarWasHidden: boolean,
  historyTabIds: readonly unknown[],
  tab: Pick<AppSharedMediaTab, 'openFromSidebarToggle' | 'isPrepared'>
) {
  if(!sidebarWasHidden) return;

  if(!historyTabIds.length || (historyTabIds[historyTabIds.length - 1] === tab && !tab.isPrepared)) {
    return tab.openFromSidebarToggle();
  }
}
