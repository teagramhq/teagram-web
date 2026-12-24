import {createPublicKey, generateKeyPairSync} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {waitForAppSignInCard} from './appSignInCard';
import {expect, test} from '@playwright/test';
import type {Page, TestInfo} from '@playwright/test';
import {captureState, seedPriorAccountUserId} from './registrationMocks';

const SERVER_HOST = 'second-server.example.test';
const INVITE_SECRET = 'b'.repeat(64);
const PASSWORD = 'Teagram-Test-Password-123!';
const TEXT_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz-._:';

// the app loads only once a server is connected, and the dev server compiles it then
test.describe.configure({timeout: 240_000});

function encodeHostedInviteFragment(host: string, secret: string) {
  let hostValue = BigInt(0);
  for(const character of host) hostValue = hostValue * BigInt(40) + BigInt(TEXT_ALPHABET.indexOf(character) + 1);
  const hostBytes: number[] = [];
  while(hostValue > BigInt(0)) {
    hostBytes.unshift(Number(hostValue & BigInt(255)));
    hostValue >>= BigInt(8);
  }
  const payload = Buffer.from([0x65, hostBytes.length, ...hostBytes, ...Buffer.from(secret, 'hex')]);
  return `#~${payload.toString('base64url')}`;
}

async function saveServerChoice(page: Page) {
  await page.addInitScript((host) => {
    if(!localStorage.getItem('teagram.server-choice.v1')) localStorage.setItem('teagram.server-choice.v1', host);
  }, SERVER_HOST);
}

