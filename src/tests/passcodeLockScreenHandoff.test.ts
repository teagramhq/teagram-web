import {beforeEach, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  saveKey: vi.fn(),
  takeHandoff: vi.fn(),
  lockScreen: vi.fn((): null => null)
}));
vi.mock('@lib/apiManagerProxy', () => ({default: {invoke: mocks.invoke}}));
vi.mock('@lib/passcode/keyHandoff', () => ({takeEncryptionKeyHandoff: mocks.takeHandoff}));
vi.mock('@lib/passcode/keyStore', () => ({default: {save: mocks.saveKey}}));
vi.mock('@lib/solidjs/lockScreenHotReloadGuardProvider', () => ({default: (props: any) => props.children}));
vi.mock('@components/appNavigationController', () => ({default: {}}));
vi.mock('@components/passcodeLock/passcodeLockScreen', () => ({default: mocks.lockScreen}));

/** The start of a page that an account switch has handed the key to */
async function start(answers: {saveEncryptionKey: () => Promise<void>, isLocked: () => Promise<boolean>}) {
  mocks.invoke.mockImplementation((type: keyof typeof answers) => answers[type]());
  const {default: controller} = await import('@components/passcodeLock/passcodeLockScreenController');
  const onLocked = vi.fn(async() => {});
  const onStarted = vi.fn();
  controller.waitForUnlock(onLocked).then(onStarted);
  return {controller, onLocked, onStarted};
}

const refuse = () => Promise.reject(new Error('the logout could not be finished'));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.takeHandoff.mockReturnValue(btoa('k'.repeat(32)));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

it('starts with a key the worker takes', async() => {
  const {onStarted, onLocked} = await start({saveEncryptionKey: async() => {}, isLocked: async() => true});

  await vi.waitFor(() => expect(onStarted).toHaveBeenCalled());
  expect(onLocked).not.toHaveBeenCalled();
  expect(mocks.saveKey).toHaveBeenCalledOnce();
  // * asked all the same: the worker of a custom server sends its settings with the answer, for the first paint
  expect(mocks.invoke).toHaveBeenCalledWith('isLocked', undefined);
});

it('shows the lock screen when the worker refuses the key and is locked', async() => {
  const {controller, onLocked, onStarted} = await start({saveEncryptionKey: refuse, isLocked: async() => true});

  await vi.waitFor(() => expect(mocks.lockScreen).toHaveBeenCalled());
  expect(onLocked).toHaveBeenCalledOnce();
  expect(onStarted).not.toHaveBeenCalled();
  expect(mocks.saveKey).not.toHaveBeenCalled();
  expect(console.error).toHaveBeenCalled();

  // * a post link waiting for the app: the passcode took the user's time, not the link's
  const clock = globalThis as {__TEAGRAM_LINK_ASKED_AT__?: number};
  clock.__TEAGRAM_LINK_ASKED_AT__ = 1;
  vi.spyOn(Date, 'now').mockReturnValueOnce(50_000);
  controller.unlock();
  expect(clock.__TEAGRAM_LINK_ASKED_AT__).toBe(50_000);
  delete clock.__TEAGRAM_LINK_ASKED_AT__;
  await vi.waitFor(() => expect(onStarted).toHaveBeenCalled());
  // * it leaves with an animation, which must not outlive the document of the test
  await vi.waitFor(() => expect(document.querySelector('.passcode-lock-screen')).toBeNull(), {timeout: 5000});
});

it('starts when the worker refuses the key but is not locked', async() => {
  const {onLocked, onStarted} = await start({saveEncryptionKey: refuse, isLocked: async() => false});

  await vi.waitFor(() => expect(onStarted).toHaveBeenCalled());
  expect(onLocked).not.toHaveBeenCalled();
});

it('tells the worker what the tab has kept of the sign-in card', async() => {
  window.sessionStorage.setItem('card', '1 night');

  const {onStarted} = await start({saveEncryptionKey: refuse, isLocked: async() => false});

  await vi.waitFor(() => expect(onStarted).toHaveBeenCalled());
  expect(mocks.invoke).toHaveBeenCalledWith('isLocked', '1 night');
  window.sessionStorage.clear();
});

it('leaves it to the worker to lock where the browser denies session storage', async() => {
  const denied = vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
    throw new DOMException('denied', 'SecurityError');
  });

  const {onStarted} = await start({saveEncryptionKey: refuse, isLocked: async() => false});

  await vi.waitFor(() => expect(onStarted).toHaveBeenCalled());
  expect(mocks.invoke).toHaveBeenCalledWith('isLocked', undefined);
  expect(console.error).toHaveBeenCalledWith('key handoff', expect.objectContaining({name: 'SecurityError'}));
  // * which also removes the key an older build left on disk, whatever the tab storage does
  expect(mocks.takeHandoff).toHaveBeenCalled();
  denied.mockRestore();
});
