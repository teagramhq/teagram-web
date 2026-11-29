// Keep startup callers away from the v1 dependency map until a link needs it.
const load = () => import('@helpers/loadFragmentLinksImpl');

// A failed chunk load is retried once.
export const loadFragmentLinks = () => load().catch(load).then(({loadFragmentLinksImpl}) => loadFragmentLinksImpl());