async function setupCustomRegistrationPage(page: Page, testInfo: TestInfo, accountNumber = 1, seedPriorAccount = false, startupFragment?: string) {
  const pageErrors: string[] = [];

  const appOrigin = new URL(testInfo.project.use.baseURL as string);
  appOrigin.hostname = 'web.teagram.io';
  appOrigin.protocol = 'https:';
  const appOriginString = appOrigin.origin;
  const publicKey = createPublicKey(readFileSync(resolve('scripts/fixtures/private-mtproto-public.pem')));
  const rsaSpki = publicKey.export({type: 'spki', format: 'der'}).toString('base64');
  let discovery = JSON.stringify({
    version: 1,
    mtproto: {endpoint: `${SERVER_HOST}:2443`, dc_id: 2, rsa_spki: rsaSpki},
    websocket: {endpoint: `wss://${SERVER_HOST}:2443/apiws`}
  });

  await page.context().route('**/*', async(route) => {
    try {
      const url = new URL(route.request().url());
      if(url.origin === appOriginString && url.pathname === '/private-worker-fixture.js') {
        await route.fulfill({
          status: 200,
          contentType: 'text/javascript',
          body: 'import {captured} from "./private-worker-context.js";postMessage(captured);'
        });
      } else if(url.origin === appOriginString && url.pathname === '/private-worker-context.js') {
        await route.fulfill({
          status: 200,
          contentType: 'text/javascript',
          body: 'import {getActiveServerId,readWorkerMtprotoTarget,scopeServerDatabaseName} from "/src/config/serverContext.ts";export const captured={serverId:getActiveServerId(),commonDatabase:scopeServerDatabaseName("tweb-common"),target:readWorkerMtprotoTarget()};'
        });
      } else if(url.origin === appOriginString) {
        url.protocol = 'http:';
        url.hostname = 'localhost';
        const response = await route.fetch({url: url.toString(), maxRetries: 1});
        if(url.pathname === '/') {
          const headers = await response.headers();
          headers['content-security-policy'] = "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:";
          await route.fulfill({response, headers});
        } else {
          await route.fulfill({response});
        }
      } else if(url.hostname === SERVER_HOST && url.pathname === '/.well-known/teagramd/client') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: {'Access-Control-Allow-Origin': '*'},
          body: discovery
        });
      } else {
        await route.abort();
      }
    } catch(error) {
      if(error instanceof Error && /Test ended|disposed/i.test(error.message)) return;
      throw error;
    }
  });
  await page.context().routeWebSocket(/.*/, (socket) => {
    const url = new URL(socket.url());
    if((url.hostname === SERVER_HOST && url.pathname === '/apiws') || url.hostname === 'web.teagram.io') return;
    socket.close();
  });

  await page.context().addInitScript((registrationMode) => {
    Object.defineProperty(window, 'apiManagerProxy', {
      configurable: true,
      set(proxy: any) {
        delete (window as any).apiManagerProxy;
        (window as any).apiManagerProxy = proxy;
        const invoke = proxy.invoke.bind(proxy);
        const calls: Array<{method: string, params?: Record<string, unknown>}> =
          ((window as any).__customRegistrationCalls = []);
        const user = {_ : 'user', id: 8282, username: 'second_server_user'};

        proxy.invoke = (type: string, payload: any, ...args: any[]) => {
          if(type === 'manager' && payload?.name === 'apiManager') {
            if(payload.method === 'logOut') {
              localStorage.setItem('__customManagerLogOuts', String(Number(localStorage.getItem('__customManagerLogOuts') || 0) + 1));
            }

            if(payload.method === 'getAppConfig') {
              calls.push({method: 'help.getAppConfig', params: {registration_mode: registrationMode}});
              return Promise.resolve({registration_mode: registrationMode});
            }

            if(payload.method === 'invokeApi') {
              const [method, params] = payload.args;
              calls.push({method, params});
              if(method === 'auth.logOut') {
                localStorage.setItem('__customAuthLogOuts', String(Number(localStorage.getItem('__customAuthLogOuts') || 0) + 1));
                return Promise.resolve({_ : 'auth.loggedOut'});
              }
              switch(method) {
                case 'auth.sendCode':
                  return Promise.resolve({
                    _: 'auth.sentCode',
                    phone_code_hash: 'mock-registration-code-hash',
                    type: {_ : 'auth.sentCodeTypeApp', length: 5},
                    timeout: 60
                  });
                case 'auth.signIn':
                  return Promise.resolve({_ : 'auth.authorizationSignUpRequired'});
                case 'auth.signUp':
                  return Promise.resolve({_ : 'auth.authorization', user});
              }
            }

            if(payload.method === 'setUser') {
              calls.push({method: 'apiManager.setUser', params: {isNewAccount: payload.args?.[1]}});
              const safeCalls = calls.map((call) => call.method === 'auth.signIn' && call.params ? {
                ...call,
                params: {...call.params, phone_code: '[redacted]'}
              } : call);
              localStorage.setItem('__customRegistrationCallSnapshot', JSON.stringify(safeCalls));
              return invoke(type, payload, ...args);
            }
          }

          if(type === 'manager' && payload?.name === 'passwordManager' && payload.method === 'updateSettings') {
            calls.push({method: 'account.updatePasswordSettings', params: payload.args[0]});
            return Promise.resolve(true);
          }

          return invoke(type, payload, ...args);
        };
      }
    });
  }, 'invite');

  if(seedPriorAccount) await seedPriorAccountUserId(page, 8282);
  const accountQuery = accountNumber === 1 ? '' : `account=${accountNumber}&`;
  page.on('pageerror', (error) => pageErrors.push(error.message));
  // a second account uses the server the browser has saved: the card offers no other one
  if(accountNumber !== 1) await saveServerChoice(page);
  await page.goto(`${appOriginString}/?${accountQuery}noWorker=1&noServiceWorker=1${startupFragment || ''}`, {waitUntil: 'domcontentloaded'});
  if(accountNumber !== 1) {
    await page.getByRole('dialog', {name: 'Confirm this server'}).getByRole('button', {name: 'Confirm', exact: true}).click({timeout: 30_000});
    await waitForAppSignInCard(page, SERVER_HOST);
    const auth = page.locator('#auth-pages');
    await expect(auth.getByRole('button', {name: 'Use another server'})).toHaveCount(0);
    await auth.getByRole('button', {name: 'Create account'}).click({timeout: 90_000});
  }
  if(accountNumber !== 1 || startupFragment) return {
    pageErrors,
    getDiscovery: () => discovery,
    setDiscovery: (value: string) => { discovery = value; }
  };
  expect(await page.evaluate(() => isSecureContext && !!crypto.subtle)).toBe(true);

  // a first visit is on Teagram's server, which this fixture leaves unreachable
  await page.getByRole('button', {name: 'Use another server'}).click({timeout: 30_000});
  const hostInput = page.getByRole('textbox', {name: 'Server address'});
  await expect(hostInput).toHaveValue('', {timeout: 30_000});
  await expect(page.locator('.input-field-placeholder')).toHaveText('your.server.host');
  await expect(page.getByRole('button', {name: 'Create account', exact: true})).toBeVisible();

  const workerContext = await page.evaluate(async({helperUrl, workerUrl, serverId, target}) => {
    const {createPrivateWorkerBlobURL} = await import(helperUrl);
    const blobUrl = await createPrivateWorkerBlobURL(workerUrl, serverId, target);
    return await new Promise((resolve, reject) => {
      const worker = new Worker(blobUrl, {type: 'module'});
      const timeout = setTimeout(() => {
        worker.terminate();
        URL.revokeObjectURL(blobUrl);
        reject(new Error('private worker did not report its startup context'));
      }, 10_000);
      worker.addEventListener('message', (event) => {
        clearTimeout(timeout);
        worker.terminate();
        URL.revokeObjectURL(blobUrl);
        resolve(event.data);
      }, {once: true});
      worker.addEventListener('error', (event) => {
        clearTimeout(timeout);
        worker.terminate();
        URL.revokeObjectURL(blobUrl);
        reject(new Error(event.message));
      }, {once: true});
    });
  }, {
    helperUrl: `${appOriginString}/src/helpers/createPrivateWorkerBlobURL.ts`,
    workerUrl: `${appOriginString}/private-worker-fixture.js`,
    serverId: 'custom-' + 'b'.repeat(64),
    target: {mode: 'private', endpoint: `wss://${SERVER_HOST}:2443/apiws`}
  });
  expect(workerContext).toEqual({
    serverId: 'custom-' + 'b'.repeat(64),
    commonDatabase: 'tweb-custom-' + 'b'.repeat(64) + '-common',
    target: {mode: 'private', endpoint: `wss://${SERVER_HOST}:2443/apiws`}
  });
  await hostInput.fill('unreachable-server.example.test');
  await page.getByRole('button', {name: 'Create account', exact: true}).click();
  await expect(page.getByRole('alert')).toHaveText('Could not connect to this server. Check the address and your connection, then try again.');

  await hostInput.fill(SERVER_HOST);
  await page.getByRole('button', {name: 'Create account', exact: true}).click();

  const confirm = page.getByRole('dialog');
  await expect(confirm.getByText(SERVER_HOST, {exact: true})).toBeVisible();
  await expect(confirm.getByText('Server fingerprint')).toBeVisible();
  await expect(confirm.getByText(/Whoever runs this server can read your messages/)).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('teagram.server-pins.v1') || '{}'))).toEqual({});
  await confirm.getByRole('button', {name: 'Confirm', exact: true}).click();

  await expect(page.getByRole('dialog')).toHaveCount(0);
  // the choice reloads the page, so wait in a way that outlives the navigation
  await page.waitForFunction((host) => (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ === host, SERVER_HOST, {timeout: 30_000});
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('teagram.server-pins.v1') || '{}')))
    .toMatchObject({[SERVER_HOST]: expect.any(Object)});
  expect(await page.evaluate(() => localStorage.getItem('teagram.active-server-id.v1')))
    .toMatch(/^custom-[0-9a-f]{64}$/);

  const auth = page.locator('#auth-pages');
  await expect(auth.getByRole('textbox', {name: 'Username'})).toBeVisible({timeout: 90_000});
  await expect(auth.getByRole('textbox', {name: 'Server address'})).toHaveValue(SERVER_HOST);
  await expect(auth.getByRole('button', {name: 'Create account'})).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('teagram.server-pins.v1') || '{}')))
    .toMatchObject({[SERVER_HOST]: expect.any(Object)});

  return {
    pageErrors,
    getDiscovery: () => discovery,
    setDiscovery: (value: string) => { discovery = value; }
  };
}

