import type {Page} from '@playwright/test';

const listFailureLines = new WeakMap<Page, string[]>();

/** Keeps the invite tab's list-failure log lines of this page, from the moment it is called. */
export function watchInviteListFailures(page: Page) {
  if(listFailureLines.has(page)) return;
  const lines: string[] = [];
  listFailureLines.set(page, lines);
  page.on('console', (message) => {
    const text = message.text();
    if(text.includes('list failed') && lines.length < 8) lines.push(text.slice(0, 240));
  });
}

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

/**
 * Logs whether the invite screen mounted after its row was clicked: how many "Invite friends" labels there are,
 * which one the spec's `.last()` locator reaches (its tag and class names, and whether it sits in the left
 * column), and how many loading statuses are up a moment later. Counts, tags and class names only.
 */
export async function logInviteTabMount(page: Page, label: string) {
  await page.waitForTimeout(600);
  const state = await page.evaluate(() => {
    const labels = [...document.querySelectorAll<HTMLElement>('*')].filter((element) =>
      element.childElementCount === 0 && element.textContent?.trim() === 'Invite friends');
    const last = labels[labels.length - 1];
    return {
      labelCount: labels.length,
      lastTag: last?.tagName.toLowerCase() ?? null,
      lastClasses: last ? [...last.classList].slice(0, 8) : [],
      lastInLeftColumn: last ? !!last.closest('#column-left, .sidebar-left') : false,
      // * the registration mock records every account manager call that reached the proxy, by method name
      managerCalls: (() => {
        const counts: Record<string, number> = {};
        for(const call of ((window as any).__registrationCalls ?? []) as Array<{method: string}>) {
          const method = String(call.method).replace(/^appAccountManager\./, '');
          if(method === 'listUserInvites' || method === 'createUserInvite' || method === 'revokeUserInvite') {
            counts[method] = (counts[method] ?? 0) + 1;
          }
        }
        return counts;
      })(),
      loadingStatusCount: document.querySelectorAll('[role="status"][aria-label="Please wait…"]').length,
      // * the type of the rejection that failed the list, read from the failed state's attribute
      listErrorTypes: [...document.querySelectorAll<HTMLElement>('[data-list-error]')].map((element) => element.dataset.listError ?? ''),
      // * the failed list renders a status without the loading label: a refused or rejected load shows here
      statusCount: document.querySelectorAll('[role="status"]').length,
      unlabelledStatusCount: [...document.querySelectorAll('[role="status"]')].filter((element) => !element.getAttribute('aria-label')).length,
      tabTitlesOpen: [...document.querySelectorAll<HTMLElement>('.sidebar-slider-item, .tabs-tab')].filter((element) =>
        element.textContent?.includes('Invite friends')).length
    };
  }).catch(() => 'unavailable');
  console.info(`[invite-mount] ${label} ${JSON.stringify({...(typeof state === 'object' ? state : {}), listFailures: listFailureLines.get(page) ?? []})}`);
  return state;
}
