import type {Page} from '@playwright/test';

// The card drawn before the app has the same controls, so wait until it has given way to the app's own.
export async function waitForAppSignInCard(page: Page, serverHost?: string) {
  await page.waitForFunction((host) => (!host || (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ === host) &&
    !!document.querySelector('#auth-flow-root') && document.querySelectorAll('#auth-pages').length === 1,
  serverHost, {timeout: 90_000});
}
