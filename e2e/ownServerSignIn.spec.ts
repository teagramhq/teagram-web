// web.teagram.io signs in to Teagram's own server without asking for it. The app comes from the
// dev server, the discovery answer and the sockets are mocked; the mock reads the client's
// frames, so it can count key exchanges and refuse them.
import {createHash, createPublicKey} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {expect, test} from '@playwright/test';
import type {Page, TestInfo, WebSocketRoute} from '@playwright/test';
import {createObfuscatedReader, isKeyExchangeStart} from './obfuscatedSocket';

const APP = 'https://web.teagram.io';
const OTHER_HOST = 'second-server.example.test';
// none of them is `server.teagram.io`, however close
const LOOKALIKES = ['server.teagram.io:443', 'server.teagram.io.example.org', 'notserver.teagram.io'];
const hostnameOf = (server: string) => new URL(`https://${server}`).hostname;
const INVITE_SECRET = 'b'.repeat(64);
const USERNAME = 'Alice_123';

// the dev server compiles the app on its first load
test.describe.configure({timeout: 150_000});

const spki = (file: string) => createPublicKey(readFileSync(resolve(file))).export({type: 'spki', format: 'der'}).toString('base64');
const OWN_KEY = spki('ci/private-mtproto-server-public.pem');
const OTHER_KEY = spki('scripts/fixtures/private-mtproto-public.pem');

function readSocket(route: WebSocketRoute, onKeyExchange: () => void, refuse: boolean) {
  const reader = createObfuscatedReader((frame) => {
    if(!isKeyExchangeStart(frame)) return;
    onKeyExchange();
    if(refuse) route.send(reader.rateLimitRefusal());
  });
  route.onMessage((message) => reader.read(message as Buffer));
}

type MockOptions = {
  key?: string,
  refuseExchanges?: boolean,
  discoveryDelay?: number,
  ownUnreachable?: boolean,
  // the app's own entry module, loaded once the server passed
  appFails?: boolean,
  // holds back the chunk of the card that is drawn before the app
  cardChunk?: Promise<void>,
  // the site's own `/teagram-config.json`: a site locked to one server
  config?: {server: string},
  // answer the app's calls, so sign-in can be walked without a key exchange
  // `held`: only once the test sets `__answerCalls`
  api?: {registrationMode: 'open' | 'invite' | 'closed', humanCheck?: boolean, held?: boolean},
  storage?: Record<string, string>,
  // what makes this an account tab or a linked server's tab
  session?: Record<string, string>,
  query?: string,
  hash?: string
};

async function openWeb(page: Page, testInfo: TestInfo, options: MockOptions = {}) {
  const dev = new URL(testInfo.project.use.baseURL as string);
  const seen = {
    exchanges: 0,
    sockets: [] as string[],
    requests: [] as string[],
    // what each request carried, and each call of the app's as it stood before the mock answered it
    carried: [] as string[],
    calls: [] as string[],
    documents: 0,
    pageErrors: [] as string[]
  };

  await page.context().route('**/*', async(route) => {
    const request = route.request();
    const url = new URL(request.url());
    seen.requests.push(request.url());
    const body = request.postDataBuffer();
    seen.carried.push(JSON.stringify(await request.allHeaders()), body?.toString('latin1') ?? '', body?.toString('hex') ?? '');
    if(url.origin === APP && url.pathname === '/teagram-config.json' && options.config) {
      await route.fulfill({json: options.config});
    } else if(url.origin === APP && url.pathname === '/src/index.ts' && options.appFails) {
      await route.abort();
    } else if(url.origin === APP) {
      if(url.pathname === '/src/bootstrapServerCard.ts') await options.cardChunk;
      if(request.isNavigationRequest()) ++seen.documents;
      url.protocol = dev.protocol;
      url.host = dev.host;
      const response = await route.fetch({url: url.toString(), maxRetries: 1});
      if(request.isNavigationRequest()) {
        const headers = response.headers();
        headers['content-security-policy'] = 'script-src \'self\' \'wasm-unsafe-eval\' https://challenges.cloudflare.com; worker-src \'self\' blob:';
        await route.fulfill({response, headers});
      } else {
        await route.fulfill({response});
      }
    } else if(url.pathname === '/.well-known/teagramd/client' && ['server.teagram.io', OTHER_HOST, ...LOOKALIKES.map(hostnameOf)].includes(url.hostname)) {
      if(options.discoveryDelay) await new Promise((done) => setTimeout(done, options.discoveryDelay));
      const own = url.hostname === 'server.teagram.io';
      if(own && options.ownUnreachable) {
        await route.fulfill({status: 503, headers: {'Access-Control-Allow-Origin': '*'}});
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: {'Access-Control-Allow-Origin': '*'},
        body: JSON.stringify({
          version: 1,
          mtproto: {endpoint: `${url.hostname}:443`, dc_id: 2, rsa_spki: own ? options.key ?? OWN_KEY : OTHER_KEY},
          websocket: {endpoint: `wss://${url.hostname}/apiws`}
        })
      });
    } else if(url.hostname === 'challenges.cloudflare.com') {
      // a check that stays open
      await route.fulfill({contentType: 'text/javascript', body: 'window.turnstile = {render: () => "widget", reset() {}, remove() {}};'});
    } else {
      await route.abort();
    }
  });
  await page.context().routeWebSocket(/.*/, (socket) => {
    const url = new URL(socket.url());
    if(url.pathname !== '/apiws') return;
    seen.sockets.push(url.hostname);
    readSocket(socket, () => ++seen.exchanges, !!options.refuseExchanges);
  });

  if(options.api) {
    // outside the page, so that no reload loses them
    await page.exposeFunction('__recordCall', (call: string) => seen.calls.push(call));
    await page.addInitScript(mockApi, options.api);
  }
  if(options.storage) {
    await page.addInitScript((storage) => {
      if(sessionStorage.getItem('__seeded')) return;
      sessionStorage.setItem('__seeded', '1');
      Object.entries(storage).forEach(([key, value]) => localStorage.setItem(key, value));
    }, options.storage);
  }

  if(options.session) {
    await page.addInitScript((session) => {
      Object.entries(session).forEach(([key, value]) => sessionStorage.setItem(key, value));
    }, options.session);
  }

  page.on('pageerror', (error) => seen.pageErrors.push(error.message));
  await page.goto(`${APP}/?noWorker=1&noServiceWorker=1${options.query || ''}${options.hash || ''}`, {waitUntil: 'domcontentloaded'});
  return seen;
}