test('registers on a second server after a failed host selection', async({page}, testInfo) => {
  // six cold loads of the app
  test.setTimeout(480_000);
  const {pageErrors, getDiscovery, setDiscovery} = await setupCustomRegistrationPage(page, testInfo);
  const auth = page.locator('#auth-pages');

  await auth.locator('input[aria-label="Username"]').fill('second_server_user');
  await auth.locator('input[aria-label="Display name"]').fill('Local Server');
  await auth.locator('input[aria-label="Password"]').fill(PASSWORD);
  await auth.locator('input[aria-label="Confirm password"]').fill(PASSWORD);
  await auth.locator('input[aria-label="Invite link or code"]').fill(INVITE_SECRET);
  await auth.getByRole('button', {name: 'Create account'}).click();
  await expect(page.locator('#page-chats')).toBeVisible({timeout: 90_000});

  const self = await page.evaluate(() => (window as any).apiManagerProxy.getUser(8282));
  expect(self).toMatchObject({_: 'user', id: 8282, username: 'second_server_user'});
  expect(self.first_name).toBeUndefined();
  expect(self.last_name).toBeUndefined();
  const calls = await page.evaluate(() => (window as any).__customRegistrationCalls as Array<{
    method: string,
    params?: Record<string, unknown>
  }>);
  expect(calls.map((call) => call.method).filter((method) => method.startsWith('auth.'))).toEqual([
    'auth.sendCode',
    'auth.signIn',
    'auth.signUp'
  ]);
  expect(calls.find((call) => call.method === 'auth.signUp')?.params).toMatchObject({
    phone_number: 'second_server_user',
    first_name: 'Local Server',
    last_name: ''
  });
  expect(calls.find((call) => call.method === 'auth.signIn')?.params?.phone_code).toBe(INVITE_SECRET);
  expect(await page.evaluate(() => localStorage.getItem('__customRegistrationCallSnapshot'))).not.toContain(INVITE_SECRET);
  expect(calls.some((call) => call.method === 'auth.logOut')).toBe(false);
  expect(await page.evaluate(() => Number(localStorage.getItem('__customManagerLogOuts') || 0))).toBe(0);
  expect(await page.evaluate(() => Number(localStorage.getItem('__customAuthLogOuts') || 0))).toBe(0);

  await page.reload({waitUntil: 'domcontentloaded'});
  await expect(page.locator('#page-chats')).toBeVisible({timeout: 90_000});
  const reloadedSelf = await page.evaluate(() => (window as any).apiManagerProxy.getUser(8282));
  expect(reloadedSelf).toMatchObject({_: 'user', id: 8282, username: 'second_server_user'});
  expect(await page.evaluate(() => Number(localStorage.getItem('__customAuthLogOuts') || 0))).toBe(0);

  await page.locator('.sidebar-tools-button').click();
  await expect.poll(async() => pageErrors.length > 0 ||
    await page.getByText('Settings', {exact: true}).isVisible().catch(() => false)
  ).toBe(true);
  expect(pageErrors).toEqual([]);
  const settingsMenuItem = page.getByRole('menuitem', {name: 'Settings', exact: true});
  await expect(settingsMenuItem).toBeVisible({timeout: 90_000});
  await page.screenshot({path: testInfo.outputPath('main-menu.png')});

  await settingsMenuItem.click();

  const generalSettings = page.getByRole('button', {name: 'General Settings', exact: true});
  await expect(generalSettings).toBeVisible({timeout: 90_000});
  await page.screenshot({path: testInfo.outputPath('settings-home.png')});
  await generalSettings.click({force: true});
  const chooseAnotherServer = page.getByText('Use another server', {exact: true});
  await expect(chooseAnotherServer).toBeVisible({timeout: 90_000});
  await page.setViewportSize({width: 375, height: 812});
  await chooseAnotherServer.scrollIntoViewIfNeeded();
  await expect(chooseAnotherServer).toBeVisible();
  await page.screenshot({path: testInfo.outputPath('general-server-settings.png')});
  const switchReload = page.waitForNavigation({waitUntil: 'domcontentloaded'});
  await chooseAnotherServer.click({force: true});
  await switchReload;
  // the saved server is kept, and its accounts, until another one is connected
  const switchHost = page.getByRole('textbox', {name: 'Server address'});
  await expect(switchHost).toHaveValue(SERVER_HOST, {timeout: 90_000});
  await expect(page.locator('.input-field-placeholder')).toHaveText('your.server.host');
  expect(await page.evaluate(() => localStorage.getItem('teagram.server-choice.v1'))).toBe(SERVER_HOST);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('teagram.server-pins.v1') || '{}')))
    .toMatchObject({[SERVER_HOST]: expect.any(Object)});
  await page.screenshot({path: testInfo.outputPath('server-sign-in-after-switch.png')});
  await switchHost.fill(SERVER_HOST);
  await page.getByRole('button', {name: 'Next', exact: true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('#page-chats')).toBeVisible({timeout: 90_000});

  const activeId = await page.evaluate(() => localStorage.getItem('teagram.active-server-id.v1'));
  expect(activeId).toMatch(/^custom-[0-9a-f]{64}$/);
  await page.evaluate((id) => localStorage.setItem(`teagram-${id}:dc2_auth_key`, 'server-a-auth-key'), activeId);
  const changedKey = generateKeyPairSync('rsa', {modulusLength: 2048, publicExponent: 0x10001})
    .publicKey.export({type: 'spki', format: 'der'}).toString('base64');
  const changedDiscovery = JSON.parse(getDiscovery());
  changedDiscovery.mtproto.rsa_spki = changedKey;
  setDiscovery(JSON.stringify(changedDiscovery));

  await page.reload({waitUntil: 'domcontentloaded'});
  const mismatch = page.getByRole('dialog');
  await expect(mismatch.getByText('Server identity changed')).toBeVisible({timeout: 90_000});
  await expect(mismatch.getByRole('button', {name: 'Continue to confirmation'})).toBeVisible();
  await expect(mismatch.getByRole('button', {name: 'Cancel', exact: true})).toBeVisible();
  await expect(mismatch.getByRole('button', {name: 'Delete server data'})).toHaveCount(0);
  await expect(mismatch.getByRole('button', {name: 'Confirm and use this server'})).toHaveCount(0);
  await mismatch.getByRole('button', {name: 'Continue to confirmation'}).click();

  const deletion = page.getByRole('dialog');
  await expect(deletion.getByText('Confirm data deletion')).toBeVisible();
  await expect(deletion.getByText(/This is the final confirmation\. Accepting permanently deletes/)).toBeVisible();
  await expect(deletion.getByText(/A guest account used here can't be recovered/)).toBeVisible();
  await deletion.getByRole('button', {name: 'Delete server data'}).click();

  const newIdentity = page.getByRole('dialog', {name: 'Confirm this server'});
  await expect(newIdentity).toBeVisible();
  await expect(newIdentity.getByText(SERVER_HOST, {exact: true})).toBeVisible();
  await expect(newIdentity.getByText('Server fingerprint')).toBeVisible();
  await newIdentity.getByRole('button', {name: 'Cancel', exact: true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  expect(await page.evaluate(() => localStorage.getItem('teagram.active-server-id.v1'))).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('teagram.server-choice.v1'))).toBeNull();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('teagram.server-pins.v1') || '{}'))).toEqual({});
  expect(await page.evaluate(() => localStorage.getItem('teagram.server-target.v1'))).toBeNull();
  const forgottenHost = page.getByRole('textbox', {name: 'Server address'});
  await expect(forgottenHost).toHaveValue(SERVER_HOST);
  await expect(forgottenHost).not.toHaveAttribute('readonly', '');
  const nextButton = page.getByRole('button', {name: 'Next', exact: true});
  await expect(nextButton).toBeEnabled();
  await forgottenHost.fill('');
  await expect(nextButton).toBeDisabled();
  await page.context().unrouteAll({behavior: 'ignoreErrors'});
});

