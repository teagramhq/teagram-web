export type SearchActions = {
  open: (focus?: boolean) => void;
  openWithPeerId: (peerId: PeerId) => void;
  openWithArchive: () => void;
  close: () => void;
}

export type SearchInitResult = {
  open: (focus?: boolean) => Promise<boolean>;
  openWithPeerId: (peerId: PeerId) => Promise<boolean>;
  openWithArchive: () => Promise<boolean>;
  close: () => Promise<boolean>;
}

export function createSearchLoadErrorHandler(
  logError: (error: unknown) => void,
  showError: () => void
) {
  return (error: unknown) => {
    logError(error);
    showError();
  };
}

export function createSearchInitResult(
  loadSearch: () => Promise<SearchActions>,
  onLoadError: (error: unknown) => void
): SearchInitResult {
  const run = (action: (search: SearchActions) => void) => {
    return loadSearch()
    .then((search) => {
      action(search);
      return true;
    })
    .catch((error) => {
      onLoadError(error);
      return false;
    });
  };

  return {
    open: (focus = true) => run(({open}) => open(focus)),
    openWithPeerId: (peerId) => run(({openWithPeerId}) => openWithPeerId(peerId)),
    openWithArchive: () => run(({openWithArchive}) => openWithArchive()),
    close: () => run(({close}) => close())
  };
}

export function bindSearchInputFocus(input: HTMLInputElement, initSearch: () => SearchInitResult) {
  let isLoading = false;
  let isLoaded = false;

  const loadSearch = () => {
    if(isLoading || isLoaded) return;

    isLoading = true;
    void initSearch().open(false).then((success) => {
      isLoading = false;
      if(!success) return;

      isLoaded = true;
      input.removeEventListener('focus', loadSearch);
      input.removeEventListener('input', loadSearch);
    });
  };

  input.addEventListener('focus', loadSearch);
  input.addEventListener('input', loadSearch);
}

export function replaySearchQuery(query: string, replay: (query: string) => void) {
  if(query) replay(query);
}