// A test may end while the app still loads. What the proxy above is answering then is given up,
// which is not the test's failure.
test.afterEach(async({page}) => {
  await page.context().unrouteAll({behavior: 'ignoreErrors'});
});

function mockApi(api: {registrationMode: string, humanCheck?: boolean, held?: boolean}) {
  Object.defineProperty(window, 'apiManagerProxy', {
    configurable: true,
    set(proxy: any) {
      delete (window as any).apiManagerProxy;
      (window as any).apiManagerProxy = proxy;
      const invoke = proxy.invoke.bind(proxy);
      const calls: string[] = ((window as any).__calls = []);
      proxy.invoke = (type: string, payload: any, ...args: any[]) => {
        // bytes as hex, which a secret sent that way would then read as
        (window as any).__recordCall(JSON.stringify([type, payload], (_key, value) => {
          if(typeof(value) === 'bigint') return String(value);
          if(!ArrayBuffer.isView(value)) return value;
          const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
          return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
        }));
        if(api.held && !(window as any).__answerCalls) return invoke(type, payload, ...args);
        if(type === 'manager' && payload?.name === 'apiManager') {
          if(payload.method === 'getAppConfig') return Promise.resolve({registration_mode: api.registrationMode});
          if(payload.method === 'invokeApi') {
            const [method, params] = payload.args;
            calls.push(method + ':' + (params?.phone_number || ''));
            if(method === 'auth.sendCode') {
              return api.humanCheck ?
                Promise.reject({code: 403, type: 'RECAPTCHA_CHECK_signin__1x00000000000000000000AA'}) :
                Promise.resolve({_: 'auth.sentCode', phone_code_hash: 'hash', type: {_: 'auth.sentCodeTypeApp', length: 5}});
            }
            if(method === 'auth.signIn') return Promise.reject({code: 401, type: 'SESSION_PASSWORD_NEEDED'});
          }
        }
        if(type === 'manager' && payload?.name === 'passwordManager' && payload.method === 'getState') {
          return Promise.resolve({_: 'account.password', pFlags: {has_password: true}});
        }
        return invoke(type, payload, ...args);
      };
    }
  });
}

const card = (page: Page) => page.locator('#auth-pages');
const username = (page: Page) => card(page).getByRole('textbox', {name: 'Username'});
const serverField = (page: Page) => card(page).getByRole('textbox', {name: 'Server address'});
const next = (page: Page) => card(page).getByRole('button', {name: 'Next', exact: true});
const useAnother = (page: Page) => card(page).getByRole('button', {name: 'Use another server'});
const useTeagram = (page: Page) => card(page).getByRole('button', {name: 'Use Teagram\'s server'});
const useTeagramOrAnother = (page: Page) => card(page).getByRole('button', {name: /^Use (another|Teagram's) server$/});
// the card drawn before the app is gone, and the app's own stands in its place
const appTookOver = (page: Page) => page.waitForFunction(() => !!document.querySelector('#auth-flow-root') &&
  document.querySelectorAll('#auth-pages').length === 1, undefined, {timeout: 90_000});

// section 15: the line is 16 px under the last control of the card
async function expectFootGap(page: Page) {
  const gap = await useTeagramOrAnother(page).evaluate((link) => {
    const foot = link.parentElement;
    const bottoms = [...foot.closest('#auth-pages').querySelectorAll('input, button, [role="alert"], [role="status"]')]
    .filter((element) => !foot.contains(element) && element.getBoundingClientRect().height > 0 &&
      element.compareDocumentPosition(foot) & Node.DOCUMENT_POSITION_FOLLOWING)
    .map((element) => element.getBoundingClientRect().bottom);
    return Math.round(foot.getBoundingClientRect().top - Math.max(...bottoms));
  });
  expect(gap).toBe(16);
}

async function expectNoFullScreenPages(page: Page) {
  await expect(page.locator('.server-picker')).toHaveCount(0);
}

test('a first visit shows the username step for Teagram\'s server and connects once, without a reload', async({page}, testInfo) => {
  const seen = await openWeb(page, testInfo);

  await username(page).fill(USERNAME);
  await username(page).focus();
  await appTookOver(page);
  await expect(username(page)).toHaveValue(USERNAME);
  await expect(username(page)).toBeFocused();
  await expect(serverField(page)).toHaveCount(0);
  await expect(useAnother(page)).toBeVisible();
  await expect(page.getByText(/fingerprint|Confirm this server|Choose your server/i)).toHaveCount(0);
  await expectNoFullScreenPages(page);

  await expect.poll(() => seen.exchanges, {timeout: 30_000}).toBe(1);
  await page.waitForTimeout(3000);
  expect(seen.exchanges).toBe(1);
  expect(seen.documents).toBe(1);
  expect(seen.requests.filter((url) => url.includes('challenges.cloudflare.com'))).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem('teagram.server-choice.v1'))).toBe('web.teagram.io');
  expect(seen.pageErrors).toEqual([]);
});

test('"Create account" on a first visit opens the form once the server is connected', async({page}, testInfo) => {
  await openWeb(page, testInfo, {discoveryDelay: 4000, api: {registrationMode: 'open'}});
  const createAccount = card(page).getByRole('button', {name: 'Create account', exact: true});

  // drawn disabled until then
  await expect(createAccount).toBeDisabled();
  await appTookOver(page);
  await createAccount.click();

  await expect(card(page).getByRole('textbox', {name: 'Display name'})).toBeVisible();
  await expect(serverField(page)).toHaveCount(0);
  await expectNoFullScreenPages(page);
});

for(const [refused, key] of [['anything', ''], ['the typed name', 'teagram.server-username-draft.v1']]) {
  test(`"Use another server" says so when the browser refuses to remember ${refused}`, async({page}, testInfo) => {
    const seen = await openWeb(page, testInfo, {api: {registrationMode: 'closed'}});
    await appTookOver(page);
    await username(page).fill(USERNAME);
    await page.evaluate((refusedKey) => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function(this: Storage, itemKey: string, value: string) {
        if(!refusedKey || itemKey === refusedKey) throw new DOMException('denied', 'QuotaExceededError');
        setItem.call(this, itemKey, value);
      };
    }, key);

    await useAnother(page).click();

    await expect(card(page).getByRole('alert')).toContainText('Could not save this server');
    await expect(username(page)).toHaveValue(USERNAME);
    expect(seen.documents).toBe(1);
    await expectNoFullScreenPages(page);
  });
}

