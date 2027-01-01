import {createPublicKey} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {expect, test} from '@playwright/test';
import {captureState} from './registrationMocks';

const APP_HOST = 'web.teagram.io';
const SERVER_HOST = 'second-server.example.test';
const USERNAME = 'Alice_123';

test('shows the rate-limit text after server selection, keeps the username, then retries', async({page}, testInfo) => {
  const appOrigin = new URL(testInfo.project.use.baseURL as string);
  appOrigin.hostname = APP_HOST;
  appOrigin.protocol = 'https:';
  const appOriginString = appOrigin.origin;
  const rsaSpki = createPublicKey(readFileSync(resolve('scripts/fixtures/private-mtproto-public.pem')))
  .export({type: 'spki', format: 'der'}).toString('base64');
  const discovery = JSON.stringify({
    version: 1,
    mtproto: {endpoint: `${SERVER_HOST}:2443`, dc_id: 2, rsa_spki: rsaSpki},
    websocket: {endpoint: `wss://${SERVER_HOST}:2443/apiws`}
  });

  await page.context().route('**/*', async(route) => {
    const url = new URL(route.request().url());
    if(url.origin === appOriginString) {
      url.protocol = 'http:';
      url.hostname = 'localhost';
      const response = await route.fetch({url: url.toString(), maxRetries: 1});
      if(url.pathname === '/') {
        const headers = await response.headers();
        headers['content-security-policy'] = 'script-src \'self\' \'wasm-unsafe-eval\'; worker-src \'self\' blob:';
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
  });
  await page.context().routeWebSocket(/.*/, (socket) => {
    const url = new URL(socket.url());
    if((url.hostname === SERVER_HOST && url.pathname === '/apiws') || url.hostname === APP_HOST) return;
    socket.close();
  });

  await page.context().addInitScript((mock) => {
    (window as any).__signInRateLimitMock = mock;
    Object.defineProperty(window, 'apiManagerProxy', {
      configurable: true,
      set(proxy: any) {
        delete (window as any).apiManagerProxy;
        (window as any).apiManagerProxy = proxy;
        const invoke = proxy.invoke.bind(proxy);
        proxy.invoke = (type: string, payload: any, ...args: any[]) => {
          if(type === 'manager' && payload?.name === 'apiManager') {
            if(payload.method === 'getAppConfig') return Promise.resolve({registration_mode: 'open'});
            if(payload.method === 'invokeApi') {
              const [method] = payload.args;
              if(method === 'auth.sendCode') {
                const {sendCodeError} = (window as any).__signInRateLimitMock;
                if(sendCodeError) return Promise.reject({type: sendCodeError});
                return Promise.resolve({
                  _: 'auth.sentCode',
                  phone_code_hash: 'mock-registration-code-hash',
                  type: {_ : 'auth.sentCodeTypeApp', length: 5},
                  timeout: 60
                });
              }
              if(method === 'auth.signIn') return Promise.resolve({_ : 'auth.authorizationSignUpRequired'});
            }
          }
          return invoke(type, payload, ...args);
        };
      }
    });
  }, {sendCodeError: 'FLOOD_WAIT_600'});

  await page.goto(`${appOriginString}/?noWorker=1&noServiceWorker=1`, {waitUntil: 'domcontentloaded'});
  const auth = page.locator('#auth-pages');
  const username = auth.getByRole('textbox', {name: 'Username'});
  const server = auth.getByRole('textbox', {name: 'Server address'});
  await auth.getByRole('button', {name: 'Use another server'}).click({timeout: 30_000});
  await expect(server).toBeVisible({timeout: 30_000});
  await username.fill(USERNAME);
  await server.fill(SERVER_HOST);
  await auth.getByRole('button', {name: 'Next', exact: true}).click();

  const confirm = page.getByRole('dialog');
  await expect(confirm.getByText(SERVER_HOST, {exact: true})).toBeVisible();
  await confirm.getByRole('button', {name: 'Confirm', exact: true}).click();

  await expect(auth.getByRole('alert')).toHaveText('Too many attempts, try again later', {timeout: 30_000});
  await expect(auth.getByText(/Unable to sign in/)).toHaveCount(0);
  await expect(username).toBeEnabled();
  await expect(username).toHaveValue(USERNAME);
  await expect(auth.getByRole('button', {name: 'Next'})).toBeEnabled();
  await captureState(page, testInfo, 'private-username-flood-wait');

  await page.evaluate(() => {
    (window as any).__signInRateLimitMock.sendCodeError = undefined;
  });
  await auth.getByRole('button', {name: 'Next'}).click();

  await expect(auth.getByRole('alert')).toHaveText('invalid username or password');
  await expect(auth.getByText('Too many attempts, try again later')).toHaveCount(0);
  await captureState(page, testInfo, 'private-username-after-flood-wait');
});
