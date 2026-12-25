import {execFileSync} from 'node:child_process';
import {createHash, createPublicKey} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {request as httpRequest} from 'node:http';
import {createServer} from 'node:https';
import type {Duplex} from 'node:stream';
import {expect, test} from '@playwright/test';
import {WebSocketServer} from 'ws';
import {clickWithPrivateAuthDiagnostics} from './privateAuthDiagnostics';
import {setupRegistrationMocks} from './registrationMocks';

async function startUnconfiguredWebOrigin(appPort: number, discovery: object) {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'teagram-unconfigured-invite-'));
  const privateKeyPath = join(temporaryDirectory, 'server-key.pem');
  const certificatePath = join(temporaryDirectory, 'server-cert.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', privateKeyPath,
    '-out', certificatePath,
    '-days', '1',
    '-subj', '/CN=web.teagram.io',
    '-addext', 'subjectAltName=DNS:web.teagram.io,DNS:server.teagram.io'
  ], {stdio: 'ignore'});

  const websocketServer = new WebSocketServer({noServer: true});
  const server = createServer({
    key: readFileSync(privateKeyPath),
    cert: readFileSync(certificatePath)
  }, (request, response) => {
    const host = (request.headers.host || '').replace(/:\d+$/, '');
    const url = new URL(request.url || '/', `https://${host}`);
    if(host === 'web.teagram.io' && url.pathname === '/teagram-config.json') {
      response.writeHead(404, {'cache-control': 'no-store', 'content-type': 'text/plain'});
      response.end('not configured');
      return;
    }
    if(host === 'server.teagram.io' && url.pathname === '/.well-known/teagramd/client') {
      response.writeHead(200, {
        'access-control-allow-origin': '*',
        'cache-control': 'no-store',
        'content-type': 'application/json'
      });
      response.end(JSON.stringify(discovery));
      return;
    }
    if(host !== 'web.teagram.io') {
      response.writeHead(404);
      response.end();
      return;
    }

    const upstream = httpRequest({
      host: 'localhost',
      port: appPort,
      method: request.method,
      path: request.url,
      headers: {...request.headers, host: `localhost:${appPort}`}
    }, (upstreamResponse) => {
      response.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
      upstreamResponse.pipe(response);
    });
    upstream.on('error', () => response.destroy());
    request.pipe(upstream);
  });
  server.on('upgrade', (request, socket: Duplex, head) => {
    const host = (request.headers.host || '').replace(/:\d+$/, '');
    const url = new URL(request.url || '/', `https://${host}`);
    if((host !== 'server.teagram.io' || url.pathname !== '/apiws') &&
      (host !== 'web.teagram.io' || url.pathname !== '/')) {
      socket.destroy();
      return;
    }
    websocketServer.handleUpgrade(request, socket, head, (client) => {
      client.on('error', () => {});
    });
  });
  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(18443, '127.0.0.1', resolveListen);
  });

  return {
    async close() {
      for(const client of websocketServer.clients) client.terminate();
      await new Promise<void>((resolveClose) => websocketServer.close(() => resolveClose()));
      await new Promise<void>((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
      rmSync(temporaryDirectory, {recursive: true, force: true});
    }
  };
}

const screenshotSizes: Record<string, {width: number, height: number}> = {
  'invite-friends-settings-entry': {width: 360, height: 723},
  'invite-friends-settings-entry-night': {width: 360, height: 723},
  'invite-friends-empty-list': {width: 360, height: 467},
  'invite-friends-loading': {width: 360, height: 467},
  'invite-friends-creating': {width: 360, height: 738},
  'invite-friends-created-link': {width: 520, height: 721},
  'invite-friends-created-link-night': {width: 520, height: 721},
  'invite-friends-created-link-phone': {width: 360, height: 761},
  'invite-friends-link-shown-once': {width: 520, height: 721},
  'invite-friends-after-copy': {width: 520, height: 721},
  'invite-friends-share-ready': {width: 520, height: 721},
  'invite-friends-share-ready-night': {width: 520, height: 721},
  'invite-friends-share-ready-phone': {width: 360, height: 761},
  'invite-friends-pending-row': {width: 360, height: 738},
  'invite-friends-all-row-states': {width: 360, height: 738},
  'invite-friends-all-row-states-night': {width: 360, height: 738},
  'invite-friends-row-menu': {width: 360, height: 738},
  'invite-friends-close-before-copy': {width: 520, height: 361},
  'invite-friends-revoke-menu-action': {width: 360, height: 738},
  'invite-friends-revoke-confirmation': {width: 520, height: 361},
  'invite-friends-revoke-failed': {width: 360, height: 738},
  'invite-friends-weekly-limit': {width: 360, height: 738},
  'invite-friends-weekly-limit-night': {width: 360, height: 738},
  'invite-friends-open-registration': {width: 360, height: 738},
  'invite-friends-list-failed': {width: 360, height: 427},
  'invite-friends-list-retried': {width: 360, height: 467},
  'invite-friends-create-failed': {width: 360, height: 738},
  'invite-friends-account-too-new': {width: 360, height: 467},
  'invite-registration-signed-in-confirm': {width: 520, height: 421},
  'v1-invite-popup-blocked-retry': {width: 720, height: 480},
  'invite-registration-add-failed': {width: 800, height: 600},
  'invite-registration-storage-unavailable': {width: 800, height: 600},
  'invite-registration-account-switch-failed': {width: 800, height: 600},
  'invite-registration-prefilled': {width: 520, height: 1061},
  'v1-invite-signup-prefilled': {width: 520, height: 1061},
  'v1-invite-open-registration-prefilled': {width: 520, height: 1061},
  'v1-invite-open-registration-restored': {width: 520, height: 1061},
  'invite-registration-prefilled-mobile': {width: 360, height: 761},
  'invite-registration-ready': {width: 520, height: 1061},
  'v1-invite-signup-ready': {width: 520, height: 1061},
  'invite-registration-refused': {width: 520, height: 1061},
  'invite-registration-invalid-local': {width: 520, height: 1061}
};

async function captureInviteState(page: import('@playwright/test').Page, testInfo: import('@playwright/test').TestInfo, name: string) {
  const size = screenshotSizes[name];
  if(size) {
    const current = page.viewportSize();
    if(current?.width !== size.width || current.height !== size.height) await page.setViewportSize(size);
  }
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({path, fullPage: false, animations: 'disabled', scale: 'css'});
  await testInfo.attach(name, {path, contentType: 'image/png'});
}

async function switchTheme(page: import('@playwright/test').Page, theme: 'day' | 'night') {
  await page.evaluate(async(name) => {
    // @ts-expect-error The Vite dev server resolves this browser-only module URL.
    const controller = (await import('/src/helpers/themeController.ts')).default;
    controller.applyTheme(controller.getTheme(name as 'day' | 'night'), document.documentElement);
    document.documentElement.classList.toggle('night', name === 'night');
  }, theme);
  await expect(page.locator('html')).toHaveClass(theme === 'night' ? /night/ : /^(?!.*night)/);
}

async function openInviteSettings(page: import('@playwright/test').Page) {
  // * the sign-in screen keeps taking clicks over the app until it is gone, and it stays up while the app's modules load
  await expect(page.locator('#auth-pages')).toHaveCount(0, {timeout: 30_000});
  await page.locator('.sidebar-tools-button').click();
  await page.getByRole('menuitem', {name: 'Settings', exact: true}).click();
  const inviteRow = page.getByText('Invite friends', {exact: true}).last();
  await expect(inviteRow).toBeVisible();
  await inviteRow.click({force: true});
  return inviteRow;
}

async function expectRejectedFragmentAtStartup(
  page: import('@playwright/test').Page,
  testInfo: import('@playwright/test').TestInfo,
  fragment: string,
  configuredDefault = false,
  allowSameOriginDecoder = false
) {
  const appOrigin = new URL(testInfo.project.use.baseURL as string).origin;
  const hmrOrigin = new URL(appOrigin);
  hmrOrigin.protocol = hmrOrigin.protocol === 'https:' ? 'wss:' : 'ws:';
  const unexpectedRequests: string[] = [];
  const discoveryRequests: string[] = [];
  const hashesAtDiscovery: string[] = [];
  if(configuredDefault) {
    await page.route('**/teagram-config.json', (route) => route.fulfill({json: {server: 'web.teagram.io'}}));
    await page.route('https://server.teagram.io/.well-known/teagramd/client', async(route) => {
      discoveryRequests.push(route.request().url());
      hashesAtDiscovery.push(await page.evaluate(() => location.hash));
      await route.fulfill({status: 404});
    });
  }
  page.on('request', (request) => {
    const url = new URL(request.url());
    const defaultDiscovery = configuredDefault && url.origin === 'https://server.teagram.io' && url.pathname === '/.well-known/teagramd/client';
    if((url.origin !== appOrigin && !defaultDiscovery) || (url.pathname === '/.well-known/teagramd/client' && !defaultDiscovery) ||
      url.pathname === '/api' || url.pathname === '/apiws' || url.pathname.startsWith('/api/')) {
      unexpectedRequests.push(url.href);
    }
    if(!allowSameOriginDecoder && (url.pathname === '/src/lib/fragmentLink.ts' || url.pathname === '/src/lib/fragmentLinks.ts')) {
      unexpectedRequests.push(url.href);
    }
  });
  page.on('websocket', (socket) => {
    const url = new URL(socket.url());
    if(url.origin !== hmrOrigin.origin || url.pathname !== '/' || !url.searchParams.has('token')) {
      unexpectedRequests.push(url.href);
    }
  });

  if(configuredDefault) {
    await page.goto('/?startupTest=baseline', {waitUntil: 'commit'});
    await expect(page.locator('.server-picker h1')).toHaveText('Could not start Teagram Web', {timeout: 100_000});
    const baselineDiscovery = [...discoveryRequests];
    expect(baselineDiscovery).toEqual(['https://server.teagram.io/.well-known/teagramd/client']);
    expect(hashesAtDiscovery).toEqual(['']);
    const baselineUnexpectedRequests = [...unexpectedRequests].sort();
    unexpectedRequests.length = 0;
    discoveryRequests.length = 0;
    hashesAtDiscovery.length = 0;
    await page.goto('about:blank');
    await page.goto(`/?startupTest=rejected${fragment}`, {waitUntil: 'commit'});
    await expect(page.locator('.server-picker h1')).toHaveText('Could not start Teagram Web', {timeout: 100_000});
    expect(discoveryRequests).toEqual(baselineDiscovery);
    expect(hashesAtDiscovery).toEqual(['']);
    expect(unexpectedRequests.sort()).toEqual(baselineUnexpectedRequests);
  } else {
    const readStartupSurface = () => page.evaluate(() => ({
      picker: document.querySelector('.server-picker h1')?.textContent || '',
      auth: !!document.querySelector('#auth-pages'),
      chats: getComputedStyle(document.querySelector('#page-chats')!).display !== 'none',
      activeServerId: (window as any).__TEAGRAM_ACTIVE_SERVER_ID__ || ''
    }));
    await page.goto('/?startupTest=baseline', {waitUntil: 'commit'});
    await expect.poll(async() => {
      const state = await readStartupSurface();
      return state.auth || state.chats;
    }, {timeout: 100_000}).toBeTruthy();
    const baselineSurface = await readStartupSurface();
    const baselineRequests = [...unexpectedRequests].sort();
    unexpectedRequests.length = 0;

    await page.goto('about:blank');
    await page.goto(`/${fragment}`, {waitUntil: 'commit'});
    await expect.poll(() => page.evaluate(() => location.hash), {timeout: 60_000}).toBe('');
    await expect.poll(readStartupSurface, {timeout: 100_000}).toEqual(baselineSurface);
    expect(unexpectedRequests.sort()).toEqual(baselineRequests);
  }
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
  expect(unexpectedRequests).toEqual([]);
}

test('cold startup asks before contacting a hosted profile server and clears the link on cancel', async({page}) => {
  const host = 'chat.example.org';
  const hostedProfile = '#~YQsL89lf9Nd0cL6ssQHDpNc';
  const requestsToHost: string[] = [];
  page.on('request', (request) => {
    if(new URL(request.url()).hostname === host) requestsToHost.push(request.url());
  });
  page.on('websocket', (socket) => {
    if(new URL(socket.url()).hostname === host) requestsToHost.push(socket.url());
  });

  await page.goto(`/${hostedProfile}`, {waitUntil: 'domcontentloaded'});

  const confirmation = page.getByRole('dialog', {name: 'Open link on another server'});
  await expect(confirmation.getByText(host, {exact: true})).toBeVisible({timeout: 60_000});
  await expect.poll(() => page.evaluate(() => location.hash)).toBe(hostedProfile);
  await expect(page.getByRole('textbox', {name: 'Server address'})).toHaveCount(0);
  expect(requestsToHost).toEqual([]);

  await confirmation.getByRole('button', {name: 'Cancel', exact: true}).click();

  await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
  await expect(confirmation).toHaveCount(0);
  expect(requestsToHost).toEqual([]);
});

for(const [kind, fragment] of [
  ['wrong-version', '#~A']
] as const) {
  test(`cold startup rejects ${kind} fragments without server traffic`, async({page}, testInfo) => {
    test.setTimeout(120_000);
    await expectRejectedFragmentAtStartup(page, testInfo, fragment);
  });
}

test('configured startup allows only the same-origin decoder request for malformed supported-header fragments', async({page}, testInfo) => {
  test.setTimeout(120_000);
  await expectRejectedFragmentAtStartup(page, testInfo, '#~QQ', true, true);
});

for(const [kind, fragment] of [
  ['malformed type-5 prefix', '#~RQ'],
  ['wrong-version', '#~A']
] as const) {
  test(`configured startup uses the normal start for rejected ${kind} fragments`, async({page}, testInfo) => {
    test.setTimeout(120_000);
    await expectRejectedFragmentAtStartup(page, testInfo, fragment, true, /^#~R[Q-Za-f]/.test(fragment));
  });
}

test('a rejected type-5 fragment clears before configured startup', async({page}) => {
  const discoveryRequests: string[] = [];
  let hashAtDiscovery: string | undefined;
  const invite = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
  await page.route('**/teagram-config.json', (route) => route.fulfill({json: {server: 'web.teagram.io'}}));
  await page.route('https://server.teagram.io/.well-known/teagramd/client', async(route) => {
    discoveryRequests.push(route.request().url());
    hashAtDiscovery = await page.evaluate(() => location.hash);
    await route.fulfill({status: 404});
  });

  await page.goto(`/${invite}`, {waitUntil: 'domcontentloaded'});

  await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
  await expect(page.locator('.server-picker h1')).toHaveText('Could not start Teagram Web');
  expect(discoveryRequests).toEqual(['https://server.teagram.io/.well-known/teagramd/client']);
  expect(hashAtDiscovery).toBe('');
  expect(discoveryRequests.join('')).not.toContain(invite.slice(2));
});

test('an existing user can retry an invite after a failure and blocked session storage', async({page}, testInfo) => {
  test.setTimeout(180_000);
  const baseURL = new URL(testInfo.project.use.baseURL as string);
  const inviteSecret = 'c'.repeat(64);
  const inviteURL = new URL('/invite', baseURL);
  inviteURL.hash = inviteSecret;

  await page.setViewportSize({width: 520, height: 720});
  await setupRegistrationMocks(page, testInfo, 'invite', false, false, false, false, undefined, {
    userInvitesEnabled: true,
    signInAsExistingUser: true,
    inviteLink: inviteURL.toString(),
    failSignedInInviteLookup: true
  });
  await page.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    (window as any).__failAccountSwitchForTest = false;
    Storage.prototype.setItem = function(key, value) {
      if(key === 'teagram-invite-secret' && new URL(location.href).searchParams.has('block-invite-storage')) {
        throw new DOMException('Storage unavailable', 'SecurityError');
      }
      if(key.endsWith('previous-account') && (window as any).__failAccountSwitchForTest) {
        throw new DOMException('Account switch failed', 'SecurityError');
      }
      setItem.call(this, key, value);
    };
  });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/?noWorker=1&noServiceWorker=1', {waitUntil: 'domcontentloaded'});

  const signInA = page.locator('#auth-pages');
  await signInA.getByRole('textbox', {name: 'Username'}).fill('invite_owner');
  await signInA.getByRole('button', {name: 'Next'}).click();
  await expect(page.locator('#page-chats')).toBeVisible({timeout: 30_000});

  await page.locator('.sidebar-tools-button').click();
  const settingsMenuItem = page.getByRole('menuitem', {name: 'Settings', exact: true});
  await expect(settingsMenuItem).toBeVisible();
  await settingsMenuItem.click();
  const inviteRow = page.getByText('Invite friends', {exact: true}).last();
  await expect(inviteRow).toBeVisible();
  await inviteRow.scrollIntoViewIfNeeded();
  await inviteRow.evaluate((element) => {
    const scrollable = element.closest('.scrollable') as HTMLElement | null;
    if(scrollable) scrollable.scrollTop = Math.max(0, scrollable.scrollTop - 110);
  });
  await captureInviteState(page, testInfo, 'invite-friends-settings-entry');
  await switchTheme(page, 'night');
  await captureInviteState(page, testInfo, 'invite-friends-settings-entry-night');
  await switchTheme(page, 'day');
  await inviteRow.click({force: true});

  await expect(page.getByText('Invites you create will appear here.')).toBeVisible({timeout: 30_000});
  await captureInviteState(page, testInfo, 'invite-friends-empty-list');
  await page.getByRole('button', {name: 'Create invite link'}).click();
  await expect(page.getByText('Invite link created', {exact: true})).toBeVisible();
  await expect(page.getByText('Teagram can\'t show this link again.')).toBeVisible();
  const createdDialog = page.getByRole('dialog', {name: 'Invite link created'});
  await expect(createdDialog).toHaveAttribute('aria-modal', 'true');
  const createdDialogTitle = await createdDialog.getAttribute('aria-labelledby');
  expect(createdDialogTitle).toBeTruthy();
  await expect(page.locator(`#${createdDialogTitle}`)).toHaveText('Invite link created');
  const createdDialogClose = createdDialog.locator('.popup-close');
  await expect(createdDialogClose).toHaveAttribute('aria-label', 'Close');
  const copyButton = createdDialog.getByRole('button', {name: 'Copy link', exact: true});
  await expect(copyButton).toBeFocused();
  const firstDialogButton = createdDialog.locator('button').first();
  const lastDialogButton = createdDialog.locator('button').last();
  await lastDialogButton.focus();
  await page.keyboard.press('Tab');
  await expect(firstDialogButton).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(lastDialogButton).toBeFocused();
  await captureInviteState(page, testInfo, 'invite-friends-created-link');
  await switchTheme(page, 'night');
  await captureInviteState(page, testInfo, 'invite-friends-created-link-night');
  await switchTheme(page, 'day');
  await page.setViewportSize({width: 360, height: 761});
  await captureInviteState(page, testInfo, 'invite-friends-created-link-phone');
  await page.setViewportSize({width: 520, height: 721});

  const createdLink = await page.evaluate(() => (window as any).__inviteLinkForTest as string);
  expect(createdLink).toBe(inviteURL.toString());
  await page.getByRole('button', {name: 'Copy link', exact: true}).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(createdLink);
  await captureInviteState(page, testInfo, 'invite-friends-copied-link');
  await expect(page.getByText('Link copied to clipboard', {exact: true})).not.toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Your invites', {exact: true})).toBeVisible();
  await captureInviteState(page, testInfo, 'invite-friends-with-pending-link');

  await page.setViewportSize({width: 800, height: 600});
  const failedInviteURL = new URL(createdLink);
  failedInviteURL.searchParams.set('fail-invite-lookup', '1');
  await page.goto(failedInviteURL.toString(), {waitUntil: 'domcontentloaded'});
  await expect(page.getByText('Couldn\'t add this account. Your invite is still available in this tab.', {exact: true})).toBeVisible({timeout: 30_000});
  await expect(page.locator('#page-chats')).toBeVisible();
  await captureInviteState(page, testInfo, 'invite-registration-add-failed');

  const blockedStorageURL = new URL(createdLink);
  blockedStorageURL.searchParams.set('block-invite-storage', '1');
  await page.goto(blockedStorageURL.toString(), {waitUntil: 'domcontentloaded'});
  await expect(page.getByText('This invite link creates a new account on', {exact: false})).toBeVisible({timeout: 30_000});
  await expect(page).toHaveURL(/\/invite(?:\?|$)/);
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
  await captureInviteState(page, testInfo, 'invite-registration-signed-in-confirm');
  await page.getByRole('button', {name: 'Add account'}).click();
  await expect(page.getByText('Invite storage is unavailable. Open the original invite link again to try again.', {exact: true})).toBeVisible({timeout: 30_000});
  await expect(page.locator('#page-chats')).toBeVisible();
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('teagram-invite-secret'))).toBeNull();
  await captureInviteState(page, testInfo, 'invite-registration-storage-unavailable');

  await page.goto(createdLink, {waitUntil: 'domcontentloaded'});
  await expect(page.getByText('This invite link creates a new account on', {exact: false})).toBeVisible({timeout: 30_000});
  await page.evaluate(() => (window as any).__failAccountSwitchForTest = true);
  await page.getByRole('button', {name: 'Add account'}).click();
  await expect(page.getByText('Couldn\'t add this account. Your invite is still available in this tab.', {exact: true})).toBeVisible({timeout: 30_000});
  await expect(page.locator('#page-chats')).toBeVisible();
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('teagram-invite-secret'))).toBe(inviteSecret);
  await captureInviteState(page, testInfo, 'invite-registration-account-switch-failed');

  await page.reload({waitUntil: 'domcontentloaded'});
  await expect(page.getByText('This invite link creates a new account on', {exact: false})).toBeVisible({timeout: 30_000});
  await page.getByRole('button', {name: 'Add account'}).click();

  const registration = page.locator('#auth-pages');
  await expect(registration.getByRole('textbox', {name: 'Username'})).toBeVisible({timeout: 30_000});
  await expect(page).toHaveURL(/account=2/);
  await expect(registration.locator('input[aria-label="Invite link or code"]')).toHaveValue(inviteSecret);
  await expect(registration.locator('input[aria-label="Username"]')).toBeFocused();
  await expect(registration.locator('#registration-invite-secret-status')).toHaveText('Filled in from your invite link.');
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('teagram-invite-secret'))).toBeNull();
  await captureInviteState(page, testInfo, 'invite-registration-prefilled');

  await page.setViewportSize({width: 360, height: 760});
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await captureInviteState(page, testInfo, 'invite-registration-prefilled-mobile');
  await page.setViewportSize({width: 800, height: 600});
  await registration.locator('input[aria-label="Username"]').fill('new_invite_user');
  await registration.locator('input[aria-label="Display name"]').fill('New Invite User');
  await registration.locator('input[aria-label="Password"]').fill('Teagram-Test-Password-123!');
  await registration.locator('input[aria-label="Confirm password"]').fill('Teagram-Test-Password-123!');
  await expect(registration.getByRole('button', {name: 'Create account'})).toBeEnabled();
  await captureInviteState(page, testInfo, 'invite-registration-ready');
  await registration.getByRole('button', {name: 'Create account'}).click();
  await expect(page.locator('#page-chats')).toBeVisible({timeout: 30_000});
  await captureInviteState(page, testInfo, 'invite-registration-complete');

  const calls = await page.evaluate(() => (window as any).__registrationCalls as Array<{
    method: string,
    params?: Record<string, unknown>
  }>);
  expect(calls.filter((call) => call.method.startsWith('auth.')).map((call) => call.method)).toEqual([
    'auth.sendCode', 'auth.signIn', 'auth.signUp'
  ]);
  expect(calls.find((call) => call.method === 'auth.signIn')?.params?.phone_code).toBe(inviteSecret);
  expect(JSON.stringify(calls.find((call) => call.method === 'auth.signUp')?.params)).not.toContain(inviteSecret);
  expect(await page.evaluate(() => location.hash)).toBe('');
  expect(await page.evaluate(() => new URL(location.href).searchParams.get('invite'))).toBeNull();
  expect(await page.evaluate(() => [localStorage, sessionStorage].map((storage) =>
    Array.from({length: storage.length}, (_, index) => storage.getItem(storage.key(index) || '')).join('\n')
  ).join('\n'))).not.toContain(inviteSecret);
});