test('after a refused key exchange, a later try answered at app-call level shows the password step', async({page}, testInfo) => {
  const seen = await openWeb(page, testInfo, {refuseExchanges: true, api: {registrationMode: 'closed', held: true}});

  await appTookOver(page);
  await expect.poll(() => seen.exchanges, {timeout: 30_000}).toBe(3);
  await page.waitForTimeout(3000);
  expect(seen.exchanges).toBe(3);
  await expect(username(page)).toBeVisible();

  await username(page).fill(USERNAME);
  await next(page).click();
  await expect(card(page).getByRole('alert')).toContainText(/too many/i);
  await expect(username(page)).toHaveValue(USERNAME);
  // the press is what tries again
  expect(seen.exchanges).toBe(6);

  // the limit is over. The mock has no private key to finish an exchange with, so it answers the
  // app's calls from here on
  await page.evaluate(() => (window as any).__answerCalls = true);
  await next(page).click();
  await expect(card(page).getByRole('textbox', {name: 'Password'})).toBeVisible({timeout: 30_000});
  expect(await page.evaluate(() => (window as any).__calls)).toEqual([`auth.sendCode:${USERNAME}`, `auth.signIn:${USERNAME}`]);
  expect(seen.documents).toBe(1);
});

test('a name submitted before the connection waits, stays visible and is sent once', async({page}, testInfo) => {
  const seen = await openWeb(page, testInfo, {discoveryDelay: 4000, api: {registrationMode: 'closed'}});

  await username(page).fill(USERNAME);
  await next(page).click();
  await expect(card(page).getByRole('button', {name: 'Connecting…'})).toBeVisible();
  await expect(username(page)).toHaveValue(USERNAME);
  await expect(username(page)).not.toBeEditable();
  await expect(useAnother(page)).toBeDisabled();

  // first visit to the password page on Teagram's server
  await expect(card(page).getByRole('textbox', {name: 'Password'})).toBeVisible({timeout: 90_000});
  expect(await page.evaluate(() => (window as any).__calls)).toEqual([`auth.sendCode:${USERNAME}`, `auth.signIn:${USERNAME}`]);
  expect(seen.documents).toBe(1);
  await expectNoFullScreenPages(page);
});

test('a name submitted before a failed connection is sent after "Try again"', async({page}, testInfo) => {
  const options: MockOptions = {ownUnreachable: true, discoveryDelay: 4000, api: {registrationMode: 'closed'}};
  await openWeb(page, testInfo, options);

  await username(page).fill(USERNAME);
  await next(page).click();
  await expect(card(page).getByRole('alert')).toContainText('Could not connect to Teagram\'s server', {timeout: 30_000});
  await expect(username(page)).toHaveValue(USERNAME);
  await expect(username(page)).toBeEditable();
  await expect(useAnother(page)).toBeEnabled();

  options.ownUnreachable = false;
  await card(page).getByRole('button', {name: 'Try again'}).click();
  await expect(username(page)).not.toBeEditable();
  await expect(card(page).getByRole('textbox', {name: 'Password'})).toBeVisible({timeout: 90_000});
  expect(await page.evaluate(() => (window as any).__calls)).toEqual([`auth.sendCode:${USERNAME}`, `auth.signIn:${USERNAME}`]);
  // the app is still loading through the mock
  await page.context().unrouteAll({behavior: 'ignoreErrors'});
});

test('an app that fails to load after "Try again" is said on the card', async({page}, testInfo) => {
  const options: MockOptions = {ownUnreachable: true, discoveryDelay: 1000, api: {registrationMode: 'closed'}};
  const seen = await openWeb(page, testInfo, options);
  const alert = card(page).getByRole('alert');
  const tryAgain = card(page).getByRole('button', {name: 'Try again'});

  await username(page).fill(USERNAME);
  await next(page).click();
  await expect(alert).toContainText('Could not connect to Teagram\'s server', {timeout: 30_000});

  options.ownUnreachable = false;
  options.appFails = true;
  await tryAgain.click();
  await expect.poll(() => seen.requests.some((url) => new URL(url).pathname === '/src/index.ts'), {timeout: 30_000}).toBe(true);
  await expect(tryAgain).toBeVisible();
  await expect(alert).toHaveText('Teagram couldn\'t load. Try again.');
  await expect(username(page)).toHaveValue(USERNAME);
  await expect(username(page)).toBeEditable();
  await expect(useAnother(page)).toBeEnabled();

  // the reload gets the app, and the name is still sent
  options.appFails = false;
  await tryAgain.click();
  await expect(card(page).getByRole('textbox', {name: 'Password'})).toBeVisible({timeout: 90_000});
  expect(await page.evaluate(() => (window as any).__calls)).toEqual([`auth.sendCode:${USERNAME}`, `auth.signIn:${USERNAME}`]);
  expect(seen.documents).toBe(2);
  // the app is still loading through the mock
  await page.context().unrouteAll({behavior: 'ignoreErrors'});
});

