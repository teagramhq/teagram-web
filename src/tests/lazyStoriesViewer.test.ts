const state = vi.hoisted(() => ({
  loads: 0,
  loadFailures: 0,
  opened: [] as {context: string, props: any}[],
  confirmation: vi.fn()
}));

vi.mock('@lib/solidjs/hotReloadGuardProvider', () => ({
  hotReloadGuard: {confirmationPopup: state.confirmation}
}));

async function setup() {
  vi.resetModules();
  const solid = await import('solid-js');
  const Context = solid.createContext('none');
  const record = (props: any) => state.opened.push({context: solid.useContext(Context), props});
  vi.doMock('@components/stories/viewer', () => {
    ++state.loads;
    if(state.loadFailures) {
      --state.loadFailures;
      throw new Error('offline');
    }

    return {createStoriesViewer: record, createStoriesViewerWithProvider: record};
  });

  return {
    solid,
    Context,
    lazy: await import('@components/stories/lazyViewer'),
    accounts: await import('@lib/accounts/getCurrentAccount')
  };
}

beforeEach(() => {
  state.loads = state.loadFailures = 0;
  state.opened.length = 0;
  state.confirmation.mockReset().mockRejectedValue('canceled');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function openInContext({solid, Context, lazy}: Awaited<ReturnType<typeof setup>>, onExit = vi.fn()) {
  let dispose!: () => void;
  solid.createRoot((_dispose) => {
    dispose = _dispose;
    solid.createComponent(Context.Provider, {
      value: 'stories',
      get children(): undefined {
        lazy.createStoriesViewer({onExit} as any);
        return undefined;
      }
    });
  });
  return {dispose, onExit};
}

test('loads the viewer on the first story opened, in the context it was asked for from', async() => {
  const env = await setup();
  expect(state.loads).toBe(0);

  openInContext(env);
  await vi.waitFor(() => expect(state.opened).toHaveLength(1));
  expect(state.opened[0].context).toBe('stories');

  // * and opens at once from then on
  openInContext(env);
  expect(state.opened).toHaveLength(2);
  expect(state.loads).toBe(1);
});

test('does not open for a caller that is gone before the viewer has loaded', async() => {
  const env = await setup();
  const {dispose, onExit} = openInContext(env);
  dispose();

  await vi.dynamicImportSettled();
  expect(state.opened).toHaveLength(0);
  expect(onExit).not.toHaveBeenCalled();
});

test('does not open over the account being switched to, and tells the caller', async() => {
  const env = await setup();
  const {onExit} = openInContext(env);
  env.accounts.setAccountSwitchingTo(2);

  await vi.waitFor(() => expect(onExit).toHaveBeenCalledOnce());
  expect(state.opened).toHaveLength(0);
});

test('offers to try again when the viewer fails to load, and tells the caller on cancel', async() => {
  const env = await setup();
  state.loadFailures = 1;
  const {onExit} = openInContext(env);

  await vi.waitFor(() => expect(onExit).toHaveBeenCalledOnce());
  expect(state.confirmation).toHaveBeenCalledOnce();
  expect(state.opened).toHaveLength(0);
});

test('opens a viewer with its own provider once loaded', async() => {
  const {solid, lazy} = await setup();
  const viewerProps = {onExit: vi.fn()} as any;
  solid.createRoot(() => lazy.createStoriesViewerWithProvider(viewerProps, {archive: true} as any));

  await vi.waitFor(() => expect(state.opened).toHaveLength(1));
  expect(state.opened[0].props).toBe(viewerProps);
});
