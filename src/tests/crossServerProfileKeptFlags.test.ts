// * a cross-server profile window starts on its profile server's own kept flags, not the default server's: the boot path
// * publishes the profile server through the real setActiveContext, so Modes, the log buffer and the workers all follow it

import {CROSS_SERVER_PROFILE_CONTEXT_KEY} from '@config/serverHost';

const PROFILE_HOST = 'chat.example';
const PROFILE_ID = `custom-${'a'.repeat(64)}`;
const DEFAULT_KEY = 'experimental_flags';
const PROFILE_KEY = `teagram-${PROFILE_ID}:experimental_flags`;

type RuntimeGlobal = typeof globalThis & {__TEAGRAM_ACTIVE_SERVER_ID__?: string};

vi.mock('@helpers/privateUsernameInviteHandoff', () => ({
  isPrivateUsernameInviteAccountHandoffPending: () => false,
  preparePrivateUsernameInviteAccountHandoff: vi.fn(),
  rejectPrivateUsernameInviteAccountHandoff: vi.fn(),
  capturePrivateUsernameInviteAccountHandoff: vi.fn(),
  rejectPendingPrivateUsernameInviteHandoff: vi.fn(),
  isPrivateUsernameInviteHandoffPending: () => false
}));

async function bootProfileWindow() {
  vi.resetModules();
  const flags = await import('@config/modes');
  const debug = await import('@config/debug');
  const logsBuffer = await import('@lib/debug/logsBuffer');
  const {makeWorkerURL} = await import('@helpers/setWorkerProxy');
  const {bootCrossServerProfileContext} = await import('@/bootstrapCrossServerProfile');
  const {setActiveServerContext} = await import('@config/activeServer');

  const element = () => document.createElement('div');
  const importApp = vi.fn(async() => undefined);
  const profileServer = {
    id: PROFILE_ID,
    host: PROFILE_HOST,
    target: {mode: 'private', endpoint: `wss://${PROFILE_HOST}/apiws`},
    guestSignUpEnabled: false
  };

  const booted = await bootCrossServerProfileContext({
    showPanel: () => ({shell: element(), card: element()}),
    createButton: () => document.createElement('button'),
    addError: vi.fn(),
    setServerSelectionPolicy: vi.fn(),
    resolveServerProfile: vi.fn(async() => ({id: PROFILE_ID, pinState: 'match', server: profileServer})) as any,
    probeWebSocket: vi.fn(async() => true),
    setActiveContext: setActiveServerContext,
    setConnectPolicy: vi.fn(),
    setServerSelectionAction: vi.fn(),
    createAppAction: vi.fn(() => ({})) as any,
    standBy: vi.fn(async() => undefined),
    openedLinkSinceStartup: () => false,
    startPrivateUsernameInviteHandoff: vi.fn(async() => undefined),
    rejectPendingPrivateUsernameInviteHandoff: vi.fn(async() => undefined),
    importApp,
    startLinkedSelection: vi.fn(async() => async() => {})
  } as any);

  return {booted, importApp, flags, debug, logsBuffer, makeWorkerURL};
}

describe('cross-server profile window kept flags', () => {
  beforeEach(() => {
    vi.stubEnv('DEV', false);
    sessionStorage.setItem(CROSS_SERVER_PROFILE_CONTEXT_KEY, JSON.stringify({host: PROFILE_HOST, ready: true}));
  });

  afterEach(() => {
    delete (globalThis as RuntimeGlobal).__TEAGRAM_ACTIVE_SERVER_ID__;
    sessionStorage.removeItem(CROSS_SERVER_PROFILE_CONTEXT_KEY);
    localStorage.removeItem(DEFAULT_KEY);
    localStorage.removeItem(PROFILE_KEY);
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('runs on the profile server\'s own kept flags, though the default server keeps others', async() => {
    // * the default server keeps debug and logs on; the profile server keeps only noObjectUrlRevoke
    localStorage.setItem(DEFAULT_KEY, JSON.stringify(['debug', 'logs']));
    localStorage.setItem(PROFILE_KEY, JSON.stringify(['noObjectUrlRevoke']));

    const {booted, importApp, flags, debug, logsBuffer, makeWorkerURL} = await bootProfileWindow();

    expect(booted).toBe(true);
    expect(importApp).toHaveBeenCalledOnce();
    expect((globalThis as RuntimeGlobal).__TEAGRAM_ACTIVE_SERVER_ID__).toBe(PROFILE_ID);
    // * Modes
    expect(flags.default.debug).toBe(false);
    expect(flags.default.logs).toBe(false);
    expect(flags.default.noObjectUrlRevoke).toBe(true);
    // * logging
    expect(debug.DEBUG).toBe(false);
    expect(logsBuffer.isLogBufferEnabled()).toBe(false);
    // * workers
    expect(flags.getLoadedWorkerFlags()).toEqual(['noObjectUrlRevoke']);
    const workerParams = makeWorkerURL('https://example.test/src/lib/mainWorker/index.worker.ts').searchParams;
    expect(workerParams.get('noObjectUrlRevoke')).toBe('1');
    expect(workerParams.get('debug')).toBeNull();
  });
});