test('opens a hosted v1 invite on its named server and keeps the secret in memory', async({page}, testInfo) => {
  test.setTimeout(240_000);
  const fragment = encodeHostedInviteFragment(SERVER_HOST, INVITE_SECRET);
  const requestsToServer: string[] = [];
  const requestsToDefaultHost: string[] = [];
  page.context().on('request', (request) => {
    const url = new URL(request.url());
    if(url.hostname === SERVER_HOST) requestsToServer.push(request.url());
    if(url.hostname === 'web.teagram.io') requestsToDefaultHost.push(`${request.url()}\n${request.postData() || ''}`);
  });
  const {pageErrors} = await setupCustomRegistrationPage(page, testInfo, 1, false, fragment);
  const sourceConfirmation = page.getByRole('dialog', {name: 'Open link on another server'});
  await expect(sourceConfirmation.getByText(SERVER_HOST, {exact: true})).toBeVisible({timeout: 90_000});
  expect(await page.evaluate(() => location.hash)).toBe('');
  expect(requestsToServer).toEqual([]);

  const targetPagePromise = page.context().waitForEvent('page');
  const defaultRequestsBeforeConfirm = requestsToDefaultHost.length;
  await sourceConfirmation.getByRole('button', {name: 'Confirm and open', exact: true}).click();
  const target = await targetPagePromise;
  const targetErrors: string[] = [];
  target.on('pageerror', (error) => targetErrors.push(error.message));

  const targetConfirmation = target.getByRole('dialog', {name: 'Confirm this server'});
  await expect(targetConfirmation.getByText(SERVER_HOST, {exact: true})).toBeVisible({timeout: 90_000});
  await targetConfirmation.getByRole('button', {name: 'Confirm', exact: true}).click();
  await expect(target.getByRole('textbox', {name: 'Username'})).toBeVisible({timeout: 60_000});
  await expect(target.getByRole('textbox', {name: 'Invite link or code'})).toHaveValue(INVITE_SECRET, {timeout: 60_000});
  await expect.poll(() => page.evaluate(() => (window as any).__teagramPrivateUsernameInvitePending), {timeout: 30_000}).toBeUndefined();
  await expect.poll(() => target.evaluate(() => String((window as any).__TEAGRAM_ACTIVE_SERVER_HOST__))).toBe(SERVER_HOST);
  await expect.poll(() => target.evaluate(() => window.name)).toBe('');
  expect(new URL(target.url()).hash).toBe('');
  expect(new URL(target.url()).searchParams.has('account')).toBe(false);
  expect(requestsToServer.some((request) => request.includes('/.well-known/teagramd/client'))).toBe(true);

  const auth = target.locator('#auth-pages');
  await auth.locator('input[aria-label="Username"]').fill('hosted_invite_user');
  await auth.locator('input[aria-label="Display name"]').fill('Hosted Invite');
  await auth.locator('input[aria-label="Password"]').fill(PASSWORD);
  await auth.locator('input[aria-label="Confirm password"]').fill(PASSWORD);
  await auth.getByRole('button', {name: 'Create account'}).click();
  await expect(target.locator('#page-chats')).toBeVisible({timeout: 90_000});

  const calls = await target.evaluate(() => (window as any).__customRegistrationCalls as Array<{
    method: string,
    params?: Record<string, unknown>
  }>);
  expect(calls.map((call) => call.method).filter((method) => method.startsWith('auth.'))).toEqual([
    'auth.sendCode',
    'auth.signIn',
    'auth.signUp'
  ]);
  expect(calls.find((call) => call.method === 'auth.signIn')?.params?.phone_code).toBe(INVITE_SECRET);
  expect(JSON.stringify(calls.filter((call) => call.method !== 'auth.signIn'))).not.toContain(INVITE_SECRET);
  expect(requestsToDefaultHost.slice(defaultRequestsBeforeConfirm).join('\n')).not.toContain(INVITE_SECRET);
  const targetStorage = await target.evaluate(() => ({
    local: JSON.stringify(Object.entries(localStorage)),
    session: JSON.stringify(Object.entries(sessionStorage))
  }));
  expect(targetStorage.local).not.toContain(INVITE_SECRET);
  expect(targetStorage.session).not.toContain(INVITE_SECRET);
  expect(pageErrors).toEqual([]);
  expect(targetErrors).toEqual([]);
});