test('the username stays visible while the human check is open', async({page}, testInfo) => {
  await openWeb(page, testInfo, {api: {registrationMode: 'closed', humanCheck: true}});
  await appTookOver(page);

  await username(page).fill(USERNAME);
  await next(page).click();

  await expect(page.getByTestId('turnstile-challenge')).toBeAttached();
  await expect(username(page)).toHaveValue(USERNAME);
  await expect(username(page)).not.toBeEditable();
  await expect(useAnother(page)).toBeDisabled();
});

for(const host of ['web.teagram.io', 'server.teagram.io']) {
  test(`a key this page does not carry blocks ${host}, also with a pin that matches it`, async({page}, testInfo) => {
    const pin = pinOfOtherKey(host);
    const seen = await openWeb(page, testInfo, {key: OTHER_KEY, storage: {
      'teagram.server-choice.v1': host,
      'teagram.server-pins.v1': JSON.stringify({[host]: pin})
    }});

    await expect(card(page).getByRole('alert')).toContainText('doesn\'t match the one this page expects');
    await expect(card(page).getByRole('button', {name: 'Try again'})).toBeVisible();
    await expect(useAnother(page)).toBeVisible();
    await card(page).getByRole('button', {name: 'Try again'}).click();
    await expect(card(page).getByRole('alert')).toContainText('doesn\'t match the one this page expects');
    // typed into the server field, it is still Teagram's server
    await useAnother(page).click();
    await serverField(page).fill(host);
    await serverField(page).press('Enter');
    await expect(card(page).getByRole('alert')).toContainText('doesn\'t match the one this page expects');
    await expect(serverField(page)).toHaveCount(0);
    await expect(page.getByRole('button', {name: /confirm|continue|delete|accept|forget/i})).toHaveCount(0);
    expect(seen.sockets).toEqual([]);
    await expect(page.locator('#auth-flow-root')).toHaveCount(0);
    await expectNoFullScreenPages(page);
  });
}

const pinOfOtherKey = (host: string) => ({
  host,
  endpoint: 'wss://server.teagram.io/apiws',
  dc_id: 2,
  key_fingerprint: createHash('sha256').update(Buffer.from(OTHER_KEY, 'base64')).digest('hex')
});

// no saved server, no pin and no stored server: only the discovery answer can stop these
const UNSEEDED: [string, Pick<MockOptions, 'session' | 'query'>][] = [
  ['a first visit', {}],
  ...['web.teagram.io', 'server.teagram.io'].map((host): [string, Pick<MockOptions, 'session' | 'query'>] => [
    `an account tab of the ${host} profile`,
    {query: '&account=2', session: {'teagram.private-invite-account-profile-context.v1': JSON.stringify({
      host,
      id: host === 'web.teagram.io' ? 'default' : `custom-${'a'.repeat(64)}`,
      pin: pinOfOtherKey(host)
    })}}
  ]),
  ['a linked server.teagram.io tab', {session: {
    'teagram.cross-server-profile-context.v1': JSON.stringify({host: 'server.teagram.io', ready: true})
  }}]
];

for(const [way, options] of UNSEEDED) {
  test(`a key this page does not carry blocks ${way}`, async({page}, testInfo) => {
    const seen = await openWeb(page, testInfo, {...options, key: OTHER_KEY});
    const alert = card(page).getByRole('alert');
    const discoveries = () => seen.requests.filter((url) => url.endsWith('/.well-known/teagramd/client')).length;

    await expect(alert).toContainText('doesn\'t match the one this page expects', {timeout: 90_000});
    const asked = discoveries();
    await card(page).getByRole('button', {name: 'Try again'}).click();
    await expect.poll(discoveries).toBeGreaterThan(asked);
    await expect(alert).toContainText('doesn\'t match the one this page expects');
    await page.waitForTimeout(1000);

    await expect(page.getByRole('button', {name: /confirm|continue|delete|accept|forget/i})).toHaveCount(0);
    expect(seen.sockets).toEqual([]);
    await expect(page.locator('#auth-flow-root')).toHaveCount(0);
    await expectNoFullScreenPages(page);
  });
}

test('"Use another server" opens the field on the same card and leads back', async({page}, testInfo) => {
  await page.setViewportSize({width: 320, height: 720});
  const seen = await openWeb(page, testInfo, {api: {registrationMode: 'closed'}});
  await appTookOver(page);
  await username(page).fill(USERNAME);
  expect((await useAnother(page).boundingBox()).height).toBeLessThanOrEqual(40);
  await expectFootGap(page);

  await useAnother(page).click();
  await expect(serverField(page)).toHaveValue('', {timeout: 30_000});
  await expect(serverField(page)).toBeFocused();
  await expect(page.locator('.input-field-placeholder')).toHaveText('your.server.host');
  await expect(page.locator('.input-field-placeholder')).toHaveCSS('opacity', '1');
  await serverField(page).fill('a');
  await expect(page.locator('.input-field-placeholder')).toHaveCSS('opacity', '0');
  await serverField(page).fill('');
  await expectFootGap(page);
  await expect(username(page)).toHaveValue(USERNAME);
  await expect(page.locator('#auth-flow-root')).toHaveCount(0);

  await useTeagram(page).click();
  await appTookOver(page);
  await expect(serverField(page)).toHaveCount(0);
  await expect(username(page)).toHaveValue(USERNAME);
  await expect(useAnother(page)).toBeFocused();
  expect(await page.evaluate(() => (window as any).__calls)).toEqual([]);
  expect(seen.requests.filter((url) => url.includes(OTHER_HOST))).toEqual([]);
});

