// Only the link builders: the link chunk behind `loadFragmentLinks` also opens links, which reaches the whole app.
const load = () => import('@lib/fragmentLinkBuild');

// A failed chunk load is retried once.
export const loadFragmentLinkBuilders = () => load().catch(load);