test('keeps a hosted invite account on its verified server after reload', async({page}, testInfo) => {
  test.setTimeout(240_000);
  await setupCustomRegistrationPage(page, testInfo);
  const sourceAuth = page.locator('#auth-pages');
  await sourceAuth.locator('input[aria-label="Username"]').fill('second_server_user');
  await sourceAuth.locator('input[aria-label="Display name"]').fill('Source Account');
  await sourceAuth.locator('input[aria-label="Password"]').fill(PASSWORD);
  await sourceAuth.locator('input[aria-label="Confirm password"]').fill(PASSWORD);
  await sourceAuth.locator('input[aria-label="Invite link or code"]').fill(INVITE_SECRET);
  await sourceAuth.getByRole('button', {name: 'Create account'}).click();
  await expect(page.locator('#page-chats')).toBeVisible({timeout: 90_000});
  await expect.poll(() => page.evaluate(() => (window as any).apiManagerProxy.getUser(8282)?.username))
    .toBe('second_server_user');
  await page.reload({waitUntil: 'domcontentloaded'});
  await expect(page.locator('#page-chats')).toBeVisible({timeout: 90_000});
  await expect.poll(() => page.evaluate(() => (window as any).apiManagerProxy.getUser(8282)?.username), {timeout: 30_000})
    .toBe('second_server_user');

  const fragment = encodeHostedInviteFragment(SERVER_HOST, INVITE_SECRET);
  await page.evaluate((inviteFragment) => {
    history.pushState(history.state, '', `${location.pathname}${location.search}${inviteFragment}`);
  }, fragment);
  await expect(page.getByText(`This invite link creates a new account on ${SERVER_HOST}.`, {exact: false})).toBeVisible({timeout: 90_000});
  const targetPagePromise = page.context().waitForEvent('page');
  await page.getByRole('button', {name: 'Add account'}).click();
  const target = await targetPagePromise;
  const targetErrors: string[] = [];
  target.on('pageerror', (error) => targetErrors.push(error.message));

  const registration = target.locator('#auth-pages');
  await expect(registration.locator('input[aria-label="Invite link or code"]')).toHaveValue(INVITE_SECRET, {timeout: 60_000});
  await expect(target).toHaveURL(/account=2/);
  expect(await target.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__)).toBe(SERVER_HOST);
  await registration.locator('input[aria-label="Username"]').fill('second_server_user');
  await registration.locator('input[aria-label="Display name"]').fill('Hosted Invite');
  await registration.locator('input[aria-label="Password"]').fill(PASSWORD);
  await registration.locator('input[aria-label="Confirm password"]').fill(PASSWORD);
  await registration.getByRole('button', {name: 'Create account'}).click();
  await expect(target.locator('#page-chats')).toBeVisible({timeout: 90_000});
  const accountProfile = await target.evaluate(() => sessionStorage.getItem('teagram.private-invite-account-profile-context.v1'));
  expect(accountProfile).toContain(SERVER_HOST);
  expect(accountProfile).not.toContain(INVITE_SECRET);

  await page.evaluate(() => localStorage.setItem('teagram.server-choice.v1', 'different-server.example.test'));
  await target.reload({waitUntil: 'domcontentloaded'});
  await expect(target.locator('#page-chats')).toBeVisible({timeout: 90_000});
  await expect.poll(() => target.evaluate(() => (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__)).toBe(SERVER_HOST);
  expect(new URL(target.url()).searchParams.get('account')).toBe('2');
  expect(await target.evaluate(() => (window as any).apiManagerProxy.getUser(8282)?.username)).toBe('second_server_user');
  expect(targetErrors).toEqual([]);
});