test('another server asks for its fingerprint on the card, and Enter never confirms it', async({page}, testInfo) => {
  const seen = await openWeb(page, testInfo, {api: {registrationMode: 'closed'}});
  await appTookOver(page);
  await useAnother(page).click();
  await username(page).fill(USERNAME);
  await serverField(page).fill(OTHER_HOST);
  await serverField(page).press('Enter');

  const dialog = page.getByRole('dialog', {name: 'Confirm this server'});
  await expect(dialog).toBeVisible();
  const look = await dialog.evaluate((element) => ({
    width: element.getBoundingClientRect().width,
    panel: getComputedStyle(element).backgroundColor,
    block: getComputedStyle(element.querySelector('p[dir="ltr"], [class*="serverSelectionFingerprint_"]')).backgroundColor,
    page: getComputedStyle(element).getPropertyValue('--background-color').trim()
  }));
  expect(look.width).toBeGreaterThanOrEqual(312);
  expect(look.width).toBeLessThan(400);
  expect(look.panel).not.toBe(look.block);
  // one line, so the dialog is as wide as it needs
  expect((await dialog.locator('.server-picker__endpoint').boundingBox()).height).toBeLessThan(45);
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('teagram.server-pins.v1') || '')).not.toContain(OTHER_HOST);

  await dialog.getByRole('button', {name: 'Confirm'}).click();

  // one press: the typed name goes on to the server the card showed
  await expect(card(page).getByRole('textbox', {name: 'Password'})).toBeVisible({timeout: 90_000});
  expect(await page.evaluate(() => (window as any).__calls)).toEqual([`auth.sendCode:${USERNAME}`, `auth.signIn:${USERNAME}`]);
  await expect(card(page).getByText(`Server: ${OTHER_HOST}`)).toBeVisible();
  expect(seen.sockets).toContain(OTHER_HOST);
  await expectNoFullScreenPages(page);
  // the app is still loading through the mock
  await page.context().unrouteAll({behavior: 'ignoreErrors'});
});

test('an invite without a host opens "Create account" on a first visit, and stays out of storage', async({page}, testInfo) => {
  const code = Buffer.from([0x45, ...Buffer.from(INVITE_SECRET, 'hex')]).toString('base64url');
  const messages: string[] = [];
  page.on('console', (message) => messages.push(message.text()));
  const seen = await openWeb(page, testInfo, {hash: `#~${code}`, api: {registrationMode: 'invite'}});

  await appTookOver(page);
  // the link handlers load on demand
  await expect(card(page).getByRole('textbox', {name: 'Invite link or code'})).toHaveValue(INVITE_SECRET, {timeout: 90_000});
  await expectNoFullScreenPages(page);

  const stored = await page.evaluate(() => JSON.stringify([{...localStorage}, {...sessionStorage}, history.state, location.href]));
  for(const place of [stored, messages.join('\n'), seen.requests.join('\n')]) {
    expect(place).not.toContain(INVITE_SECRET);
    expect(place).not.toContain(code);
  }
});

test('with another server saved, a link without a host is refused and its code is gone', async({page}, testInfo) => {
  const code = Buffer.from([0x45, ...Buffer.from(INVITE_SECRET, 'hex')]).toString('base64url');
  const seen = await openWeb(page, testInfo, {hash: `#~${code}`, api: {registrationMode: 'invite'}, storage: {
    'teagram.server-choice.v1': OTHER_HOST
  }});

  const dialog = page.getByRole('dialog', {name: 'Confirm this server'});
  await dialog.getByRole('button', {name: 'Confirm'}).click();

  await appTookOver(page);
  await expect(card(page).getByRole('status').filter({hasText: 'This link is for Teagram\'s server'})).toContainText(OTHER_HOST);
  await expect(serverField(page)).toHaveValue(OTHER_HOST);
  expect(page.url()).not.toContain(code);
  expect(await page.evaluate(() => JSON.stringify([{...localStorage}, {...sessionStorage}]))).not.toContain(code);
  expect(seen.requests.join('\n')).not.toContain(code);
  await expectNoFullScreenPages(page);
});

const INVITE_CODE = Buffer.from([0x45, ...Buffer.from(INVITE_SECRET, 'hex')]).toString('base64url');
// a type 4 link without a host: a chat invite
const CHAT_CODE = 'RM3Nzc3Nzc3Nzc3Nzc3Nzc0';

const storedPlaces = (page: Page) => page.evaluate(() => JSON.stringify([{...localStorage}, {...sessionStorage}, history.state, location.href]));

test('a site locked to Teagram\'s server blocks an unlisted key on its card, with no choice', async({page}, testInfo) => {
  const seen = await openWeb(page, testInfo, {key: OTHER_KEY, config: {server: 'web.teagram.io'}});

  await expect(card(page).getByRole('alert')).toContainText('doesn\'t match the one this page expects', {timeout: 90_000});
  await expect(card(page).getByRole('button', {name: 'Try again'})).toBeVisible();
  await expect(card(page).getByRole('button')).toHaveCount(1);
  await expect(serverField(page)).toHaveCount(0);
  expect(seen.sockets).toEqual([]);
  await expectNoFullScreenPages(page);
});

test('another tab that saves a server during the first connection is followed, and nothing is overwritten', async({page}, testInfo) => {
  const seen = await openWeb(page, testInfo, {discoveryDelay: 4000, api: {registrationMode: 'closed'}});
  await username(page).fill(USERNAME);
  await page.evaluate((host) => localStorage.setItem('teagram.server-choice.v1', host), OTHER_HOST);

  // this browser has not used that server yet, so following it asks for its key
  await expect(page.getByRole('dialog', {name: 'Confirm this server'})).toBeVisible({timeout: 90_000});
  expect(await page.evaluate(() => localStorage.getItem('teagram.server-choice.v1'))).toBe(OTHER_HOST);
  expect(await page.evaluate(() => localStorage.getItem('teagram.server-target.v1'))).toBeNull();
  // a name typed for another server is neither kept nor sent
  await expect(username(page)).toHaveValue('');
  expect(seen.sockets).not.toContain(OTHER_HOST);
});