test('wrong-version fragments do not request decoder chunks in a cold browser document', async({browser}, testInfo) => {
  const appOrigin = new URL(testInfo.project.use.baseURL as string).origin;
  const fixtureURL = new URL('/__fragment-link-loader-test', appOrigin);
  for(const fragment of ['#~A']) {
    const page = await browser.newPage();
    await page.route(fixtureURL.toString(), (route) => route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><head></head><body></body></html>'
    }));

    const linkChunkRequests: string[] = [];
    const externalRequests: string[] = [];
    page.on('request', (request) => {
      const requestURL = new URL(request.url());
      if(requestURL.origin !== appOrigin) externalRequests.push(request.url());
      if(request.resourceType() === 'script' && requestURL.origin === appOrigin &&
        (/loadFragmentLinksImpl/.test(requestURL.pathname) || /\/src\/lib\/fragmentLinks?\./.test(requestURL.pathname))) {
        linkChunkRequests.push(request.url());
      }
    });

    try {
      await page.goto(fixtureURL.toString(), {waitUntil: 'domcontentloaded'});
      await page.evaluate(async() => {
        // @ts-expect-error The Vite dev server resolves this browser-only module URL.
        const {loadFragmentLinks} = await import('/src/helpers/loadFragmentLinks.ts');
        (window as any).__loadFragmentLinksForTest = loadFragmentLinks;
      });
      linkChunkRequests.length = 0;
      externalRequests.length = 0;
      await page.evaluate((value) => {
        (window as any).__loadFragmentStatus = 'pending';
        void (window as any).__loadFragmentLinksForTest(value, true)
        .then(() => (window as any).__loadFragmentStatus = 'resolved')
        .catch(() => (window as any).__loadFragmentStatus = 'rejected');
      }, fragment);
      await expect.poll(async() => {
        if(linkChunkRequests.length) return 'requested';
        return page.evaluate(() => (window as any).__loadFragmentStatus);
      }).not.toBe('pending');
      expect(linkChunkRequests).toEqual([]);
      expect(externalRequests).toEqual([]);
      expect(await page.evaluate(() => (window as any).__loadFragmentStatus)).toBe('resolved');
    } finally {
      await page.close();
    }
  }
});