test('shows a retryable transfer error for a hosted invite handoff failure', async({page}, testInfo) => {
  test.setTimeout(120_000);
  const fragment = encodeHostedInviteFragment(SERVER_HOST, INVITE_SECRET);
  const {pageErrors} = await setupCustomRegistrationPage(page, testInfo, 1, false, fragment);
  const sourceConfirmation = page.getByRole('dialog', {name: 'Open link on another server'});
  await expect(sourceConfirmation.getByText(SERVER_HOST, {exact: true})).toBeVisible({timeout: 90_000});
  expect(await page.evaluate(() => location.hash)).toBe('');

  await page.evaluate(() => {
    const nativeSetTimeout = window.setTimeout.bind(window);
    window.setTimeout = ((callback: TimerHandler, delay?: number, ...args: any[]) =>
      nativeSetTimeout(callback, delay && delay >= 300_000 ? 10 : delay, ...args)) as typeof window.setTimeout;
    const storage = new Map<string, string>();
    const target = {
      name: '',
      closed: false,
      location: {
        href: 'about:blank',
        replace(url: string) { this.href = url; }
      },
      sessionStorage: {
        clear() { storage.clear(); },
        setItem(key: string, value: string) { storage.set(key, value); },
        getItem(key: string) { return storage.get(key) || null; }
      },
      close() { this.closed = true; }
    };
    (window as any).__fakeHostedInviteTarget = target;
    window.open = (() => target as any) as typeof window.open;
  });

  await sourceConfirmation.getByRole('button', {name: 'Confirm and open', exact: true}).click();
  const failure = page.getByRole('dialog', {name: 'Could not open this server'});
  await expect(failure.getByText('The invite could not be transferred. It is still available; try again.')).toBeVisible();
  await expect(failure.getByRole('button', {name: 'Try again', exact: true})).toBeVisible();
  expect(await page.evaluate(() => (window as any).__fakeHostedInviteTarget.closed)).toBe(true);
  await page.screenshot({path: testInfo.outputPath('hosted-invite-transfer-error.png')});
  expect(pageErrors).toEqual([]);
});