for(const [kind, code] of [['an invite', INVITE_CODE], ['a chat link', CHAT_CODE]]) {
  test(`${kind} waiting for Teagram's server is dropped before another server is contacted`, async({page}, testInfo) => {
    const seen = await openWeb(page, testInfo, {hash: `#~${code}`, ownUnreachable: true, api: {registrationMode: 'invite'}});
    await expect(card(page).getByRole('alert')).toContainText('Could not connect to Teagram\'s server', {timeout: 90_000});

    await useAnother(page).click();
    await serverField(page).fill(OTHER_HOST);
    await serverField(page).press('Enter');
    await page.getByRole('dialog', {name: 'Confirm this server'}).getByRole('button', {name: 'Confirm'}).click();

    await appTookOver(page);
    await expect(card(page).getByRole('status').filter({hasText: 'This link is for Teagram\'s server'})).toContainText(OTHER_HOST);
    await expect(card(page).getByRole('textbox', {name: 'Invite link or code'})).toHaveCount(0);
    for(const place of [await storedPlaces(page), seen.requests.join('\n')]) {
      expect(place).not.toContain(code);
      expect(place).not.toContain(INVITE_SECRET);
    }
    await expectNoFullScreenPages(page);
  });
}

test('a link refused on another server is not reported on Teagram\'s', async({page}, testInfo) => {
  await openWeb(page, testInfo, {hash: `#~${INVITE_CODE}`, api: {registrationMode: 'invite'}, storage: {
    'teagram.server-choice.v1': 'gone.example.test'
  }});
  const refused = card(page).getByRole('status').filter({hasText: 'This link is for Teagram\'s server'});
  await expect(refused).toContainText('gone.example.test', {timeout: 60_000});

  await card(page).getByRole('button', {name: 'Use Teagram\'s server'}).click();

  await appTookOver(page);
  // the app's card read what was waiting as it mounted, and has had its settings since
  await expect(username(page)).toHaveAttribute('data-private-auth-app-config-state', 'resolved');
  await expect(card(page).getByText(/This link/)).toHaveCount(0);
});

test('an invite waiting when the app fails to load asks for the link again', async({page}, testInfo) => {
  const options: MockOptions = {hash: `#~${INVITE_CODE}`, appFails: true, api: {registrationMode: 'invite'}};
  await openWeb(page, testInfo, options);
  await expect(card(page).getByRole('alert')).toHaveText('Teagram couldn\'t load. Try again, then open your invite link again.', {timeout: 60_000});

  options.appFails = false;
  await card(page).getByRole('button', {name: 'Try again'}).click();
  await appTookOver(page);
  await page.evaluate((fragment) => { location.hash = fragment; }, `#~${INVITE_CODE}`);
  await expect(card(page).getByRole('textbox', {name: 'Invite link or code'})).toHaveValue(INVITE_SECRET, {timeout: 90_000});
  // the app is still loading through the mock
  await page.context().unrouteAll({behavior: 'ignoreErrors'});
});

test('an invite opened while another server is being checked wins over it', async({page}, testInfo) => {
  const seen = await openWeb(page, testInfo, {discoveryDelay: 4000, api: {registrationMode: 'invite'}});
  await useAnother(page).click();
  await username(page).fill(USERNAME);
  await serverField(page).fill(OTHER_HOST);
  await serverField(page).press('Enter');

  await page.evaluate((fragment) => { location.hash = fragment; }, `#~${INVITE_CODE}`);

  await expect(card(page).getByRole('textbox', {name: 'Invite link or code'})).toHaveValue(INVITE_SECRET, {timeout: 90_000});
  await expect(serverField(page)).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // the name typed for the other server is neither kept nor sent
  await expect(username(page)).toHaveValue('');
  expect(await page.evaluate(() => (window as any).__calls)).toEqual([]);
  expect(seen.sockets).not.toContain(OTHER_HOST);
  expect(await page.evaluate(() => localStorage.getItem('teagram.server-choice.v1'))).not.toBe(OTHER_HOST);
});

test('a server another tab saves while the card loads is followed, not overwritten', async({page}, testInfo) => {
  let release: () => void;
  const cardChunk = new Promise<void>((done) => release = done);
  const seen = await openWeb(page, testInfo, {cardChunk, api: {registrationMode: 'closed'}});
  await expect.poll(() => seen.requests.some((url) => new URL(url).pathname === '/src/bootstrapServerCard.ts'),
    {timeout: 90_000}).toBe(true);

  await page.evaluate((host) => localStorage.setItem('teagram.server-choice.v1', host), OTHER_HOST);
  release();

  await expect(page.getByRole('dialog', {name: 'Confirm this server'})).toBeVisible({timeout: 90_000});
  expect(await page.evaluate(() => localStorage.getItem('teagram.server-choice.v1'))).toBe(OTHER_HOST);
  expect(await page.evaluate(() => localStorage.getItem('teagram.server-target.v1'))).toBeNull();
});

test('an invite opened in an already open sign-in tab opens "Create account" on Teagram\'s server', async({page}, testInfo) => {
  const messages: string[] = [];
  page.on('console', (message) => messages.push(message.text()));
  const seen = await openWeb(page, testInfo, {api: {registrationMode: 'invite'}});
  await appTookOver(page);

  await page.evaluate((fragment) => { location.hash = fragment; }, `#~${INVITE_CODE}`);

  await expect(card(page).getByRole('textbox', {name: 'Invite link or code'})).toHaveValue(INVITE_SECRET, {timeout: 90_000});
  // the connection the form will sign up over is Teagram's server, not the build's target
  const target = await page.evaluate(() => (window as any).__TEAGRAM_ACTIVE_MTPROTO_TARGET__);
  expect(target.endpoint).toBe('wss://server.teagram.io/apiws');
  expect(target.publicKey.replace(/-----[^-]+-----|\s/g, '')).toBe(OWN_KEY);
  for(const place of [await storedPlaces(page), messages.join('\n'), seen.requests.join('\n')]) {
    expect(place).not.toContain(INVITE_CODE);
    expect(place).not.toContain(INVITE_SECRET);
  }
});

