import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {SERVER_CHANGE_KEY, SERVER_CHOICE_KEY} from '@config/serverSelection';

const mocks = vi.hoisted(() => ({
  // run once, as the startup link is validated or decoded
  duringValidation: undefined as () => void,
  duringDecode: undefined as () => void,
  route: vi.fn(async() => {}),
  saved: vi.fn(async() => {}),
  change: vi.fn(async() => {})
}));

vi.mock('@config/deploymentConfig', () => ({fetchTeagramDeploymentConfig: async(): Promise<undefined> => undefined}));
vi.mock('@config/serverSelection', async(importOriginal) => ({
  ...await importOriginal<typeof import('@config/serverSelection')>(),
  isServerSelectionOrigin: (host: string) => host !== 'chat.example'
}));
vi.mock('@helpers/validateFragmentLink', async(importOriginal) => {
  const actual = await importOriginal<typeof import('@helpers/validateFragmentLink')>();
  const run = (key: 'duringValidation' | 'duringDecode') => {
    const hook = mocks[key];
    mocks[key] = undefined;
    hook?.();
  };
  return {
    ...actual,
    validateStartupFragment: async(...args: Parameters<typeof actual.validateStartupFragment>) => {
      const valid = await actual.validateStartupFragment(...args);
      run('duringValidation');
      return valid;
    },
    isReadableFragment: async(fragment: string) => {
      const readable = await actual.isReadableFragment(fragment);
      run('duringDecode');
      return readable;
    }
  };
});
vi.mock('@lib/crossServerFragmentBoot', () => ({routeHostedStartupFragment: mocks.route}));
vi.mock('../bootstrapServerCard', () => ({createServerCard: () => ({saved: mocks.saved, change: mocks.change})}));

// version 1, type 4 (chat invite); a host, in base 40, is named before the hash
function chatLink(host?: string) {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz-._:';
  let value = BigInt(0);
  for(const character of host || '') value = value * BigInt(40) + BigInt(alphabet.indexOf(character) + 1);
  const name: number[] = [];
  for(; value > BigInt(0); value >>= BigInt(8)) name.unshift(Number(value & BigInt(255)));
  const bytes = host ? [0x64, name.length, ...name] : [0x44];
  return '#~' + Buffer.from([...bytes, ...new Array(16).fill(0xbb)]).toString('base64url');
}

const OLDER = chatLink();
const THIRD = chatLink('third.example');
const INVITE = '#~RQABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f';
const REFUSED = 'teagram.server-link-refused.v1';

const open = (hash: string) => history.replaceState(null, '', `/${hash}`);

async function start(before?: (capture: typeof import('@helpers/capturePrivateUsernameInvite')) => void) {
  vi.resetModules();
  const capture = await import('@helpers/capturePrivateUsernameInvite');
  before?.(capture);
  const {startBootstrap} = await import('@/bootstrap');
  await startBootstrap();
  return capture;
}

describe('a startup link replaced while it is read, with another server saved', () => {
  // what the address held when the server's card was asked for, which contacts the server
  let atCard: string;

  beforeEach(() => {
    localStorage.setItem(SERVER_CHOICE_KEY, 'chat.example');
    mocks.saved.mockImplementation(async() => { atCard = location.hash; });
  });

  afterEach(() => {
    mocks.duringValidation = mocks.duringDecode = undefined;
    mocks.route.mockReset();
    mocks.saved.mockReset();
    mocks.change.mockReset();
    localStorage.clear();
    sessionStorage.clear();
    open('');
  });

  it('leaves a newer link for a third server, which startup takes instead', async() => {
    open(OLDER);
    mocks.duringValidation = () => open(THIRD);

    await start();

    expect(atCard).toBe(THIRD);
    expect(mocks.route).toHaveBeenCalledWith(THIRD, expect.anything(), expect.anything());
    expect(sessionStorage.getItem(REFUSED)).toBeNull();
    expect(mocks.saved).toHaveBeenCalledOnce();
  }, 60_000);

  it('refuses a newer link for Teagram\'s server before that server is contacted', async() => {
    open(THIRD);
    mocks.duringValidation = () => open(OLDER);

    await start();

    expect(atCard).toBe('');
    expect(sessionStorage.getItem(REFUSED)).toBe('Teagram.Server.LinkRefused');
    expect(mocks.saved).toHaveBeenCalledOnce();
  }, 60_000);

  it('drops the older invite for a newer link, and keeps a server change under way', async() => {
    sessionStorage.setItem(SERVER_CHANGE_KEY, 'chat.example');
    mocks.duringDecode = () => open(THIRD);

    const capture = await start((capture) => capture.capturePrivateUsernameInviteFragment(INVITE));

    expect(location.hash).toBe(THIRD);
    expect(capture.getCapturedPrivateUsernameInvite()).toBeUndefined();
    expect(sessionStorage.getItem(REFUSED)).toBeNull();
    expect(mocks.change).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem(SERVER_CHANGE_KEY)).toBeNull();
  }, 60_000);
});
