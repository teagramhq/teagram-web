import type {Page} from '@playwright/test';

/**
 * Logs the account session a tab is opened in, as the slider tab reads it: the tab's account, whether its session
 * ended, whether a switch to another account is pending, and which of the two refuses an open. Numbers and
 * booleans only; the log line is read in the CI job output.
 */
export async function logSessionLeavingState(page: Page, label: string) {
  const state = await page.evaluate(() => (window as any).sessionLeavingState?.() ?? 'unavailable').catch(() => 'unavailable');
  console.info(`[session-leaving] ${label} ${JSON.stringify(state)}`);
  return state;
}