test('invalid v1 fragments stop cold startup before saved-server discovery or transport', async({browser}, testInfo) => {
  const appOrigin = new URL(testInfo.project.use.baseURL as string).origin;
  const appPort = new URL(appOrigin).port;
  const serverOriginURL = new URL(appOrigin);
  serverOriginURL.hostname = 'web.teagram.io';
  const serverOrigin = serverOriginURL.origin;
  const savedServerHost = 'invite-saved-server.invalid';

  for(const fragment of ['#~A', '#~Q!?tgWebAuthToken=must-not-be-imported']) {
    const page = await browser.newPage();
    const discoveryRequests: string[] = [];
    const websocketRequests: string[] = [];
    const rpcRequests: string[] = [];
    await page.addInitScript((host) => {
      localStorage.setItem('teagram.server-choice.v1', host);
      localStorage.setItem('teagram.active-server-id.v1', `custom-${'a'.repeat(64)}`);
    }, savedServerHost);
    page.on('request', (request) => {
      const requestURL = new URL(request.url());
      if(requestURL.pathname === '/.well-known/teagramd/client') discoveryRequests.push(request.url());
      if(['fetch', 'xhr'].includes(request.resourceType()) && requestURL.pathname !== '/teagram-config.json') {
        rpcRequests.push(request.url());
      }
      if(requestURL.hostname === savedServerHost && requestURL.pathname !== '/.well-known/teagramd/client') {
        rpcRequests.push(request.url());
      }
    });
    page.on('websocket', (socket) => {
      const socketURL = new URL(socket.url());
      const isDevServerSocket = socketURL.pathname === '/' && socketURL.port === appPort;
      if(!isDevServerSocket) {
        websocketRequests.push(socket.url());
      }
    });
    await page.route(`${serverOrigin}/**`, async(route) => {
      const requestURL = new URL(route.request().url());
      if(requestURL.pathname === '/teagram-config.json') {
        await route.fulfill({status: 404, contentType: 'text/plain', body: 'not configured'});
        return;
      }
      const localURL = new URL(`${requestURL.pathname}${requestURL.search}`, appOrigin).toString();
      await route.fetch({url: localURL}).then((response) => route.fulfill({response}));
    });
    await page.route(`https://${savedServerHost}/**`, async(route) => {
      discoveryRequests.push(route.request().url());
      await route.abort();
    });
    await page.routeWebSocket(/.*/, (socket) => {
      const socketURL = new URL(socket.url());
      const isDevServerSocket = socketURL.pathname === '/' && socketURL.port === appPort;
      if(!isDevServerSocket) {
        websocketRequests.push(socket.url());
      }
      socket.close();
    });

    try {
      await page.goto(`${serverOrigin}/?noWorker=1&noServiceWorker=1${fragment}`, {waitUntil: 'domcontentloaded'});
      await expect(page.getByRole('heading', {name: 'Choose your server'})).toBeVisible({timeout: 10_000});
      await expect(page.getByRole('alert')).toHaveCount(0);
      expect(discoveryRequests).toEqual([]);
      expect(websocketRequests).toEqual([]);
      expect(rpcRequests).toEqual([]);
    } finally {
      await page.close();
    }
  }
});

