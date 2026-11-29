// Worker code must not import this module.
export async function loadFragmentLinksImpl() {
  try {
    return await import('@lib/fragmentLinks');
  } catch{
    return import('@lib/fragmentLinks');
  }
}
