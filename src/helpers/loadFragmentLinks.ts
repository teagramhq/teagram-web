// Startup code reaches everything v1 fragment links need beyond the encoder through this one lazy chunk, so
// the chat list pays for a single dynamic import instead of one per feature. Worker code must not import it.
const load = () => import('@lib/fragmentLinks');

// A failed chunk load is retried once.
export const loadFragmentLinks = () => load().catch(load);
