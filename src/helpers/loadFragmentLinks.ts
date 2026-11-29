// Startup code reaches everything v1 fragment links need beyond the encoder through this one lazy chunk, so
// the chat list pays for a single dynamic import instead of one per feature. Worker code must not import it.
export async function loadFragmentLinks() {
  try {
    return await import('@lib/fragmentLinks');
  } catch{
    return import('@lib/fragmentLinks');
  }
}