for(const saved of ['server.teagram.io', OTHER_HOST]) {
  test(`with ${saved} saved, the footer link fits a narrow phone and leads where it says`, async({page}, testInfo) => {
    await page.setViewportSize({width: 320, height: 720});
    await openWeb(page, testInfo, {api: {registrationMode: 'closed'}, storage: {'teagram.server-choice.v1': saved}});
    if(saved === OTHER_HOST) {
      await page.getByRole('dialog', {name: 'Confirm this server'}).getByRole('button', {name: 'Confirm'}).click();
    }
    await appTookOver(page);
    await username(page).fill(USERNAME);
    expect((await useAnother(page).boundingBox()).height).toBeLessThanOrEqual(40);
    // the app's card, with another server's field above the form and without it
    await expectFootGap(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

    await useAnother(page).click();
    if(saved === OTHER_HOST) {
      // changing away from a connected server: its name is in the field, and "Cancel" goes back
      await expect(serverField(page)).toHaveValue(OTHER_HOST, {timeout: 30_000});
      await expect(card(page).getByRole('button', {name: 'Cancel', exact: true})).toBeVisible();
    } else {
      await expect(serverField(page)).toHaveValue('', {timeout: 30_000});
    }
    await useTeagram(page).click();

    await appTookOver(page);
    await expect(serverField(page)).toHaveCount(0);
    await expect(username(page)).toHaveValue(USERNAME);
    expect(await page.evaluate(() => (window as any).__calls)).toEqual([]);
    expect(await page.evaluate(() => localStorage.getItem('teagram.server-choice.v1')))
    .toBe(saved === OTHER_HOST ? 'web.teagram.io' : saved);
  });
}

// version 1, type 5, naming its host: the host in base 40, then the secret
function hostedInvite(host: string) {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz-._:';
  let value = BigInt(0);
  for(const character of host) value = value * BigInt(40) + BigInt(alphabet.indexOf(character) + 1);
  const bytes: number[] = [];
  for(; value > BigInt(0); value >>= BigInt(8)) bytes.unshift(Number(value & BigInt(255)));
  return Buffer.from([0x65, bytes.length, ...bytes, ...Buffer.from(INVITE_SECRET, 'hex')]).toString('base64url');
}

test('a start right after a reload is blocked when the server now shows an unlisted key', async({page}, testInfo) => {
  const options: MockOptions = {api: {registrationMode: 'open'}};
  const seen = await openWeb(page, testInfo, options);
  await appTookOver(page);
  const sockets = seen.sockets.length;

  // the stored server data still holds the listed key
  options.key = OTHER_KEY;
  await page.evaluate(() => sessionStorage.setItem('teagram.server-ready.v1', 'web.teagram.io'));
  await page.reload({waitUntil: 'domcontentloaded'});

  await expect(card(page).getByRole('alert')).toContainText('doesn\'t match the one this page expects', {timeout: 60_000});
  expect(seen.sockets.length).toBe(sockets);
});

test('a chat link that names web.teagram.io, opened while another server is checked, cancels the switch', async({page}, testInfo) => {
  // type 4, its host in base 40 before the hash
  const chat = Buffer.from(hostedInvite('web.teagram.io'), 'base64url');
  const named = Buffer.from([0x64, ...chat.subarray(1, 2 + chat[1]), ...Buffer.alloc(16, 0xcd)]).toString('base64url');
  const seen = await openWeb(page, testInfo, {discoveryDelay: 4000, api: {registrationMode: 'open'}});
  await useAnother(page).click();
  await serverField(page).fill(OTHER_HOST);
  await serverField(page).press('Enter');
  await expect(card(page).getByRole('button', {name: /Checking/})).toBeVisible();

  await page.evaluate((hash) => { location.hash = hash; }, `#~${named}`);

  await appTookOver(page);
  await expect(page.getByRole('dialog', {name: 'Confirm this server'})).toHaveCount(0);
  await expect(serverField(page)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('teagram.server-choice.v1'))).toBe('web.teagram.io');
  expect(seen.sockets).not.toContain(OTHER_HOST);
});

test('a chat link for a third server, opened while another server is checked, ends the switch and asks', async({page}, testInfo) => {
  // type 4, naming the host: the same bytes as an invite up to the hash
  const invite = Buffer.from(hostedInvite('third.example.test'), 'base64url');
  const named = Buffer.from([0x64, ...invite.subarray(1, 2 + invite[1]), ...Buffer.alloc(16, 0xcd)]).toString('base64url');
  const seen = await openWeb(page, testInfo, {discoveryDelay: 4000, api: {registrationMode: 'open'}});
  await useAnother(page).click();
  await serverField(page).fill(OTHER_HOST);
  await serverField(page).press('Enter');
  await expect(card(page).getByRole('button', {name: /Checking/})).toBeVisible();

  await page.evaluate((hash) => { location.hash = hash; }, `#~${named}`);

  const ask = page.getByRole('dialog', {name: 'Open link on another server'});
  await expect(ask.getByText('third.example.test', {exact: true})).toBeVisible({timeout: 30_000});
  // longer than the check it replaced would have taken
  await page.waitForTimeout(6000);
  await expect(page.getByRole('dialog', {name: 'Confirm this server'})).toHaveCount(0);
  expect(seen.sockets).not.toContain(OTHER_HOST);
  expect(seen.requests.join('\n')).not.toContain('third.example.test');
  expect(await page.evaluate(() => localStorage.getItem('teagram.server-choice.v1'))).not.toBe(OTHER_HOST);
});

test('a chat link for a third server, opened on the way back to Teagram\'s, keeps the saved server and asks', async({page}, testInfo) => {
  // type 4, naming the host: the same bytes as an invite up to the hash
  const invite = Buffer.from(hostedInvite('third.example.test'), 'base64url');
  const named = Buffer.from([0x64, ...invite.subarray(1, 2 + invite[1]), ...Buffer.alloc(16, 0xcd)]).toString('base64url');
  const seen = await openWeb(page, testInfo, {discoveryDelay: 4000, api: {registrationMode: 'open'}, storage: {
    'teagram.server-choice.v1': 'gone.example.test'
  }});
  await card(page).getByRole('button', {name: 'Use Teagram\'s server'}).click({timeout: 60_000});
  await expect(card(page).getByRole('button', {name: /Connecting/})).toBeVisible();

  await page.evaluate((hash) => { location.hash = hash; }, `#~${named}`);

  const ask = page.getByRole('dialog', {name: 'Open link on another server'});
  await expect(ask.getByText('third.example.test', {exact: true})).toBeVisible({timeout: 30_000});
  // longer than the connection it replaced would have taken
  await page.waitForTimeout(6000);
  expect(seen.sockets).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem('teagram.server-choice.v1'))).toBe('gone.example.test');
  await expect(serverField(page)).toHaveValue('gone.example.test');
});

