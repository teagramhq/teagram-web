export type SearchActions = {
  open: (focus?: boolean) => void;
  openWithPeerId: (peerId: PeerId) => void;
  close: () => void;
}

export type SearchInitResult = SearchActions;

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
    void loadSearch().then(action).catch(onLoadError);
  };

  return {
    open: (focus = true) => run(({open}) => open(focus)),
    openWithPeerId: (peerId) => run(({openWithPeerId}) => openWithPeerId(peerId)),
    close: () => run(({close}) => close())
  };
}

export function bindSearchInputFocus(input: HTMLInputElement, initSearch: () => SearchInitResult) {
  input.addEventListener('focus', () => initSearch().open(false), {once: true});
}

export function replaySearchQuery(query: string, replay: (query: string) => void) {
  if(query) replay(query);
}