test('a default-server v1 invite opens sign-up and sends only its secret through invite auth', async({page}, testInfo) => {
  test.setTimeout(240_000);
  const inviteSecret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
  const fragment = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
  await page.setViewportSize({width: 520, height: 1061});
  await setupRegistrationMocks(page, testInfo, 'invite');
  await page.goto(`/?noWorker=1&noServiceWorker=1${fragment}`, {waitUntil: 'domcontentloaded'});

  const registration = page.locator('#auth-pages');
  const inviteField = registration.locator('input[aria-label="Invite link or code"]');
  await expect(inviteField).toHaveValue(inviteSecret, {timeout: 180_000});
  await expect(page).toHaveURL(/noServiceWorker=1$/);
  await expect(registration.locator('#registration-invite-secret-status')).toHaveText('Filled in from your invite link.');
  await captureInviteState(page, testInfo, 'v1-invite-signup-prefilled');

  await registration.locator('input[aria-label="Username"]').fill('new_v1_invite_user');
  await registration.locator('input[aria-label="Display name"]').fill('New V1 Invite User');
  await registration.locator('input[aria-label="Password"]').fill('Teagram-Test-Password-123!');
  await registration.locator('input[aria-label="Confirm password"]').fill('Teagram-Test-Password-123!');
  await expect(registration.getByRole('button', {name: 'Create account'})).toBeEnabled();
  await captureInviteState(page, testInfo, 'v1-invite-signup-ready');
  await registration.getByRole('button', {name: 'Create account'}).click();
  await expect(page.locator('#page-chats')).toBeVisible({timeout: 30_000});

  const authCalls = await page.evaluate(() => (window as any).__registrationCalls as Array<{
    method: string,
    params?: Record<string, unknown>
  }>);
  expect(authCalls.filter((call) => call.method.startsWith('auth.')).map((call) => call.method)).toEqual([
    'auth.sendCode', 'auth.signIn', 'auth.signUp'
  ]);
  expect(authCalls.find((call) => call.method === 'auth.signIn')?.params?.phone_code).toBe(inviteSecret);
  expect(JSON.stringify(authCalls.find((call) => call.method === 'auth.signUp')?.params)).not.toContain(inviteSecret);
  expect(await page.evaluate(() => location.hash)).toBe('');
  expect(await page.evaluate(() => new URL(location.href).searchParams.get('invite'))).toBeNull();
  expect(await page.evaluate(() => [localStorage, sessionStorage].map((storage) =>
    Array.from({length: storage.length}, (_, index) => storage.getItem(storage.key(index) || '')).join('\n')
  ).join('\n'))).not.toContain(inviteSecret);
});

test('popup sandbox renders the blocked account-tab retry prompt', async({page}, testInfo) => {
  test.setTimeout(180_000);
  await page.setViewportSize({width: 720, height: 480});
  await page.goto('/?popups=1', {waitUntil: 'domcontentloaded'});
  await expect.poll(() => page.evaluate(() => Boolean((window as any).popupSandbox)), {timeout: 30_000}).toBe(true);
  await page.evaluate(async() => {
    const sandbox = (window as any).popupSandbox;
    await sandbox.ready();
    await sandbox.open('privateUsernameInvite/blocked-tab');
  });

  const confirmation = page.locator('.popup-confirmation');
  await expect(confirmation.getByRole('button', {name: 'Add account'})).toBeVisible({timeout: 30_000});
  await expect(confirmation.getByText('Your browser blocked the new account tab. Confirm again to retry without losing this invite.', {exact: true})).toBeVisible();
  await page.getByRole('complementary', {name: 'Popup sandbox'}).getByRole('button', {name: '◂ Hide'}).click();
  await expect(page.getByRole('complementary', {name: 'Popup sandbox'})).toBeHidden();
  await captureInviteState(page, testInfo, 'v1-invite-popup-blocked-retry');

  await confirmation.getByRole('button', {name: 'Cancel'}).click();
});