for(const saved of [OTHER_HOST, ...LOOKALIKES, 'server.teagram.io']) {
  for(const [kind, code] of [['without a host', INVITE_CODE], ['naming web.teagram.io', hostedInvite('web.teagram.io')]]) {
    // server.teagram.io takes one without a host, see below
    if(saved === 'server.teagram.io' && code === INVITE_CODE) continue;
    test(`an invite ${kind} is refused with ${saved} saved and reaches no form`, async({page}, testInfo) => {
      const seen = await openWeb(page, testInfo, {hash: `#~${code}`, api: {registrationMode: 'invite'}, storage: {
        'teagram.server-choice.v1': saved
      }});
      if(saved !== 'server.teagram.io') {
        await page.getByRole('dialog', {name: 'Confirm this server'}).getByRole('button', {name: 'Confirm'}).click();
      }
      await appTookOver(page);
      // it talks to that server, so what it never sends there means something
      await expect.poll(() => seen.sockets, {timeout: 30_000}).toContain(hostnameOf(saved));

      await expect(card(page).getByRole('status').filter({hasText: /This link/})).toBeVisible();
      // the app's handlers for links load on demand
      await page.waitForTimeout(3000);
      await expect(card(page).getByRole('textbox', {name: 'Invite link or code'})).toHaveCount(0);
      expect(await page.evaluate(() => !!(window as any).__teagramPrivateUsernameInvitePending)).toBe(false);

      // signing in sends the calls that could take the invite along, before and after a reload
      const signIns = () => seen.calls.filter((call) => call.includes('auth.signIn')).length;
      for(const document of [1, 2]) {
        if(document === 2) {
          await page.reload({waitUntil: 'domcontentloaded'});
          await appTookOver(page);
        }
        await username(page).fill(USERNAME);
        await next(page).click();
        await expect.poll(signIns, {timeout: 90_000}).toBe(document);
        await expect(card(page).getByRole('textbox', {name: 'Password'})).toBeVisible();
      }

      for(const place of [await storedPlaces(page), ...[seen.requests, seen.carried, seen.calls].map((list) => list.join('\n'))]) {
        expect(place).not.toContain(code);
        expect(place).not.toContain(INVITE_SECRET);
      }
    });
  }
}

test('an invite without a host opens "Create account" with server.teagram.io saved, and stays out of storage', async({page}, testInfo) => {
  const seen = await openWeb(page, testInfo, {hash: `#~${INVITE_CODE}`, api: {registrationMode: 'invite'}, storage: {
    'teagram.server-choice.v1': 'server.teagram.io'
  }});
  await appTookOver(page);

  // the link handlers load on demand
  await expect(card(page).getByRole('textbox', {name: 'Invite link or code'})).toHaveValue(INVITE_SECRET, {timeout: 90_000});
  await expect(card(page).getByRole('status').filter({hasText: /This link/})).toHaveCount(0);
  await expectNoFullScreenPages(page);
  expect(await page.evaluate(() => localStorage.getItem('teagram.server-choice.v1'))).toBe('server.teagram.io');
  for(const place of [await storedPlaces(page), seen.requests.join('\n')]) {
    expect(place).not.toContain(INVITE_CODE);
    expect(place).not.toContain(INVITE_SECRET);
  }
});

for(const action of ['Next', 'Create account']) {
  test(`"${action}" with the saved host left unchanged goes on on that server`, async({page}, testInfo) => {
    await openWeb(page, testInfo, {api: {registrationMode: 'open'}, storage: {'teagram.server-choice.v1': OTHER_HOST}});
    await page.getByRole('dialog', {name: 'Confirm this server'}).getByRole('button', {name: 'Confirm'}).click();
    await appTookOver(page);
    await useAnother(page).click();
    await expect(serverField(page)).toHaveValue(OTHER_HOST, {timeout: 30_000});
    await username(page).fill(USERNAME);

    await card(page).getByRole('button', {name: action, exact: true}).click();

    if(action === 'Next') {
      await expect(card(page).getByRole('textbox', {name: 'Password'})).toBeVisible({timeout: 90_000});
      expect(await page.evaluate(() => (window as any).__calls)).toEqual([`auth.sendCode:${USERNAME}`, `auth.signIn:${USERNAME}`]);
    } else {
      await expect(card(page).getByRole('textbox', {name: 'Display name'})).toBeVisible({timeout: 90_000});
      await expect(username(page)).toHaveValue(USERNAME);
    }
  });
}

test('"Create account" for Teagram\'s server survives the reload that drops another server\'s worker', async({page}, testInfo) => {
  await page.addInitScript(() => {
    Object.defineProperty(ServiceWorkerContainer.prototype, 'controller', {configurable: true, get: (): unknown => ({
      postMessage() {}
    })});
  });
  const seen = await openWeb(page, testInfo, {api: {registrationMode: 'open'}, storage: {'teagram.server-choice.v1': OTHER_HOST}});
  await page.getByRole('dialog', {name: 'Confirm this server'}).getByRole('button', {name: 'Confirm'}).click();
  await appTookOver(page);
  await useAnother(page).click();
  await serverField(page).fill('web.teagram.io');
  const documents = seen.documents;

  await card(page).getByRole('button', {name: 'Create account', exact: true}).click();

  await expect(card(page).getByRole('textbox', {name: 'Display name'})).toBeVisible({timeout: 90_000});
  expect(seen.documents).toBe(documents + 1);
});
