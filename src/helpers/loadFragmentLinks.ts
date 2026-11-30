// Keep startup callers away from the v1 dependency map until a link needs it.
const load = () => import('@helpers/loadFragmentLinksImpl');
const loadDecoder = () => import('@lib/fragmentLink');

// A failed chunk load is retried once.
function loadFragmentLinkBundle() {
  return load().catch(load).then(({loadFragmentLinksImpl}) => loadFragmentLinksImpl());
}

type FragmentLinksModule = Awaited<ReturnType<typeof loadFragmentLinkBundle>>;

export function loadFragmentLinks(): ReturnType<typeof loadFragmentLinkBundle>;
export function loadFragmentLinks(fragment: string, isDefaultServer: boolean): Promise<FragmentLinksModule | undefined>;
export function loadFragmentLinks(fragment?: string, isDefaultServer?: boolean) {
  if(fragment === undefined) return loadFragmentLinkBundle();

  const loadDecoderWithRetry = () => loadDecoder().catch(loadDecoder);
  return loadDecoderWithRetry().then(({decodeFragmentLink, FragmentLinkError}) => {
    let link;
    try {
      link = decodeFragmentLink(fragment);
    } catch(error) {
      if(error instanceof FragmentLinkError) return;
      throw error;
    }

    if(link.host || !isDefaultServer) return;
    return loadFragmentLinkBundle();
  });
}