test('keeps a new account signed in on a pinned server when the server reuses a stale account ID', async({page}, testInfo) => {
  await setupCustomRegistrationPage(page, testInfo, 2, true);
  expect(new URL(page.url()).searchParams.get('account')).toBe('2');
  const auth = page.locator('#auth-pages');
  await captureState(page, testInfo, 'custom-registration-reused-id-form');

  await auth.locator('input[aria-label="Username"]').fill('second_server_user');
  await auth.locator('input[aria-label="Display name"]').fill('Local Server');
  await auth.locator('input[aria-label="Password"]').fill(PASSWORD);
  await auth.locator('input[aria-label="Confirm password"]').fill(PASSWORD);
  await auth.locator('input[aria-label="Invite link or code"]').fill(INVITE_SECRET);
  await auth.getByRole('button', {name: 'Create account'}).click();
  await expect(page.locator('#page-chats')).toBeVisible({timeout: 90_000});
  await captureState(page, testInfo, 'custom-registration-reused-id-chats');
  expect(new URL(page.url()).searchParams.get('account')).toBe('2');

  const calls = await page.evaluate(() => JSON.parse(localStorage.getItem('__customRegistrationCallSnapshot') || '[]') as Array<{
    method: string,
    params?: Record<string, unknown>
  }>);
  expect(calls.find((call) => call.method === 'apiManager.setUser')).toMatchObject({params: {isNewAccount: true}});
  expect(calls.some((call) => call.method === 'auth.logOut')).toBe(false);
  expect(await page.evaluate(() => Number(localStorage.getItem('__customManagerLogOuts') || 0))).toBe(0);
  expect(await page.evaluate(() => Number(localStorage.getItem('__customAuthLogOuts') || 0))).toBe(0);
  const username = await page.evaluate(() => (window as any).apiManagerProxy.getUser(8282)?.username);
  expect(username).toBe('second_server_user');

  await page.reload({waitUntil: 'domcontentloaded'});
  await expect(page.locator('#page-chats')).toBeVisible({timeout: 90_000});
  await captureState(page, testInfo, 'custom-registration-reused-id-reloaded-chats');
  await expect.poll(() => page.evaluate(() => (window as any).apiManagerProxy.getUser(8282)?.username)).toBe(username);
  expect(new URL(page.url()).searchParams.get('account')).toBe('2');
  expect(await page.evaluate(() => Number(localStorage.getItem('__customAuthLogOuts') || 0))).toBe(0);
  await page.unrouteAll({behavior: 'ignoreErrors'});
});