for(const {priorServerChoice, noWorker, failBootProbe, registrationMode} of [
  {priorServerChoice: 'none', noWorker: true, failBootProbe: false},
  {priorServerChoice: 'custom', noWorker: true, failBootProbe: false},
  {priorServerChoice: 'custom', noWorker: false, failBootProbe: false},
  {priorServerChoice: 'default', noWorker: false, failBootProbe: true, registrationMode: 'open'}
] as const) {
  test(`an unconfigured web.teagram.io keeps a v1 invite through ${priorServerChoice} server selection${noWorker ? '' : ' with the production worker'}${failBootProbe ? ' after a failed boot probe' : ''}${registrationMode ? ' in open registration' : ''}`, async({page}, testInfo) => {
    test.setTimeout(240_000);
    const inviteSecret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    const fragment = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
    const appPort = Number(new URL(testInfo.project.use.baseURL as string).port);
    const spkiDer = createPublicKey(readFileSync(resolve('scripts/fixtures/private-mtproto-public.pem')))
    .export({type: 'spki', format: 'der'});
    const rsaSpki = spkiDer.toString('base64');
    const spkiFingerprint = createHash('sha256').update(spkiDer).digest('hex');
    const discovery = {
      version: 1,
      mtproto: {endpoint: 'server.teagram.io:443', dc_id: 2, rsa_spki: rsaSpki},
      websocket: {endpoint: 'wss://server.teagram.io/apiws'}
    };
    const originFixture = await startUnconfiguredWebOrigin(appPort, discovery);

    try {
      await page.setViewportSize({width: 520, height: 1061});
      await page.context().grantPermissions(['local-network-access'], {origin: 'https://web.teagram.io'});
      await setupRegistrationMocks(page, testInfo, 'invite', false, false, false, false, undefined, {
        allowedRequestOrigins: ['https://web.teagram.io'],
        allowedWebSocketEndpoints: ['wss://server.teagram.io/apiws', 'wss://web.teagram.io/'],
        ...(registrationMode ? {registrationMode} : {})
      });
      if(failBootProbe) {
        await page.addInitScript((endpoint) => {
          const NativeWebSocket = window.WebSocket;
          (window as any).__main4811_probe_count = 0;
          window.WebSocket = new Proxy(NativeWebSocket, {
            construct(target, args, newTarget) {
              if(args[0] === endpoint) {
                const count = (window as any).__main4811_probe_count + 1;
                (window as any).__main4811_probe_count = count;
                if(count === 1) throw new Error('Simulated failed startup probe');
              }
              return Reflect.construct(target, args, newTarget);
            }
          });
        }, discovery.websocket.endpoint);
      }
      await page.context().route('https://server.teagram.io/.well-known/teagramd/client', (route) => route.fulfill({
        status: 200,
        headers: {'access-control-allow-origin': '*'},
        json: discovery
      }));
      if(!noWorker) {
        await page.addInitScript(() => {
          const createObjectURL = URL.createObjectURL.bind(URL);
          URL.createObjectURL = (object) => {
            if(object instanceof Blob && object.type === 'application/javascript') {
              void object.text().then((source) => {
                if(source.includes('__TEAGRAM_ACTIVE_MTPROTO_TARGET__')) {
                  sessionStorage.setItem('__main4811_mtproto_worker_source', source);
                }
              });
            }
            return createObjectURL(object);
          };
        });
      }
      await page.addInitScript(({savedServerChoice, pin}) => {
        const key = '__main4811_document_count';
        sessionStorage.setItem(key, String(Number(sessionStorage.getItem(key) || '0') + 1));
        if(savedServerChoice) {
          localStorage.setItem('teagram.server-choice.v1', savedServerChoice);
          localStorage.setItem('teagram.active-server-id.v1', savedServerChoice === 'web.teagram.io' ? 'default' : `custom-${'a'.repeat(64)}`);
        }
        if(pin) {
          localStorage.setItem('teagram.server-pins.v1', JSON.stringify({'web.teagram.io': pin}));
        }
      }, {
        savedServerChoice: priorServerChoice === 'custom' ? 'custom.example.test' :
          priorServerChoice === 'default' ? 'web.teagram.io' : '',
        pin: failBootProbe ? {
          host: 'web.teagram.io',
          endpoint: 'wss://server.teagram.io/apiws',
          dc_id: 2,
          key_fingerprint: spkiFingerprint
        } : undefined
      });
      await page.goto(`https://web.teagram.io/?${noWorker ? 'noWorker=1&' : ''}noServiceWorker=1${fragment}`, {waitUntil: 'domcontentloaded'});

      const serverPicker = page.getByRole('heading', {name: 'Choose your server'});
      const inviteField = page.locator('#auth-pages input[aria-label="Invite link or code"]');
      if(failBootProbe) {
        await expect.poll(async() => {
          if(await serverPicker.isVisible()) return 'server-picker';
          return await page.evaluate(() => sessionStorage.getItem('__main4811_mtproto_worker_source') ? 'worker' : 'pending');
        }, {timeout: 30_000}).not.toBe('pending');
        if(await serverPicker.isVisible()) {
          await page.getByRole('textbox', {name: 'Server host'}).fill('web.teagram.io');
          await page.getByRole('button', {name: 'Continue'}).click();
        }
      } else {
        await expect(serverPicker).toBeVisible({timeout: 30_000});
      }
      expect(await page.evaluate(() => localStorage.getItem('teagram.server-choice.v1')))
      .toBe(priorServerChoice === 'custom' ? 'custom.example.test' :
        priorServerChoice === 'default' ? 'web.teagram.io' : null);
      if(!failBootProbe) {
        await page.getByRole('textbox', {name: 'Server host'}).fill('web.teagram.io');
        await page.getByRole('button', {name: 'Continue'}).click();
      }
      if(!failBootProbe) {
        const confirmation = page.getByRole('heading', {name: 'Confirm this server'});
        await expect(confirmation).toBeVisible();
        await page.getByRole('button', {name: 'Confirm and use this server'}).click();
      }

      await expect(inviteField).toHaveValue(inviteSecret, {timeout: 120_000});
      await expect(page.locator('#registration-invite-secret-status')).toHaveText('Filled in from your invite link.');
      await expect(page).toHaveURL(/noServiceWorker=1$/);
      expect(await page.evaluate(() => location.hash)).toBe('');
      expect(await page.evaluate(() => sessionStorage.getItem('__main4811_document_count'))).toBe('1');
      if(registrationMode === 'open') {
        const registration = page.locator('#auth-pages');
        await captureInviteState(page, testInfo, 'v1-invite-open-registration-prefilled');
        await registration.getByRole('button', {name: 'Sign in'}).click();
        await expect(registration.getByText('Sign in with your username', {exact: true})).toBeVisible();
        await page.waitForTimeout(1_000);
        await registration.getByRole('button', {name: 'Create account', exact: true}).click();
        await expect(inviteField).toHaveValue(inviteSecret);
        await captureInviteState(page, testInfo, 'v1-invite-open-registration-restored');
        const calls = await page.evaluate(() => (window as any).__registrationCalls as Array<{
          method: string,
          params?: Record<string, unknown>
        }>);
        expect(calls.some((call) => call.method === 'help.getAppConfig' && call.params?.registration_mode === 'open')).toBe(true);
      }
      if(failBootProbe) {
        await expect.poll(() => page.evaluate(() => (window as any).__main4811_probe_count), {timeout: 30_000}).toBe(2);
      }
      if(!noWorker) {
        await expect.poll(() => page.evaluate(() => sessionStorage.getItem('__main4811_mtproto_worker_source')),
          {timeout: 30_000}).toContain('__TEAGRAM_ACTIVE_MTPROTO_TARGET__');
        const workerSource = await page.evaluate(() => sessionStorage.getItem('__main4811_mtproto_worker_source') || '');
        const targetExpression = workerSource.match(/globalThis\.__TEAGRAM_ACTIVE_MTPROTO_TARGET__=JSON\.parse\(("(?:\\.|[^"])*")\)/);
        expect(targetExpression).not.toBeNull();
        const workerTarget = JSON.parse(JSON.parse(targetExpression![1]) as string);
        expect(workerTarget).toMatchObject({mode: 'private', endpoint: 'wss://server.teagram.io/apiws'});
      }
    } finally {
      await originFixture.close();
    }
  });
}

test('a v1 invite arriving while deployment config loads is captured before server selection', async({page}, testInfo) => {
  test.setTimeout(240_000);
  const inviteSecret = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
  const fragment = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
  const appPort = Number(new URL(testInfo.project.use.baseURL as string).port);
  const spkiDer = createPublicKey(readFileSync(resolve('scripts/fixtures/private-mtproto-public.pem')))
  .export({type: 'spki', format: 'der'});
  const discovery = {
    version: 1,
    mtproto: {endpoint: 'server.teagram.io:443', dc_id: 2, rsa_spki: spkiDer.toString('base64')},
    websocket: {endpoint: 'wss://server.teagram.io/apiws'}
  };
  const originFixture = await startUnconfiguredWebOrigin(appPort, discovery);
  let releaseConfig!: () => void;
  let configStarted!: () => void;
  const configGate = new Promise<void>((resolve) => { releaseConfig = resolve; });
  const configRequest = new Promise<void>((resolve) => { configStarted = resolve; });

  try {
    await page.setViewportSize({width: 520, height: 1061});
    await setupRegistrationMocks(page, testInfo, 'invite', false, false, false, false, undefined, {
      allowedRequestOrigins: ['https://web.teagram.io'],
      allowedWebSocketEndpoints: ['wss://server.teagram.io/apiws', 'wss://web.teagram.io/']
    });
    await page.route('https://web.teagram.io/teagram-config.json', async(route) => {
      configStarted();
      await configGate;
      await route.fulfill({status: 404, contentType: 'text/plain', body: 'not configured'});
    });
    await page.context().route('https://server.teagram.io/.well-known/teagramd/client', (route) => route.fulfill({
      status: 200,
      headers: {'access-control-allow-origin': '*'},
      json: discovery
    }));

    await page.goto('https://web.teagram.io/?noWorker=1&noServiceWorker=1', {waitUntil: 'domcontentloaded'});
    await configRequest;
    await page.evaluate((inviteFragment) => { location.hash = inviteFragment; }, fragment);
    await expect.poll(() => page.evaluate(() => location.hash), {timeout: 5_000}).toBe('');
    releaseConfig();

    await expect(page.getByRole('heading', {name: 'Choose your server'})).toBeVisible({timeout: 30_000});
    await page.getByRole('textbox', {name: 'Server host'}).fill('web.teagram.io');
    await page.getByRole('button', {name: 'Continue'}).click();
    await expect(page.getByRole('heading', {name: 'Confirm this server'})).toBeVisible();
    await page.getByRole('button', {name: 'Confirm and use this server'}).click();

    await expect(page.locator('#auth-pages input[aria-label="Invite link or code"]')).toHaveValue(inviteSecret, {timeout: 120_000});
    await expect(page.locator('#registration-invite-secret-status')).toHaveText('Filled in from your invite link.');
    await expect(page).toHaveURL(/noServiceWorker=1$/);
  } finally {
    releaseConfig();
    await originFixture.close();
  }
});

for(const [kind, fragment] of [
  ['malformed type-5 prefix', '#~RQ']
] as const) {
  test(`an unconfigured web.teagram.io keeps a rejected ${kind} link on the normal server selection start`, async({page}, testInfo) => {
    test.setTimeout(240_000);
    const appPort = Number(new URL(testInfo.project.use.baseURL as string).port);
    const rsaSpki = createPublicKey(readFileSync(resolve('scripts/fixtures/private-mtproto-public.pem')))
    .export({type: 'spki', format: 'der'}).toString('base64');
    const discovery = {
      version: 1,
      mtproto: {endpoint: 'server.teagram.io:443', dc_id: 2, rsa_spki: rsaSpki},
      websocket: {endpoint: 'wss://server.teagram.io/apiws'}
    };
    const originFixture = await startUnconfiguredWebOrigin(appPort, discovery);

    try {
      await setupRegistrationMocks(page, testInfo, 'invite', false, false, false, false, undefined, {
        allowedRequestOrigins: ['https://web.teagram.io'],
        allowedWebSocketEndpoints: ['wss://server.teagram.io/apiws', 'wss://web.teagram.io/']
      });
      await page.context().route('https://server.teagram.io/.well-known/teagramd/client', (route) => route.fulfill({
        status: 200,
        headers: {'access-control-allow-origin': '*'},
        json: discovery
      }));
      await page.addInitScript(() => {
        const key = '__main4811_document_count';
        sessionStorage.setItem(key, String(Number(sessionStorage.getItem(key) || '0') + 1));
      });
      await page.goto(`https://web.teagram.io/?noWorker=1&noServiceWorker=1${fragment}`, {waitUntil: 'domcontentloaded'});

      await expect(page.locator('#auth-pages')).toBeVisible({timeout: 30_000});
      await expect(page.getByRole('textbox', {name: 'Server address'})).toBeVisible();
      await expect(page.getByRole('button', {name: 'Create account'})).toBeVisible();
      await expect(page.getByRole('heading', {name: 'Choose your server'})).toHaveCount(0);
      expect(await page.evaluate(() => location.hash)).toBe('');
      expect(await page.evaluate(() => sessionStorage.getItem('__main4811_document_count'))).toBe('1');
    } finally {
      await originFixture.close();
    }
  });
}

test('a later route cancels a deferred startup fragment link', async({page}, testInfo) => {
  test.setTimeout(180_000);
  await setupRegistrationMocks(page, testInfo, 'invite', false, false, false, false, undefined, {
    signInAsExistingUser: true
  });
  await page.goto('/?noWorker=1&noServiceWorker=1', {waitUntil: 'domcontentloaded'});

  const signIn = page.locator('#auth-pages');
  await signIn.getByRole('textbox', {name: 'Username'}).fill('invite_owner');
  await signIn.getByRole('button', {name: 'Next'}).click();
  await expect(page.locator('#page-chats')).toBeVisible({timeout: 30_000});
  await expect(page.locator('.sidebar-tools-button')).toBeVisible({timeout: 90_000});

  // The app's own startup completion may land after this override and set 'ready' again. Note whether it has already
  // landed (startup completes once), then, if it has not, let it land before routing and hold 'starting' for the route.
  const {fragment, startupSettled} = await page.evaluate(async() => {
    const manager = (window as any).appImManager;
    const startupSettled = manager.startupLink.phase === 'ready';
    manager.startupLink.phase = 'starting';
    // @ts-expect-error The Vite dev server resolves this browser-only module URL.
    const {createFragmentLink, encodeFragmentLink} = await import('/src/lib/fragmentLink.ts');
    return {fragment: encodeFragmentLink(createFragmentLink({type: 1, username: 'stale_profile'})), startupSettled};
  });
  if(!startupSettled) {
    await expect.poll(() => page.evaluate(() => (window as any).appImManager.startupLink.phase), {timeout: 90_000}).toBe('ready');
    await page.evaluate(() => {
      (window as any).appImManager.startupLink.phase = 'starting';
    });
  }
  await page.evaluate((value) => {
    location.hash = value;
  }, fragment);
  await expect.poll(() => page.evaluate(() => (window as any).appImManager.startupLink.pending?.fragment)).toBe(fragment);

  await page.evaluate(() => {
    location.hash = '#/im';
  });
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/im');
  await page.evaluate(() => (window as any).appImManager.onFragmentLinksStartupReady());

  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/im');
  await expect.poll(() => page.evaluate(() => (window as any).appImManager.startupLink.pending)).toBeUndefined();
});

test('a refused invite keeps the registration details and shows the shared error', async({page}, testInfo) => {
  const baseURL = new URL(testInfo.project.use.baseURL as string);
  const inviteSecret = 'd'.repeat(64);
  const inviteURL = new URL('/invite', baseURL);
  inviteURL.hash = inviteSecret;

  await page.setViewportSize({width: 800, height: 600});
  await setupRegistrationMocks(page, testInfo, 'invite', false, false, false, false, undefined, {
    signUpError: 'INVITE_HASH_INVALID'
  });
  await page.goto(inviteURL.toString(), {waitUntil: 'domcontentloaded'});

  const registration = page.locator('#auth-pages');
  const usernameInput = registration.getByRole('textbox', {name: 'Username'});
  await expect(usernameInput).toBeVisible({timeout: 30_000});
  await usernameInput.fill('refused_invite_user');
  await registration.locator('input[aria-label="Display name"]').fill('Refused Invite User');
  await registration.locator('input[aria-label="Password"]').fill('Teagram-Test-Password-123!');
  await registration.locator('input[aria-label="Confirm password"]').fill('Teagram-Test-Password-123!');
  await test.step('submit refused invite and verify its rejection', async() => {
    await clickWithPrivateAuthDiagnostics(
      page,
      testInfo,
      registration.getByRole('button', {name: 'Create account'}),
      'registration-create-account',
      {tracked: false},
      'refused-invite-registration',
      undefined,
      async() => {
        const inviteField = registration.locator('input[aria-label="Invite link or code"]');
        await expect(inviteField).toBeFocused();
        await expect(inviteField).toHaveAttribute('aria-invalid', 'true');
        await expect(registration.locator('#registration-invite-secret-status')).toHaveText('This invite can\'t be used. Ask whoever invited you for a new one.');
        await expect(usernameInput).toHaveValue('refused_invite_user');
      }
    );
    await captureInviteState(page, testInfo, 'invite-registration-refused');
  });
});

test('captures enabled Next state before clicking', async({page}, testInfo) => {
  await page.setContent('<button type="button">Next</button>');
  await clickWithPrivateAuthDiagnostics(
    page,
    testInfo,
    page.getByRole('button', {name: 'Next', exact: true}),
    'server-selection-next',
    {tracked: false},
    'diagnostic-enabled-next'
  );

  const state = JSON.parse(readFileSync(testInfo.outputPath('safe-browser-state-diagnostic-enabled-next.json'), 'utf8'));
  expect(state).toMatchObject({
    action: 'server-selection-next',
    scenario: 'diagnostic-enabled-next',
    before: {button: {present: true, disabled: false, ariaDisabled: false}}
  });
});

test('captures auth state when a pre-click check fails', async({page}, testInfo) => {
  await page.setContent(`
    <input aria-label="Username" data-private-auth-app-config-state="pending" data-private-auth-has-valid-input="false">
    <button type="button" disabled>Next</button>
  `);
  page.setDefaultTimeout(1_000);

  const nextButton = page.getByRole('button', {name: 'Next', exact: true});
  let preClickCheckRan = false;
  const clickError = await clickWithPrivateAuthDiagnostics(
    page,
    testInfo,
    nextButton,
    'server-selection-next',
    {tracked: false},
    undefined,
    async() => {
      preClickCheckRan = true;
      await expect(nextButton).toBeEnabled({timeout: 100});
    }
  ).then((): undefined => undefined, (error: unknown): unknown => error);

  expect(preClickCheckRan).toBe(true);
  expect(clickError).toBeInstanceOf(Error);
  const state = JSON.parse(readFileSync(testInfo.outputPath('safe-browser-state.json'), 'utf8'));
  expect(state.after).toMatchObject({
    button: {present: true, disabled: true},
    appConfig: 'pending',
    validation: {username: {present: false, validity: 'empty', hasValidInput: false}}
  });
});

test('continues auth action and logs attachment error name when state write fails', async({page}, testInfo) => {
  await page.setContent('<button type="button" onclick="this.textContent=\'Clicked\'">Next</button>');
  const outputPath = testInfo.outputPath;
  const originalWarn = console.warn;
  const warnings: string[] = [];
  testInfo.outputPath = () => { throw Object.assign(new Error('safe state path unavailable'), {name: 'SystemError'}); };
  console.warn = (...args) => warnings.push(String(args[0]));

  try {
    await clickWithPrivateAuthDiagnostics(
      page,
      testInfo,
      page.getByRole('button', {name: 'Next', exact: true}),
      'server-selection-next',
      {tracked: false},
      'diagnostic-attachment-failure'
    );
  } finally {
    testInfo.outputPath = outputPath;
    console.warn = originalWarn;
  }

  await expect(page.getByRole('button', {name: 'Clicked', exact: true})).toBeVisible();
  expect(warnings).toContain('[private-auth-diagnostic] safe state attachment failed (SystemError)');
});

test('captures the auth card config request while it is pending', async({page}, testInfo) => {
  await setupRegistrationMocks(page, testInfo, 'open', false, false, false, false, undefined, {deferAppConfig: true});
  await page.goto('/?noWorker=1&noServiceWorker=1', {waitUntil: 'domcontentloaded'});

  const auth = page.locator('#auth-pages');
  const username = auth.getByRole('textbox', {name: 'Username'});
  await expect(username).toBeVisible({timeout: 30_000});
  await page.waitForFunction(() => (window as any).__registrationCalls?.some((call: {method: string}) => call.method === 'help.getAppConfig'));
  await expect(username).toHaveAttribute('data-private-auth-app-config-state', 'pending');
  await page.waitForFunction(() => typeof (window as any).__resolveAppConfigForTest === 'function');

  page.setDefaultTimeout(1_800);
  const clickPromise = clickWithPrivateAuthDiagnostics(
    page,
    testInfo,
    auth.getByRole('button', {name: 'Next', exact: true}),
    'server-selection-next',
    {tracked: false},
    'diagnostic-delayed-config'
  ).then((): undefined => undefined, (error: unknown): unknown => error);

  const readState = () => {
    try {
      return JSON.parse(readFileSync(testInfo.outputPath('safe-browser-state-diagnostic-delayed-config.json'), 'utf8'));
    } catch{
      return undefined;
    }
  };
  await expect.poll(() => readState()?.before?.appConfig, {timeout: 5_000}).toBe('pending');
  await page.evaluate(() => (window as any).__resolveAppConfigForTest());
  await expect(username).toHaveAttribute('data-private-auth-app-config-state', 'resolved');
  const clickError = await clickPromise;

  expect(clickError).toBeInstanceOf(Error);
  const state = readState();
  expect(state).toBeDefined();
  expect(state.before.appConfig).toBe('pending');
  expect(state.latest.appConfig).toBe('resolved');
  expect(state.after.appConfig).toBe('resolved');
});

test('persists the latest blocker while a disabled Next click waits', async({page}, testInfo) => {
  await page.setContent(`
    <input aria-label="Username" data-private-auth-app-config-state="pending" data-private-auth-has-valid-input="true">
    <button type="button" disabled>Next</button>
    <script>
      setTimeout(() => {
        const username = document.querySelector('input');
        username.dataset.privateAuthAppConfigState = 'resolved';
        username.dataset.privateAuthHasValidInput = 'false';
      }, 250);
    </script>
  `);
  page.setDefaultTimeout(1_500);

  const clickPromise = clickWithPrivateAuthDiagnostics(
    page,
    testInfo,
    page.getByRole('button', {name: 'Next', exact: true}),
    'server-selection-next',
    {tracked: false},
    'diagnostic-disabled-click'
  ).then((): undefined => undefined, (error: unknown): unknown => error);

  const readLatestValidity = () => {
    try {
      return JSON.parse(readFileSync(testInfo.outputPath('safe-browser-state-diagnostic-disabled-click.json'), 'utf8')).latest?.validation?.username?.hasValidInput;
    } catch{
      return undefined;
    }
  };
  await expect.poll(readLatestValidity, {timeout: 1_000}).toBe(false);
  const clickError = await clickPromise;

  expect(clickError).toBeInstanceOf(Error);
  const state = JSON.parse(readFileSync(testInfo.outputPath('safe-browser-state-diagnostic-disabled-click.json'), 'utf8'));
  expect(state.before).toMatchObject({appConfig: 'pending', validation: {username: {hasValidInput: true}}});
  expect(state.latest).toMatchObject({appConfig: 'resolved', validation: {username: {hasValidInput: false}}});
  expect(state.after).toMatchObject({appConfig: 'resolved', validation: {username: {hasValidInput: false}}});
});

test('preserves the last blocker when a page closes during a disabled Next click', async({page}, testInfo) => {
  await page.setContent(`
    <input aria-label="Username" data-private-auth-app-config-state="pending" data-private-auth-has-valid-input="true">
    <button type="button" disabled>Next</button>
    <script>
      setTimeout(() => {
        const username = document.querySelector('input');
        username.dataset.privateAuthAppConfigState = 'resolved';
        username.dataset.privateAuthHasValidInput = 'false';
      }, 250);
    </script>
  `);
  page.setDefaultTimeout(3_000);

  const clickPromise = clickWithPrivateAuthDiagnostics(
    page,
    testInfo,
    page.getByRole('button', {name: 'Next', exact: true}),
    'server-selection-next',
    {tracked: false},
    'diagnostic-disabled-click'
  ).then((): undefined => undefined, (error: unknown): unknown => error);

  const readLatestValidity = () => {
    try {
      return JSON.parse(readFileSync(testInfo.outputPath('safe-browser-state-diagnostic-disabled-click.json'), 'utf8')).latest?.validation?.username?.hasValidInput;
    } catch{
      return undefined;
    }
  };
  await expect.poll(readLatestValidity, {timeout: 1_000}).toBe(false);
  await page.close();
  const clickError = await clickPromise;

  expect(clickError).toBeInstanceOf(Error);
  const state = JSON.parse(readFileSync(testInfo.outputPath('safe-browser-state-diagnostic-disabled-click.json'), 'utf8'));
  expect(state.latest).toMatchObject({appConfig: 'resolved', validation: {username: {hasValidInput: false}}});
  expect(state.after).toBeUndefined();
  expect(state.finalCaptureFailure).toMatchObject({capture: 'unavailable', errorType: 'Error'});
});

test('a malformed invite is rejected locally without sending it to the server', async({page}, testInfo) => {
  await page.setViewportSize({width: 520, height: 1061});
  await setupRegistrationMocks(page, testInfo, 'invite');
  await page.goto('/?noWorker=1&noServiceWorker=1', {waitUntil: 'domcontentloaded'});
  const signIn = page.locator('#auth-pages');
  await expect(signIn.getByRole('textbox', {name: 'Username'})).toBeVisible({timeout: 30_000});
  await signIn.getByRole('button', {name: 'Create account'}).click();

  const registration = page.locator('#auth-pages');
  const inviteField = registration.locator('input[aria-label="Invite link or code"]');
  await registration.locator('input[aria-label="Username"]').fill('malformed_invite_user');
  await registration.locator('input[aria-label="Display name"]').fill('Malformed Invite User');
  await registration.locator('input[aria-label="Password"]').fill('Teagram-Test-Password-123!');
  await registration.locator('input[aria-label="Confirm password"]').fill('Teagram-Test-Password-123!');
  await inviteField.fill('not-a-complete-invite');
  await registration.getByRole('button', {name: 'Create account'}).click();

  await expect(inviteField).toBeFocused();
  await expect(inviteField).toHaveAttribute('aria-invalid', 'true');
  await expect(registration.locator('#registration-invite-secret-status')).toHaveText('That\'s not a complete invite link or code. Copy the whole link and paste it again.');
  await captureInviteState(page, testInfo, 'invite-registration-invalid-local');
  const calls = await page.evaluate(() => (window as any).__registrationCalls as Array<{method: string}>);
  expect(calls.some((call) => call.method === 'auth.signUp')).toBe(false);
  expect(calls.some((call) => call.method === 'auth.sendCode')).toBe(false);
});

test('share sends the invite through the browser share sheet and skips the close guard', async({page}, testInfo) => {
  const baseURL = new URL(testInfo.project.use.baseURL as string);
  const inviteURL = new URL('/invite', baseURL);
  inviteURL.hash = 'f'.repeat(64);

  await setupRegistrationMocks(page, testInfo, 'invite', false, false, false, false, undefined, {
    userInvitesEnabled: true,
    signInAsExistingUser: true,
    inviteLink: inviteURL.toString()
  });
  await page.addInitScript(() => {
    const calls: ShareData[] = (window as any).__inviteShareCalls = [];
    Object.defineProperty(navigator, 'canShare', {configurable: true, value: () => true});
    Object.defineProperty(navigator, 'share', {configurable: true, value: async(data: ShareData) => { calls.push(data); }});
  });
  await page.goto('/?noWorker=1&noServiceWorker=1', {waitUntil: 'domcontentloaded'});
  const signIn = page.locator('#auth-pages');
  await signIn.getByRole('textbox', {name: 'Username'}).fill('share_invite_owner');
  await signIn.getByRole('button', {name: 'Next'}).click();
  await expect(page.locator('#page-chats')).toBeVisible({timeout: 30_000});
  await openInviteSettings(page);
  await page.getByRole('button', {name: 'Create invite link'}).click();
  await expect(page.getByRole('button', {name: 'Share link'})).toBeVisible();
  await captureInviteState(page, testInfo, 'invite-friends-share-ready');
  await switchTheme(page, 'night');
  await captureInviteState(page, testInfo, 'invite-friends-share-ready-night');
  await switchTheme(page, 'day');
  await captureInviteState(page, testInfo, 'invite-friends-share-ready-phone');
  await page.setViewportSize({width: 520, height: 721});

  await page.getByRole('button', {name: 'Share link'}).click();
  await expect.poll(() => page.evaluate(() => ((window as any).__inviteShareCalls as ShareData[]).length)).toBe(1);
  const shared = await page.evaluate(() => (window as any).__inviteShareCalls[0] as ShareData);
  expect(shared.title).toBe('Teagram invite');
  expect(shared.url).toBe(inviteURL.toString());
  await page.keyboard.press('Escape');
  await expect(page.locator('.popup').filter({has: page.getByRole('button', {name: 'Copy link'})})).toHaveCount(0);
  await expect(page.getByText('Your invites', {exact: true})).toBeVisible();
});

test('invite settings handles loading, quota, keyboard revoke, and failures', async({page}, testInfo) => {
  const baseURL = new URL(testInfo.project.use.baseURL as string);
  const inviteSecret = 'e'.repeat(64);
  const inviteURL = new URL('/invite', baseURL);
  inviteURL.hash = inviteSecret;

  await page.setViewportSize({width: 520, height: 720});
  await setupRegistrationMocks(page, testInfo, 'invite', false, false, false, false, undefined, {
    userInvitesEnabled: true,
    signInAsExistingUser: true,
    inviteLink: inviteURL.toString(),
    inviteListDelay: 1200
  });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/?noWorker=1&noServiceWorker=1', {waitUntil: 'domcontentloaded'});
  const signIn = page.locator('#auth-pages');
  await signIn.getByRole('textbox', {name: 'Username'}).fill('invite_state_owner');
  await signIn.getByRole('button', {name: 'Next'}).click();
  await expect(page.locator('#page-chats')).toBeVisible({timeout: 30_000});

  await openInviteSettings(page);
  await expect(page.locator('[role="status"][aria-label="Please wait…"]')).toBeVisible();
  await captureInviteState(page, testInfo, 'invite-friends-loading');
  await expect(page.getByText('Invites you create will appear here.')).toBeVisible({timeout: 5000});
  await page.evaluate(() => ((window as any).__registrationMockOptions.inviteListDelay = 0));
  await captureInviteState(page, testInfo, 'invite-friends-empty-list');

  await page.evaluate(() => ((window as any).__registrationMockOptions.createInviteDelay = 1200));
  const createButton = page.getByRole('button', {name: 'Create invite link'});
  await createButton.focus();
  await page.keyboard.press('Enter');
  const creatingButton = page.getByRole('button', {name: 'Creating link…'});
  await expect(creatingButton).toBeDisabled();
  await captureInviteState(page, testInfo, 'invite-friends-creating');
  const copyButton = page.getByRole('button', {name: 'Copy link', exact: true});
  const createdPopup = page.locator('.popup').filter({has: copyButton});
  const closeConfirmation = page.locator('.popup-confirmation');
  await expect(copyButton).toBeVisible({timeout: 10_000});
  await expect(copyButton).toBeFocused();
  await captureInviteState(page, testInfo, 'invite-friends-link-shown-once');

  await copyButton.click();
  await expect(page.getByText('Link copied to clipboard', {exact: true})).toBeVisible();
  await captureInviteState(page, testInfo, 'invite-friends-after-copy');
  await expect(page.getByText('Link copied to clipboard', {exact: true})).not.toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Your invites', {exact: true})).toBeVisible();
  await expect(createdPopup).toHaveCount(0);
  await captureInviteState(page, testInfo, 'invite-friends-pending-row');

  await page.evaluate(() => ((window as any).__registrationMockOptions.createInviteDelay = 0));
  await createButton.click();
  await expect(copyButton).toBeVisible({timeout: 10_000});
  await page.keyboard.press('Escape');
  await expect(page.getByText('You haven\'t copied or shared this link.', {exact: false})).toBeVisible();
  await captureInviteState(page, testInfo, 'invite-friends-close-before-copy');
  await page.getByRole('button', {name: 'Close', exact: true}).last().click();
  await expect(page.getByText('Your invites', {exact: true})).toBeVisible();
  await expect(closeConfirmation).toHaveCount(0);
  await expect(createdPopup).toHaveCount(0);

  await page.setViewportSize({width: 360, height: 738});
  const pendingRow = page.getByRole('button', {name: /Not used yet/}).first();
  await pendingRow.click({button: 'right'});
  const revokeMenuItem = page.getByRole('menuitem', {name: 'Revoke link', exact: true});
  await expect(revokeMenuItem).toBeVisible();
  await captureInviteState(page, testInfo, 'invite-friends-row-menu');
  await revokeMenuItem.click();
  await captureInviteState(page, testInfo, 'invite-friends-revoke-menu-action');
  await expect(page.getByText('Nobody will be able to create an account with this link.', {exact: false})).toBeVisible();
  await captureInviteState(page, testInfo, 'invite-friends-revoke-confirmation');
  await page.getByRole('button', {name: 'Cancel'}).last().click();
  // the cancelled confirmation stays in the DOM while it hides, and its button also reads "Revoke link"
  await expect(page.getByText('Nobody will be able to create an account with this link.', {exact: false})).toHaveCount(0);

  await page.evaluate(() => {
    (window as any).__registrationMockOptions.revokeInviteError = 'NETWORK';
    const trail: string[] = [];
    (window as any).__revokeTrail = trail;
    const started = performance.now();
    const stamp = () => Math.round(performance.now() - started);
    const describe = (node: EventTarget | null) => node instanceof HTMLElement ? `${node.tagName}.${node.className}[${(node.innerText || '').slice(0, 30).replace(/\n/g, ' ')}]` : String(node);
    new MutationObserver((records) => records.forEach((record) => {
      record.addedNodes.forEach((node) => trail.push(`${stamp()} +${describe(node)}`));
      record.removedNodes.forEach((node) => trail.push(`${stamp()} -${describe(node)}`));
    })).observe(document.body, {childList: true, subtree: true});
    document.addEventListener('click', (event) => trail.push(`${stamp()} click ${describe(event.target)}`), true);
    document.addEventListener('keydown', (event) => trail.push(`${stamp()} key ${event.key} ${describe(event.target)}`), true);
  });
  await pendingRow.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', {name: 'Revoke link', exact: true}).click();
  await page.getByRole('button', {name: 'Revoke link', exact: true}).last().click();
  try {
    await expect(page.getByText('Couldn\'t revoke the link. Check your connection and try again.', {exact: true})).toBeVisible();
  } catch(error) {
    console.log('REVOKETRAIL', JSON.stringify(await page.evaluate(() => (window as any).__revokeTrail)).slice(0, 6000));
    console.log('REVOKEDIAG', JSON.stringify(await page.evaluate(() => ({
      popups: Array.from(document.querySelectorAll('.popup')).map((popup) => popup.className + ' | ' + (popup as HTMLElement).innerText.slice(0, 120)),
      toasts: Array.from(document.querySelectorAll('[class*="toast"]')).map((toast) => toast.className + ' | ' + (toast as HTMLElement).innerText.slice(0, 160)),
      rows: Array.from(document.querySelectorAll('[aria-haspopup="menu"]')).map((row) => (row as HTMLElement).innerText.slice(0, 80) + ' disabled=' + row.classList.contains('is-disabled'))
    }))));
    throw error;
  }
  await captureInviteState(page, testInfo, 'invite-friends-revoke-failed');
});

test('invite history shows every state without making old rows actionable', async({page}, testInfo) => {
  const now = Math.floor(Date.now() / 1000);
  await setupRegistrationMocks(page, testInfo, 'invite', false, false, false, false, undefined, {
    userInvitesEnabled: true,
    signInAsExistingUser: true,
    initialInvites: [
      {_: 'teagram.userInvite', id: '9101', state: 'pending', created_at: now - 3600, expires_at: now + 6 * 86_400},
      {_: 'teagram.userInvite', id: '9102', state: 'used', created_at: now - 86_400, expires_at: now + 6 * 86_400},
      {_: 'teagram.userInvite', id: '9103', state: 'expired', created_at: now - 8 * 86_400, expires_at: now - 86_400},
      {_: 'teagram.userInvite', id: '9104', state: 'revoked', created_at: now - 2 * 86_400, expires_at: now + 5 * 86_400}
    ],
    inviteQuota: 5,
    inviteWeeklyCount: 4
  });
  await page.goto('/?noWorker=1&noServiceWorker=1', {waitUntil: 'domcontentloaded'});
  const signIn = page.locator('#auth-pages');
  await signIn.getByRole('textbox', {name: 'Username'}).fill('invite_history_owner');
  await signIn.getByRole('button', {name: 'Next'}).click();
  await expect(page.locator('#page-chats')).toBeVisible({timeout: 30_000});
  await openInviteSettings(page);

  for(const state of ['Not used yet', 'Used', 'Expired', 'Revoked']) {
    await expect(page.getByText(state, {exact: true})).toBeVisible();
  }
  await expect(page.getByRole('button', {name: /Not used yet/})).toHaveCount(1);
  for(const state of ['Used', 'Expired', 'Revoked']) {
    await expect(page.getByRole('button', {name: new RegExp(state)})).toHaveCount(0);
  }
  await expect(page.getByText(/910[1-4]|[a-f]{64}/i)).toHaveCount(0);
  await captureInviteState(page, testInfo, 'invite-friends-all-row-states');
  await switchTheme(page, 'night');
  await captureInviteState(page, testInfo, 'invite-friends-all-row-states-night');
  await switchTheme(page, 'day');
});

test('invite settings enforces the weekly quota', async({page}, testInfo) => {
  await page.setViewportSize({width: 520, height: 720});
  await setupRegistrationMocks(page, testInfo, 'invite', false, false, false, false, undefined, {
    userInvitesEnabled: true,
    signInAsExistingUser: true,
    initialInvites: [{
      _: 'teagram.userInvite',
      id: '9002',
      state: 'pending',
      created_at: Math.floor(Date.now() / 1000) - 86_400,
      expires_at: Math.floor(Date.now() / 1000) + 6 * 86_400
    }],
    inviteQuota: 5,
    inviteWeeklyCount: 5,
    inviteNextAvailableAt: Math.floor(Date.now() / 1000) + 86_400
  });
  await page.goto('/?noWorker=1&noServiceWorker=1', {waitUntil: 'domcontentloaded'});
  const signIn = page.locator('#auth-pages');
  await signIn.getByRole('textbox', {name: 'Username'}).fill('invite_quota_owner');
  await signIn.getByRole('button', {name: 'Next'}).click();
  await expect(page.locator('#page-chats')).toBeVisible({timeout: 30_000});
  await openInviteSettings(page);

  await expect(page.getByText('You\'ve used all 5 invites for this week.', {exact: false})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Create invite link'})).toBeDisabled();
  await captureInviteState(page, testInfo, 'invite-friends-weekly-limit');
  await switchTheme(page, 'night');
  await captureInviteState(page, testInfo, 'invite-friends-weekly-limit-night');
  await switchTheme(page, 'day');
});

test('open registration disables invite creation and hides pending expiry', async({page}, testInfo) => {
  const now = Math.floor(Date.now() / 1000);
  await setupRegistrationMocks(page, testInfo, 'invite', false, false, false, false, undefined, {
    userInvitesEnabled: true,
    signInAsExistingUser: true,
    registrationMode: 'open',
    initialInvites: [{
      _: 'teagram.userInvite',
      id: '9201',
      state: 'pending',
      created_at: now - 3600,
      expires_at: now + 6 * 86_400
    }]
  });
  await page.goto('/?noWorker=1&noServiceWorker=1', {waitUntil: 'domcontentloaded'});
  const signIn = page.locator('#auth-pages');
  await signIn.getByRole('textbox', {name: 'Username'}).fill('open_invites_owner');
  await signIn.getByRole('button', {name: 'Next'}).click();
  await expect(page.locator('#page-chats')).toBeVisible({timeout: 30_000});
  await openInviteSettings(page);

  await expect(page.getByText('Anyone can create an account on this server now, so invites aren\'t needed.', {exact: true})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Create invite link'})).toBeDisabled();
  const pendingRow = page.getByRole('button', {name: /Not used yet/});
  await expect(pendingRow).toBeVisible();
  await expect(pendingRow).not.toContainText('left');
  await captureInviteState(page, testInfo, 'invite-friends-open-registration');
});

test('invite settings retries loading and explains create errors', async({page}, testInfo) => {
  await page.setViewportSize({width: 520, height: 720});
  await setupRegistrationMocks(page, testInfo, 'invite', false, false, false, false, undefined, {
    userInvitesEnabled: true,
    signInAsExistingUser: true,
    inviteListDelay: 0,
    listInvitesError: 'NETWORK',
    createInviteError: 'NETWORK'
  });
  await page.goto('/?noWorker=1&noServiceWorker=1', {waitUntil: 'domcontentloaded'});
  const signIn = page.locator('#auth-pages');
  await signIn.getByRole('textbox', {name: 'Username'}).fill('invite_errors_owner');
  await signIn.getByRole('button', {name: 'Next'}).click();
  await expect(page.locator('#page-chats')).toBeVisible({timeout: 30_000});
  await openInviteSettings(page);
  await expect(page.getByText('Couldn\'t load your invites.', {exact: true})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Try again'})).toBeVisible();
  await captureInviteState(page, testInfo, 'invite-friends-list-failed');

  await page.evaluate(() => {
    (window as any).__registrationMockOptions.listInvitesError = undefined;
  });
  await page.getByRole('button', {name: 'Try again'}).click();
  await expect(page.getByText('Invites you create will appear here.')).toBeVisible();
  await captureInviteState(page, testInfo, 'invite-friends-list-retried');

  await page.getByRole('button', {name: 'Create invite link'}).click();
  await expect(page.getByRole('alert')).toContainText('Couldn\'t create the link. Check your connection and try again.');
  await captureInviteState(page, testInfo, 'invite-friends-create-failed');

  await page.evaluate(() => ((window as any).__registrationMockOptions.createInviteError = 'USER_INVITE_ACCOUNT_TOO_NEW_WAIT_86400'));
  await page.getByRole('button', {name: 'Create invite link'}).click();
  await expect(page.getByText('New accounts can\'t create invites right away.', {exact: false})).toBeVisible();
  await captureInviteState(page, testInfo, 'invite-friends-account-too-new');
});

test('settings hides invite management when the server has not enabled invites', async({page}, testInfo) => {
  await setupRegistrationMocks(page, testInfo, 'invite', false, false, false, false, undefined, {
    signInAsExistingUser: true
  });
  await page.goto('/?noWorker=1&noServiceWorker=1', {waitUntil: 'domcontentloaded'});
  const signIn = page.locator('#auth-pages');
  await signIn.getByRole('textbox', {name: 'Username'}).fill('no_invites_owner');
  await signIn.getByRole('button', {name: 'Next'}).click();
  await expect(page.locator('#page-chats')).toBeVisible({timeout: 30_000});

  await page.locator('.sidebar-tools-button').click();
  await page.getByRole('menuitem', {name: 'Settings', exact: true}).click();
  await expect(page.getByText('Invite friends', {exact: true})).toHaveCount(0);
});
