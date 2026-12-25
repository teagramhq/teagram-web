import '@/tests/mocks/chatInputIntegrationUi';
import {AppImManager} from '@lib/appImManager';

const callbacks = vi.hoisted(() => [] as Array<(event: MouseEvent) => unknown>);
vi.mock('@helpers/appWindow', async(importOriginal) => ({
  ...await importOriginal<typeof import('@helpers/appWindow')>(),
  bindActiveWindowListener: (_target: unknown, type: string, callback: (event: MouseEvent) => unknown) => {
    if(type === 'click') callbacks.push(callback);
    return () => {};
  }
}));

const AUTOLOGIN_TOKEN = 'autologin-token-value';

// * the app config names the autologin domains, the account config the token
function attachHandler() {
  const config = {autologin_token: AUTOLOGIN_TOKEN};
  const appConfig = {autologin_domains: ['contest.com']};
  const host = {
    managers: {
      apiManager: {
        getAppConfig: () => Promise.resolve(appConfig),
        getConfig: () => Promise.resolve(config)
      }
    },
    handleUrlAuth: () => {}
  };

  callbacks.length = 0;
  (AppImManager.prototype as unknown as {handleAutologinDomains(): void}).handleAutologinDomains.call(host);
  const handler = callbacks[callbacks.length - 1];
  expect(handler).toBeDefined();
  return handler;
}

// * the configs load asynchronously; the click is handled once they are in
async function clickLink(href: string) {
  const handler = attachHandler();
  await new Promise((resolve) => setTimeout(resolve));

  const anchor = document.createElement('a');
  anchor.href = href;
  document.body.append(anchor);
  // the handler reads and rewrites the href before it returns, the reset comes a tick later
  handler({target: anchor} as unknown as MouseEvent);
  const rewritten = anchor.href;
  anchor.remove();
  return rewritten;
}

describe('an autologin link', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  test('goes out as https with the token', async() => {
    const href = await clickLink('https://contest.com/page');

    const url = new URL(href);
    expect(url.protocol).toBe('https:');
    expect(url.searchParams.get('autologin_token')).toBe(AUTOLOGIN_TOKEN);
  });

  test('an http link is upgraded to https before the token travels', async() => {
    const href = await clickLink('http://contest.com/page');

    const url = new URL(href);
    expect(url.protocol).toBe('https:');
    expect(url.hostname).toBe('contest.com');
    expect(url.searchParams.get('autologin_token')).toBe(AUTOLOGIN_TOKEN);
  });

  test.each([
    'foo://contest.com/page',
    'javascript://contest.com/%0Aalert(1)',
    'ftp://contest.com/page'
  ])('a %s link gets no token', async(href) => {
    const rewritten = await clickLink(href);

    expect(rewritten).not.toContain(AUTOLOGIN_TOKEN);
    expect(rewritten).not.toContain('autologin_token');
  });
});
