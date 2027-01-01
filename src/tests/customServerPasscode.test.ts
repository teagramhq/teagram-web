import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

import type {Database} from '@config/databases';
import {SETTINGS_INIT} from '@config/state';
import {joinDeepPath} from '@helpers/object/setDeepProperty';

// * a fake key that simply xors the payload
const KEY = {id: 0x2b} as any as CryptoKey;
const NEW_KEY = {id: 0x2c} as any as CryptoKey;
const crypt = (bytes: Uint8Array, key = KEY) => new Uint8Array(Array.from(bytes, (byte) => byte ^ (key as any).id));
const encryptForTest = (data: unknown, key = KEY) => crypt(new TextEncoder().encode(JSON.stringify(data)), key);

vi.mock('@lib/crypto/cryptoMessagePort', () => ({
  default: {
    invokeCryptoNew: async({args: [{key, data, encryptedData}]}: any) => {
      const result = new Uint8Array(data ?? encryptedData).map((byte) => byte ^ key.id);
      // * what AES-GCM fails with when the key is another one. Every record is a JSON object
      if(encryptedData && result[0] !== '{'.charCodeAt(0)) throw Object.assign(new Error('wrong key'), {name: 'OperationError'});
      return result;
    }
  }
}));

const PASSCODE = 'right';
const NEW_PASSCODE = 'new';
const hash = (passcode: string) => new TextEncoder().encode(passcode);
const entry = () => ({verificationHash: hash(PASSCODE), verificationSalt: new Uint8Array([2]), encryptionSalt: new Uint8Array([3])});
const newEntry = () => ({...entry(), verificationHash: hash(NEW_PASSCODE), encryptionSalt: new Uint8Array([4])});
vi.mock('@lib/passcode/utils', () => ({
  hashPasscode: async(passcode: string) => hash(passcode),
  deriveEncryptionKey: async(_passcode: string, salt: Uint8Array) => salt[0] === newEntry().encryptionSalt[0] ? NEW_KEY : KEY,
  createEncryptionArtifactsForPasscode: async() => ({...entry(), encryptionKey: KEY})
}));

const invoke = vi.hoisted(() => ({
  worker: undefined as (type: string, payload?: any) => Promise<any>,
  saveSettings: undefined as (settings: any) => Promise<any>,
  getState: undefined as () => Promise<any>,
  setPageSettings: undefined as (settings: any) => void
}));
vi.mock('@lib/solidjs/hotReloadGuard', () => ({useLockScreenHotReloadGuard: () => ({
  rootScope: {dispatchEvent: () => {}, managers: {appStateManager: {getState: () => invoke.getState()}}},
  apiManagerProxy: {invoke: (type: string, payload?: any) => invoke.worker(type, payload), invokeVoid: () => {}, serviceMessagePort: {invoke: async() => {}}}
})}));
vi.mock('@stores/appSettings', () => ({
  useAppSettings: () => [{}, (_: string, __: string, enabled: boolean) => invoke.saveSettings({...SETTINGS_INIT, passcode: {enabled}})],
  setAppSettingsSilent: (settings: any) => invoke.setPageSettings?.(settings)
}));
vi.mock('@components/passcodeLock/passcodeLockScreenController', () => ({default: {lock: async() => {}}}));

// * what `index.worker.ts` starts besides its message handlers
const handlers = vi.hoisted(() => ({}) as Record<string, (payload?: any, source?: any) => any>);
const port = vi.hoisted(() => ({invokeVoid: vi.fn(), invoke: vi.fn(async() => {}), invokeExceptSourceAsync: vi.fn(async() => {})}));
vi.mock('@lib/mainWorker/mainMessagePort', () => ({default: class {
  public static getInstance() { return port; }
  public static getMasterInstance() {}
  public addMultipleEventsListeners(listeners: any) { Object.assign(handlers, listeners); }
  public invoke(...args: any[]) { return (port.invoke as any)(...args); }
  public invokeVoid(...args: any[]) { port.invokeVoid(...args); }
  public invokeExceptSourceAsync() { return port.invokeExceptSourceAsync(); }
}}));
const stateManagers = vi.hoisted(() => ({}) as Record<number, any>);
vi.mock('@appManagers/appManagersManager', () => ({default: {start() {}, getManagersByAccount() {}, stateManagersByAccount: stateManagers}}));
vi.mock('@appManagers/appTabsManager', () => ({default: {start() {}}}));
vi.mock('@appManagers/pushSingleManager', () => ({default: {name: 'pushSingleManager', registerAgain() {}}}));
vi.mock('@lib/mainWorker/telegramStickerPackTokenStorageManager', () => ({default: {name: 'telegramStickerPackTokenStorageManager'}}));
vi.mock('@lib/mainWorker/useAutoLock', () => ({useAutoLock: () => ({})}));
vi.mock('@lib/mtproto/transports/controller', () => ({default: {}}));

const SERVER_ID = `custom-${'a'.repeat(64)}`;
const OTHER_SERVER_ID = `custom-${'b'.repeat(64)}`;
/** Where a tab keeps the theme of the card shown before a server is chosen */
const SIGN_IN_THEME_KEY = 'card';
const runtime = globalThis as any;
const setServer = (id?: string) => { runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = id; };

const load = async() => {
  const [{default: commonStateStorage}, {default: DeferredIsUsingPasscode}, {default: EncryptionKeyStore}] = await Promise.all([
    import('@lib/commonStateStorage'), import('@lib/passcode/deferredIsUsingPasscode'), import('@lib/passcode/keyStore')
  ]);
  return {commonStateStorage, DeferredIsUsingPasscode, EncryptionKeyStore};
};

/** A page runs what `bootstrap.ts` imports, then learns its server, then loads the app */
async function openPage(serverId = SERVER_ID) {
  vi.resetModules();
  setServer();
  await import('@/bootstrap');
  setServer(serverId);
  const page = await load();
  const [{usePasscodeActions}, {default: sessionStorage}] = await Promise.all([import('@lib/passcode/actions'), import('@lib/sessionStorage')]);
  // * a page has its worker do this
  (sessionStorage as any).encryptedStorageProxy = (type: string, ...args: any[]) => invoke.worker('localStorageEncryptedProxy', {type, args});
  return {...page, ...usePasscodeActions()};
}

/** A worker is started for its server */
async function openWorker(serverId = SERVER_ID) {
  vi.resetModules();
  setServer(serverId);
  const worker = await load();
  const [{default: EncryptedStorageLayer}, {default: sessionStorage}, {default: AccountController}, {default: encryptAccounts}, {getCommonDatabaseState}, snapshots] = await Promise.all([
    import('@lib/encryptedStorageLayer'), import('@lib/sessionStorage'), import('@lib/accounts/accountController'),
    import('@lib/passcode/encryptAccounts'), import('@config/databases/state'), import('@lib/chatPageSnapshot'),
    import('@lib/mainWorker/index.worker')
  ]);
  const layer = EncryptedStorageLayer.getInstance(getCommonDatabaseState(), 'localStorage__encrypted');
  (sessionStorage as any).encryptedStorageProxy = (type: string, ...args: any[]) => (layer as any)[type](...args);
  (sessionStorage as any).warnAboutEncrypting = () => false;
  invoke.saveSettings = (settings) => worker.commonStateStorage.set({settings});
  invoke.getState = async() => ({settings: SETTINGS_INIT});
  const pagePort = {}; // * what the worker is told a message is from
  invoke.worker = async(type, payload) => {
    if(type === 'localStorageEncryptedProxy') return (layer as any)[payload.type](...payload.args);
    return handlers[type]?.(payload, pagePort);
  };
  return {...worker, AccountController, snapshots, sessionStorage, encryptAccounts};
}

/** The themes of the sign-in card a server has taken */
const TAKEN_DB: Database<any> = {name: 'teagram-card-themes', version: 1, stores: [{name: 'taken'}]};
const COMMON = 'tweb-common';
const OWN = `tweb-${SERVER_ID}-common`;
const OTHER_OWN = `tweb-${OTHER_SERVER_ID}-common`;

async function access(name: string, storeName: string, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest, db?: Database<any>) {
  const [{default: IDBStorage}, {getCommonDatabaseState}] = await Promise.all([import('@lib/files/idb'), import('@config/databases/state')]);
  const storage = new IDBStorage(db ?? {...getCommonDatabaseState(), name}, storeName as any) as any;
  return storage.getObjectStore(mode, run);
}
const read = (name: string, key: string, storeName = 'session', db?: Database<any>) => access(name, storeName, 'readonly', (store) => store.get(key), db);
const write = (name: string, key: string, value: unknown, storeName = 'session', db?: Database<any>) =>
  access(name, storeName, 'readwrite', (store) => store.put(value, key), db);

/** The database the managers of the first account open, the server's one whatever server is set */
async function getAccountDatabase(commonName: string): Promise<Database<any>> {
  const {getDatabaseState} = await import('@config/databases/state');
  return {...getDatabaseState(1), name: commonName.replace('common', 'account-1')};
}

const settingsOf = (enabled: boolean) => ({...SETTINGS_INIT, passcode: {enabled}});

beforeAll(() => {
  runtime.Uint8Array = new TextEncoder().encode('').constructor;
});

beforeEach(async() => {
  vi.resetModules(); // * a logout closes the connections of its tab
  setServer();
  localStorage.clear();
  window.sessionStorage.clear();
  invoke.setPageSettings = undefined;
  for(const name of [COMMON, OWN, OTHER_OWN]) {
    for(const storeName of ['session', 'localStorage__encrypted']) await access(name, storeName, 'readwrite', (store) => store.clear());
  }
  await access('', 'taken', 'readwrite', (store) => store.clear(), TAKEN_DB);
});

afterEach(() => {
  setServer();
  vi.restoreAllMocks();
});

/** Turned on in the previous build: the page wrote the passcode to its database, the worker the flag and the accounts */
async function turnOnInPreviousBuild() {
  await write(COMMON, 'passcode', entry());
  await write(COMMON, 'settings', settingsOf(true));
  await write(OWN, 'settings', settingsOf(true));
  await write(OWN, 'data', encryptForTest({account1: {userId: 7}}), 'localStorage__encrypted');
}

describe('a passcode turned on for a custom server in the previous build', () => {
  beforeEach(turnOnInPreviousBuild);

  it.each([false, true])('locks the first start and unlocks with the account signed in, default server started before: %s', async(startDefault) => {
    if(startDefault) {
      const page = await openPage('default');
      expect(await page.DeferredIsUsingPasscode.isUsingPasscode()).toBe(false);
      await page.commonStateStorage.set({settings: await page.commonStateStorage.get('settings')});
      expect((await read(COMMON, 'settings')).passcode.enabled).toBe(false);
    }

    const page = await openPage();
    const worker = await openWorker();
    expect(await page.DeferredIsUsingPasscode.isUsingPasscode()).toBe(true);
    expect(await worker.DeferredIsUsingPasscode.isUsingPasscode()).toBe(true);
    expect((await page.commonStateStorage.get('settings')).passcode.enabled).toBe(true);

    expect(await page.isMyPasscode('wrong')).toBe(false);
    expect(await page.isMyPasscode(PASSCODE)).toBe(true);
    await page.unlockWithPasscode(PASSCODE);
    expect((await worker.AccountController.get(1)).userId).toBe(7);
  });

  it('sends the page what the default server holds, with no account in the first slot', async() => {
    await write(OWN, 'data', encryptForTest({account2: {userId: 7}}), 'localStorage__encrypted');
    await write(COMMON, 'settings', {...settingsOf(true), passcode: {enabled: true, autoLockTimeoutMins: 5}, temperatureUnit: 'fahrenheit'});
    await write(OWN, 'settings', savedSettings({theme: 'night'}));

    const tab = await start();

    // * what the first account's load has then: the defaults, not what the store of the default server holds
    expect(tab.loaded.passcode.enabled).toBe(false);
    expect(tab.sent.passcode).toMatchObject({autoLockTimeoutMins: 5});
    expect(tab.sent).toHaveProperty('temperatureUnit', undefined);
  });

  it('stays on whatever a tab saves in the settings', async() => {
    const worker = await openWorker();

    await worker.commonStateStorage.set({settings: {...settingsOf(false), messagesTextSize: 20} as any});

    expect(await read(OWN, 'settings')).toMatchObject({messagesTextSize: 20, passcode: {enabled: true}});
    expect(await (await openPage()).DeferredIsUsingPasscode.isUsingPasscode()).toBe(true);
    expect(await (await openWorker()).DeferredIsUsingPasscode.isUsingPasscode()).toBe(true);
  });

  it('refuses what a tab that believes it is off writes', async() => {
    const worker = await openWorker();
    worker.DeferredIsUsingPasscode.resolveDeferred(false);

    await expect(worker.AccountController.updateStorageForLegacy({dc2_auth_key: 'secret', userId: 1 as any})).rejects.toThrow('passcode');
  });

  it('keeps the chat page snapshots blocked', async() => {
    const {snapshots} = await openWorker();
    await expect(snapshots.enableChatPageSnapshots()).rejects.toThrow('passcode');
  });

  it('stays on until a logout of everything has finished', async() => {
    await openWorker();
    const {default: clearPasscodeStorage} = await import('@lib/passcode/clearPasscodeStorage');

    await expect(clearPasscodeStorage(() => [Promise.reject(new Error('disk failure'))])).rejects.toThrow('disk failure');
    expect(await (await openWorker()).DeferredIsUsingPasscode.isUsingPasscode()).toBe(true);

    const {default: clearAgain} = await import('@lib/passcode/clearPasscodeStorage');
    await clearAgain(() => []);
    expect(await (await openWorker()).DeferredIsUsingPasscode.isUsingPasscode()).toBe(false);
  });
});

describe('the passcode of a custom server', () => {
  it('turns on, and is asked for after a reload', async() => {
    const page = await openPage();
    await openWorker();

    await page.enablePasscode(PASSCODE);

    // * the page keeps it where the previous build does
    expect(await read(COMMON, 'passcode')).toMatchObject({recoveryPending: false});
    expect(await read(OWN, 'passcode')).toBeUndefined();
    expect(await (await openPage()).DeferredIsUsingPasscode.isUsingPasscode()).toBe(true);
    expect(await (await openWorker()).DeferredIsUsingPasscode.isUsingPasscode()).toBe(true);
  });

  it.each([
    ['before the accounts are encrypted', false], ['right after', true]
  ])('is on exactly when the accounts are encrypted, with another tab saving its settings and a setup that stops %s', async(_name, isEncrypted) => {
    const tab = await openWorker();
    const worker = await openWorker();
    await worker.sessionStorage.set({account1: {userId: 7}} as any);
    worker.EncryptionKeyStore.save(KEY);
    // * what the page stores first
    await write(COMMON, 'passcode', {...entry(), recoveryPending: true});

    const {default: IDBStorage} = await import('@lib/files/idb');
    const compareAndSave = IDBStorage.prototype.compareAndSave;
    vi.spyOn(IDBStorage.prototype, 'compareAndSave').mockImplementationOnce(async function(this: any, ...args) {
      await tab.commonStateStorage.set({settings: settingsOf(false) as any});
      if(!isEncrypted) throw new Error('stopped');
      return compareAndSave.apply(this, args);
    });
    const encryptEncryptable = worker.sessionStorage.encryptEncryptable.bind(worker.sessionStorage);
    vi.spyOn(worker.sessionStorage, 'encryptEncryptable').mockImplementationOnce(async(...args) => {
      await encryptEncryptable(...args);
      throw new Error('stopped');
    });

    await expect(worker.encryptAccounts()).rejects.toThrow('stopped');

    vi.restoreAllMocks();
    expect(!!await read(OWN, 'data', 'localStorage__encrypted')).toBe(isEncrypted);
    const reloadedPage = await openPage();
    const reloaded = await openWorker();
    expect(await reloadedPage.DeferredIsUsingPasscode.isUsingPasscode()).toBe(isEncrypted);
    expect(await reloaded.DeferredIsUsingPasscode.isUsingPasscode()).toBe(isEncrypted);
    if(isEncrypted) {
      await reloadedPage.unlockWithPasscode(PASSCODE);
      expect(await read(COMMON, 'passcode')).toMatchObject({recoveryPending: false});
    }
    expect((await reloaded.AccountController.get(1)).userId).toBe(7);
  });

  it('keeps the other settings when it turns on, and needs none', async() => {
    const {encryptAccounts, sessionStorage} = await openWorker();
    vi.spyOn(sessionStorage, 'encryptEncryptable').mockResolvedValue(undefined);

    await encryptAccounts();
    expect(await read(OWN, 'settings')).toEqual({passcode: {enabled: true}});

    await write(OWN, 'settings', {messagesTextSize: 20, passcode: {enabled: false, autoLockTimeoutMins: 5}});
    await encryptAccounts();
    expect(await read(OWN, 'settings')).toEqual({messagesTextSize: 20, passcode: {enabled: true, autoLockTimeoutMins: 5}});
  });

  it('stays on when a tab saves its settings while the accounts are being encrypted', async() => {
    const worker = await openWorker();
    vi.spyOn(worker.sessionStorage, 'encryptEncryptable').mockImplementation(async() => {
      await worker.commonStateStorage.set({settings: settingsOf(false) as any});
      await write(OWN, 'data', encryptForTest({}), 'localStorage__encrypted');
    });

    await worker.encryptAccounts();

    expect(await (await openWorker()).DeferredIsUsingPasscode.isUsingPasscode()).toBe(true);
  });

  it.each([
    ['once: turns on', 1], ['every time: is undone', Infinity]
  ])('keeps the account when a tab of the previous build takes the flag off meanwhile, and putting it back fails %s', async(_name, failures) => {
    const page = await openPage();
    const worker = await openWorker();
    await worker.sessionStorage.set({account1: {userId: 7}} as any);

    const {default: IDBStorage} = await import('@lib/files/idb');
    const save = IDBStorage.prototype.save;
    const encryptEncryptable = worker.sessionStorage.encryptEncryptable.bind(worker.sessionStorage);
    vi.spyOn(worker.sessionStorage, 'encryptEncryptable').mockImplementationOnce(async(...args) => {
      await encryptEncryptable(...args);
      await write(OWN, 'settings', settingsOf(false));
      vi.spyOn(IDBStorage.prototype, 'save').mockImplementation(function(this: any, ...args: Parameters<typeof save>) {
        // * only the flag is written without any keys
        return !args[0].length && failures-- > 0 ? Promise.reject(new Error('disk failure')) : save.apply(this, args);
      });
    });

    const enabled = failures === 1;
    if(enabled) await page.enablePasscode(PASSCODE);
    else await expect(page.enablePasscode(PASSCODE)).rejects.toThrow();

    vi.restoreAllMocks();
    expect(!!await read(OWN, 'data', 'localStorage__encrypted')).toBe(enabled);
    expect(!!await read(COMMON, 'passcode')).toBe(enabled);
    const reloadedPage = await openPage();
    const reloaded = await openWorker();
    expect(await reloadedPage.DeferredIsUsingPasscode.isUsingPasscode()).toBe(enabled);
    expect(await reloaded.DeferredIsUsingPasscode.isUsingPasscode()).toBe(enabled);
    if(enabled) await reloadedPage.unlockWithPasscode(PASSCODE);
    expect((await reloaded.AccountController.get(1)).userId).toBe(7);
  });

  it('is not the one of the default server', async() => {
    await write(COMMON, 'passcode', entry());
    await write(COMMON, 'settings', settingsOf(true));
    await write(COMMON, 'data', encryptForTest({account1: {userId: 1}}), 'localStorage__encrypted');

    expect(await (await openPage()).DeferredIsUsingPasscode.isUsingPasscode()).toBe(false);
    expect(await (await openWorker()).DeferredIsUsingPasscode.isUsingPasscode()).toBe(false);
    expect(await (await openPage('default')).DeferredIsUsingPasscode.isUsingPasscode()).toBe(true);
  });
});

it('takes a record left behind without the passcode for a dead one on the default server', async() => {
  await write(COMMON, 'settings', settingsOf(true));
  await write(COMMON, 'data', encryptForTest({}), 'localStorage__encrypted');

  expect(await (await openPage('default')).DeferredIsUsingPasscode.isUsingPasscode()).toBe(false);
});

it.each([
  ['the default server', 'default', COMMON], ['a custom server', SERVER_ID, OWN]
])('turns on over what a removed passcode has left behind on %s, and does not bring it back', async(_name, serverId, database) => {
  const accountDatabase = await getAccountDatabase(database);
  const users = accountDatabase.name;
  await write(database, 'settings', settingsOf(false));
  await write(database, 'data', encryptForTest({account1: {userId: 1}, account2: {userId: 2}}, NEW_KEY), 'localStorage__encrypted');
  await write(users, 'data', encryptForTest({1: {id: 1}}, NEW_KEY), 'users__encrypted', accountDatabase);

  const page = await openPage(serverId);
  const worker = await openWorker(serverId);
  const {default: AppStorage} = await import('@lib/storage');
  new AppStorage(accountDatabase, 'users'); // * the managers open the stores of every account
  await write(users, '7', {id: 7}, 'users', accountDatabase);
  await worker.sessionStorage.set({account1: {userId: 7}} as any);

  await page.enablePasscode(PASSCODE);

  const reloadedPage = await openPage(serverId);
  const reloaded = await openWorker(serverId);
  expect(await reloaded.DeferredIsUsingPasscode.isUsingPasscode()).toBe(true);
  await reloadedPage.unlockWithPasscode(PASSCODE);
  expect((await reloaded.AccountController.get(1)).userId).toBe(7);
  expect((await reloaded.AccountController.get(2)).userId).toBeUndefined();
  const record = await read(users, 'data', 'users__encrypted', accountDatabase);
  expect(JSON.parse(new TextDecoder().decode(crypt(record)))).toEqual({7: {id: 7}});
});

describe.each([['the default server', 'default', COMMON], ['a custom server', SERVER_ID, OWN]])('a logout of everything on %s that has not finished', (_name, serverId, database) => {
  beforeEach(async() => {
    await write(COMMON, 'passcode', entry());
    await write(database, 'settings', settingsOf(true));
    await write(database, 'data', encryptForTest({account1: {userId: 7}}), 'localStorage__encrypted');
  });

  const logOutHalfway = async() => {
    await openWorker(serverId);
    const {default: clearPasscodeStorage} = await import('@lib/passcode/clearPasscodeStorage');
    await expect(clearPasscodeStorage(() => [Promise.reject(new Error('disk failure'))])).rejects.toThrow('disk failure');
    expect(await read(database, 'data', 'localStorage__encrypted')).toBeUndefined();
  };

  /** `undefined` while there is no answer */
  const settled = (promise: Promise<unknown>) => Promise.race([promise, new Promise<void>((resolve) => setTimeout(resolve, 300))]);
  const askIsLocked = () => settled(handlers.isLocked(undefined, {}));
  /** Over the port of the page: a custom server's page listens to the broadcasts of the default one */
  const expectReload = async(ask: () => Promise<unknown> = askIsLocked) => {
    port.invokeVoid.mockClear();
    const answer = ask();
    await vi.waitFor(() => expect(port.invokeVoid).toHaveBeenCalledWith('event', expect.objectContaining({name: 'logging_out'})), {timeout: 4000});
    expect(await answer).toBeUndefined();
  };

  it('is finished by the next start, which then is a signed-out one', async() => {
    await logOutHalfway();
    await openPage(serverId);
    await openWorker(serverId);

    await expectReload();

    const page = await openPage(serverId);
    const worker = await openWorker(serverId);
    expect(await page.DeferredIsUsingPasscode.isUsingPasscode()).toBe(false);
    expect(await handlers.isLocked(undefined, {})).toBe(false);
    expect((await worker.AccountController.get(1)).userId).toBeUndefined();
    await worker.AccountController.update(1, {userId: 9 as any});
    expect((await (await openWorker(serverId)).AccountController.get(1)).userId).toBe(9);
  });

  it('does not hold up the start of a tab that has handed its key over', async() => {
    await openWorker(serverId);
    const tab = {};
    await handlers.saveEncryptionKey(KEY, tab);
    // * another tab has begun to log out since
    await write(database, 'passcode', {...entry(), loggingOut: true});
    port.invokeVoid.mockClear();

    expect(await settled(handlers.isLocked(undefined, tab))).toBe(false);
    expect(port.invokeVoid).not.toHaveBeenCalledWith('event', expect.objectContaining({name: 'logging_out'}));
  });

  it('sends the key back to a tab whose handoff has failed on its way to the other tabs', async() => {
    await openWorker(serverId);
    const tab = {};
    port.invokeExceptSourceAsync.mockRejectedValueOnce(new Error('a tab is gone'));
    await expect(handlers.saveEncryptionKey(KEY, tab)).rejects.toThrow('a tab is gone');
    port.invoke.mockClear();

    expect(await handlers.isLocked(undefined, tab)).toBe(false);
    expect(port.invoke).toHaveBeenCalledWith('saveEncryptionKey', KEY, undefined, tab);
  });

  it('is asked to be finished again when that fails too', async() => {
    await logOutHalfway();
    await openWorker(serverId);
    const {default: CacheStorageController} = await import('@lib/files/cacheStorage');
    vi.spyOn(CacheStorageController, 'deleteAllStorages').mockRejectedValueOnce(new Error('disk failure'));

    expect(await handlers.isLocked(undefined, {})).toBe(true);
    expect(await askIsLocked()).toBeUndefined();
  });

  it('reloads a tab that has started before another one finishes it', async() => {
    const worker = await openWorker(serverId);
    expect(await worker.DeferredIsUsingPasscode.isUsingPasscode()).toBe(true);
    for(const storeName of ['session', 'localStorage__encrypted']) await access(database, storeName, 'readwrite', (store) => store.clear());

    await expectReload();
    await openWorker(serverId);
    expect(await handlers.isLocked(undefined, {})).toBe(false);
  });

  it('does not take a newer sign-in with it when another tab finishes it first', async() => {
    const worker = await openWorker(serverId);
    // * what this tab has read before it got the lock
    vi.spyOn(worker.commonStateStorage, 'get').mockResolvedValueOnce({...entry(), loggingOut: true} as any);

    await expectReload();
    const reloaded = await openWorker(serverId);
    expect(await handlers.isLocked(undefined, {})).toBe(true);
    reloaded.EncryptionKeyStore.save(KEY);
    expect((await reloaded.AccountController.get(1)).userId).toBe(7);
  });

  const unlock = (page: Awaited<ReturnType<typeof openPage>>) => settled(page.unlockWithPasscode(PASSCODE).then(() => 'unlocked'));

  it('is finished by the passcode when a tab on the lock screen outlives the one logging out', async() => {
    await openWorker(serverId);
    const {default: clearPasscodeStorage} = await import('@lib/passcode/clearPasscodeStorage');
    const page = await openPage(serverId);
    await openWorker(serverId);
    expect(await handlers.isLocked(undefined, {})).toBe(true);
    await expect(clearPasscodeStorage(() => [Promise.reject(new Error('disk failure'))])).rejects.toThrow('disk failure');

    await expectReload(() => unlock(page));
    await openWorker(serverId);
    expect(await handlers.isLocked(undefined, {})).toBe(false);
  });

  it.each([false, true])('stays locked with the right passcode while it cannot be finished, with a setup to recover: %s', async(recoveryPending) => {
    await write(COMMON, 'passcode', {...entry(), recoveryPending});
    await logOutHalfway();
    const page = await openPage(serverId);
    const worker = await openWorker(serverId);
    const {default: CacheStorageController} = await import('@lib/files/cacheStorage');
    const deletion = vi.spyOn(CacheStorageController, 'deleteAllStorages').mockRejectedValue(new Error('disk failure'));
    expect(await handlers.isLocked(undefined, {})).toBe(true);

    await expect(page.unlockWithPasscode(PASSCODE)).rejects.toThrow();

    expect(worker.EncryptionKeyStore.getUndeferred()).toBeNull();
    expect(await handlers.isLocked(undefined, {})).toBe(true);
    expect(await read(database, 'data', 'localStorage__encrypted')).toBeUndefined();
    if(recoveryPending) return;
    expect(page.EncryptionKeyStore.getUndeferred()).toBeNull();
    deletion.mockRestore();
    await expectReload(() => unlock(page));
  });

  it('keeps a new tab locked while it cannot be finished, though the worker is unlocked', async() => {
    await openWorker(serverId);
    await handlers.saveEncryptionKey(KEY, {});
    expect(await handlers.isLocked(undefined, {})).toBe(false);
    const {default: clearPasscodeStorage} = await import('@lib/passcode/clearPasscodeStorage');
    const {default: CacheStorageController} = await import('@lib/files/cacheStorage');
    vi.spyOn(CacheStorageController, 'deleteAllStorages').mockRejectedValue(new Error('disk failure'));
    await expect(clearPasscodeStorage(() => [Promise.reject(new Error('disk failure'))])).rejects.toThrow('disk failure');

    expect(await handlers.isLocked(undefined, {})).toBe(true);
  });

  describe('with the locks tabs share', () => {
    beforeEach(() => {
      const queues = new Map<string, Promise<unknown>>();
      Object.defineProperty(navigator, 'locks', {configurable: true, value: {request: (name: string, ...args: any[]) => {
        const result = (queues.get(name) ?? Promise.resolve()).then(() => args[args.length - 1]());
        queues.set(name, result.catch(() => {}));
        return result;
      }}});
    });

    afterEach(() => {
      delete (navigator as any).locks;
    });

    it('does not wait for itself when another tab has ended a setup', async() => {
      const page = await openPage(serverId);
      const worker = await openWorker(serverId);
      await write(database, 'passcode', {...entry(), loggingOut: true});
      // * read by the page before the other tab ended it
      vi.spyOn(page.commonStateStorage, 'get').mockResolvedValueOnce({...entry(), recoveryPending: true} as any).mockResolvedValueOnce(entry() as any);

      await expectReload(() => unlock(page));
      expect(worker.EncryptionKeyStore.getUndeferred()).toBeNull();
    });

    it('begins only after a key that has passed the check is taken', async() => {
      await openWorker(serverId);
      const {default: clearPasscodeStorage} = await import('@lib/passcode/clearPasscodeStorage');
      const page = await openPage(serverId);
      const worker = await openWorker(serverId);
      const order: string[] = [];
      const save = worker.EncryptionKeyStore.save.bind(worker.EncryptionKeyStore);
      vi.spyOn(worker.EncryptionKeyStore, 'save').mockImplementation((key) => {
        order.push('key');
        save(key);
      });
      let logout: Promise<unknown>;
      const {default: IDBStorage} = await import('@lib/files/idb');
      const getAllKeys = IDBStorage.prototype.getAllKeys;
      vi.spyOn(IDBStorage.prototype, 'getAllKeys').mockImplementation(async function(this: any, ...args: any[]) {
        const value = await (getAllKeys as any).apply(this, args);
        // * the last thing the check reads
        if(!logout) {
          logout = clearPasscodeStorage(() => [Promise.resolve(order.push('cleared'))]);
          // * enough for it to end, if nothing holds it back
          await settled(logout);
        }
        return value;
      } as any);

      await page.unlockWithPasscode(PASSCODE);
      await logout;

      expect(order).toEqual(['key', 'cleared']);
    });

    it('refuses the key of a passcode that another tab changes while the unlock waits, and takes the new one', async() => {
      const other = await openWorker(serverId);
      other.EncryptionKeyStore.save(KEY);
      const {changePasscode} = handlers;
      const page = await openPage(serverId);
      const worker = await openWorker(serverId);
      const {saveEncryptionKey} = handlers;
      const waiting = new Promise<void>((resolve) => {
        handlers.saveEncryptionKey = (...args) => {
          const saved = saveEncryptionKey(...args);
          resolve(); // * it has asked for the lock by now
          return saved;
        };
      });

      // * the page of the other tab holds the lock around the whole change
      const change = other.snapshots.withPasscodeSnapshotLock(async() => {
        await waiting;
        await changePasscode({toStore: newEntry(), encryptionKey: NEW_KEY}, {});
      });
      await expect(page.unlockWithPasscode(PASSCODE)).rejects.toThrow('passcode');
      await change;

      expect(worker.EncryptionKeyStore.getUndeferred()).toBeNull();
      expect(page.EncryptionKeyStore.getUndeferred()).toBeNull();
      expect(await handlers.isLocked(undefined, {})).toBe(true);

      // * the page of a custom server does not hear of the change yet: it keeps the passcode elsewhere
      await write(COMMON, 'passcode', newEntry());
      expect(await page.isMyPasscode(PASSCODE)).toBe(false);
      expect(await page.isMyPasscode(NEW_PASSCODE)).toBe(true);
      await page.unlockWithPasscode(NEW_PASSCODE);
      expect(await handlers.isLocked(undefined, {})).toBe(false);
      expect((await worker.AccountController.get(1)).userId).toBe(7);
    });

    it('gives a locked tab the users it has asked for before another tab changes the passcode', async() => {
      const accountDatabase = await getAccountDatabase(database);
      await write(accountDatabase.name, 'data', encryptForTest({7: {id: 7}}), 'users__encrypted', accountDatabase);
      /** The managers open the stores of every account as the worker starts */
      const openUsers = async() => {
        const {default: AppStorage} = await import('@lib/storage');
        return new AppStorage(accountDatabase, 'users');
      };
      const other = await openWorker(serverId);
      other.EncryptionKeyStore.save(KEY);
      await openUsers();
      const {changePasscode} = handlers;
      const page = await openPage(serverId);
      await openWorker(serverId);
      const {default: IDBStorage} = await import('@lib/files/idb');
      const fetch = vi.spyOn(IDBStorage.prototype, 'get');
      const users = (await openUsers()).getAll();
      expect(await settled(users)).toBeUndefined();

      await changePasscode({toStore: newEntry(), encryptionKey: NEW_KEY}, {});
      await write(COMMON, 'passcode', newEntry());
      await page.unlockWithPasscode(NEW_PASSCODE);

      expect(await users).toEqual([{id: 7}]);
      expect(fetch.mock.contexts.filter((storage: any) => storage.storeName === 'users__encrypted')).toHaveLength(1);
    });

    it('takes no key once it has begun, marked or not', async() => {
      await openWorker(serverId);
      const [{default: clearPasscodeStorage}, {default: storage}] = await Promise.all([
        import('@lib/passcode/clearPasscodeStorage'), import('@lib/commonStateStorage')
      ]);
      const page = await openPage(serverId);
      const worker = await openWorker(serverId);
      let begin: () => void;
      const begun = new Promise<void>((resolve) => begin = resolve);
      const get = storage.get.bind(storage);
      vi.spyOn(storage, 'get').mockImplementationOnce(async(...args) => {
        begin();
        await new Promise((resolve) => setTimeout(resolve, 300));
        return get(...args);
      });
      const logout = clearPasscodeStorage(() => []);
      await begun;

      await expectReload(async() => {
        const unlocked = page.unlockWithPasscode(PASSCODE).then(() => 'unlocked');
        await logout;
        return settled(unlocked);
      });
      expect(worker.EncryptionKeyStore.getUndeferred()).toBeNull();
    });
  });

  it('refuses a key when another tab has finished it and turned a passcode on since', async() => {
    const page = await openPage(serverId);
    const worker = await openWorker(serverId);
    vi.spyOn(worker.commonStateStorage, 'get').mockResolvedValueOnce({...entry(), loggingOut: true} as any);

    await expect(page.unlockWithPasscode(PASSCODE)).rejects.toThrow('passcode');
    expect(worker.EncryptionKeyStore.getUndeferred()).toBeNull();
    expect(await read(database, 'data', 'localStorage__encrypted')).toBeDefined();
  });
});

/** The worker's state managers, those of its accounts */
async function setStateManagers() {
  const {default: AppStateManager} = await import('@appManagers/appStateManager');
  for(const accountNumber of [1, 2, 3, 4] as const) stateManagers[accountNumber] = new AppStateManager(accountNumber);
  const managers = Object.values(stateManagers);
  for(const manager of managers) {
    manager.onSettingsUpdate = (settings: any) => {
      managers.filter((other) => other !== manager).forEach((other) => other.updateLocalState('settings', settings));
    };
  }
}

/**
 * A page's start, with the worker of its server: the lock screen if it asks for one, then what is saved is loaded and
 * sent to the worker, which keeps it
 */
async function start(serverId = SERVER_ID, arrangeWorker?: (worker: Awaited<ReturnType<typeof openWorker>>) => unknown) {
  const page = await openPage(serverId);
  const {default: loadStates} = await import('@appManagers/utils/state/loadState');
  const worker = await openWorker(serverId);
  await arrangeWorker?.(worker);
  await setStateManagers();
  const stateManager = stateManagers[1];
  invoke.getState = () => stateManager.getState();
  invoke.saveSettings = ({passcode}) => stateManager.setByKey(joinDeepPath('settings', 'passcode', 'enabled'), passcode.enabled);

  /** The settings the worker has sent to the page, which puts them over its own */
  const takeSentSettings = () => {
    const sent = port.invokeVoid.mock.calls.filter(([type, event]) => type === 'event' && event.name === 'settings_updated');
    port.invokeVoid.mockClear();
    return sent.map(([, event]) => event.args[0].settings).pop();
  };

  const source = {}; // * the tab's port
  port.invokeVoid.mockClear();
  const isLocked: boolean = await handlers.isLocked(window.sessionStorage.getItem(SIGN_IN_THEME_KEY), source);
  const lockScreenSettings = takeSentSettings();
  if(isLocked) await page.unlockWithPasscode(PASSCODE);

  const states = await loadStates();
  const {state: pushState} = handlers;
  const managers = {...stateManagers};
  /** The start push of a tab */
  const push = async() => {
    Object.assign(stateManagers, managers); // * those of this tab's worker
    port.invokeVoid.mockClear();
    [isCardTaken] = await Promise.all(([1, 2, 3, 4] as const).map((accountNumber) => {
      return pushState(structuredClone({...states[accountNumber], accountNumber}), source);
    }));
    return takeSentSettings();
  };
  /** What the worker answers the first account's push with: whether the tab is to forget its card theme */
  let isCardTaken: boolean;
  const sent = await push();
  await (await stateManager.resetStoragesPromise).callback();
  const settings = {...states[1].common.settings, ...sent};

  /** What a control of the settings screen does */
  const change = (path: string, value: unknown) => stateManager.setByKey(joinDeepPath('settings', ...path.split('.')), value);
  return {...page, ...worker, isLocked, lockScreenSettings, settings, change, push, loaded: states[1].common.settings, sent, isCardTaken};
}

/** The worker, and it alone, cannot read the settings of the default server */
async function failDefaultSettingsRead() {
  const {default: IDBStorage} = await import('@lib/files/idb');
  const get = IDBStorage.prototype.get;
  vi.spyOn(IDBStorage.prototype, 'get').mockImplementation(function(this: any, ...args: any[]) {
    return this.idb.name === COMMON && args[0] === 'settings' ? Promise.reject(new Error('disk failure')) : (get as any).apply(this, args);
  } as any);
}

const readTaken = (when: string) => read('', when, 'taken', TAKEN_DB);

/** The record of the themes servers have taken cannot be written */
async function failTakenRecord() {
  const {default: IDBStorage} = await import('@lib/files/idb');
  const save = IDBStorage.prototype.save;
  vi.spyOn(IDBStorage.prototype, 'save').mockImplementation(function(this: any, ...args: Parameters<typeof save>) {
    const [value] = ([] as unknown[]).concat(args[1]);
    return value === true ? Promise.reject(new Error('disk failure')) : save.apply(this, args);
  });
}

const signIn = async(serverId = SERVER_ID) => {
  const {AccountController} = await openWorker(serverId);
  await AccountController.update(1, {userId: 7 as any, dc2_auth_key: 'ab'.repeat(256), dcId: 2});
};

const savedSettings = (overrides: Record<string, unknown> = {}) => ({...structuredClone(SETTINGS_INIT), ...overrides});

const changed = {
  'theme': 'night',
  'messagesTextSize': 20,
  'notifications.sound': true,
  'autoDownload.photo.contacts': false
};
const expectChanged = (settings: any) => {
  expect(settings).toMatchObject({theme: 'night', messagesTextSize: 20, notifications: {sound: true}, autoDownload: {photo: {contacts: false}}});
};

describe.each([['signed in', true], ['signed out, never used before', false]])('the settings of a custom server, %s', (_name, isSignedIn) => {
  beforeEach(async() => {
    if(isSignedIn) await signIn();
  });

  it('survive a reload, and the next one', async() => {
    const tab = await start();
    for(const [path, value] of Object.entries(changed)) await tab.change(path, value);

    for(let reload = 0; reload < 2; ++reload) {
      expectChanged((await start()).settings);
      expectChanged(await read(OWN, 'settings'));
    }
  });
});

describe('the settings of a custom server and of the default one', () => {
  beforeEach(async() => {
    await signIn();
    await signIn('default');
  });

  it('do not change each other', async() => {
    await write(COMMON, 'settings', savedSettings({messagesTextSize: 14}));
    await write(OWN, 'settings', savedSettings({messagesTextSize: 18}));
    const custom = await start();

    await custom.change('theme', 'night');
    expect(await read(COMMON, 'settings')).toMatchObject({theme: 'system', messagesTextSize: 14});

    const other = await start('default');
    expect(other.settings).toMatchObject({theme: 'system', messagesTextSize: 14});
    await other.change('theme', 'tinted');
    expect(await read(OWN, 'settings')).toMatchObject({theme: 'night', messagesTextSize: 18});
    expect((await start()).settings).toMatchObject({theme: 'night', messagesTextSize: 18});
    expect((await start('default')).settings).toMatchObject({theme: 'tinted', messagesTextSize: 14});
  });

  it('draws the first paint without emptying the passcode part of the page when the default one has saved nothing', async() => {
    await write(OWN, 'settings', savedSettings({theme: 'night'}));

    const tab = await start();

    expect(tab.lockScreenSettings).toMatchObject({theme: 'night'});
    // * what the page is sent goes over its own, so an empty key would take that away
    expect(tab.lockScreenSettings).not.toHaveProperty('passcode');
  });

  it('turning the passcode on writes only its part to the store of the default one', async() => {
    await write(COMMON, 'settings', savedSettings({messagesTextSize: 14}));
    await write(OWN, 'settings', savedSettings({messagesTextSize: 18, theme: 'night'}));
    const tab = await start();

    await tab.enablePasscode(PASSCODE);

    expect(await read(COMMON, 'settings')).toMatchObject({theme: 'system', messagesTextSize: 14});
  });

  it('a change in one tab is not undone by another tab of the server', async() => {
    await write(COMMON, 'settings', savedSettings());
    const first = await start();
    await first.change('theme', 'night');

    expect((await start()).settings.theme).toBe('night');
    expect(await read(OWN, 'settings')).toMatchObject({theme: 'night'});
  });

  it('takes the passcode part from the store of the default one', async() => {
    await write(COMMON, 'settings', savedSettings({messagesTextSize: 14, passcode: {...SETTINGS_INIT.passcode, autoLockTimeoutMins: 5}}));
    await write(OWN, 'settings', savedSettings({messagesTextSize: 18, passcode: {...SETTINGS_INIT.passcode, autoLockTimeoutMins: 9}}));

    const {settings} = await start();

    expect(settings).toMatchObject({messagesTextSize: 18, passcode: {autoLockTimeoutMins: 5}});
    expect(await read(OWN, 'settings')).toMatchObject({messagesTextSize: 18, passcode: {autoLockTimeoutMins: 5}});
  });

  it('starts a server without settings with those of the default one, which it keeps from then on', async() => {
    await write(COMMON, 'settings', savedSettings({messagesTextSize: 14, theme: 'night'}));

    expect((await start()).settings).toMatchObject({messagesTextSize: 14, theme: 'night'});
    await write(COMMON, 'settings', savedSettings({messagesTextSize: 12, theme: 'day'}));

    expect((await start()).settings).toMatchObject({messagesTextSize: 14, theme: 'night'});
  });

  it('writes no settings when those of the server cannot be read', async() => {
    const common = savedSettings({messagesTextSize: 14});
    const own = savedSettings({messagesTextSize: 18});
    await write(COMMON, 'settings', common);
    await write(OWN, 'settings', own);

    const tab = await start(SERVER_ID, (worker) => {
      vi.spyOn(worker.commonStateStorage, 'getStrict').mockRejectedValue(new Error('disk failure'));
    });
    await tab.change('messagesTextSize', 20);

    expect(tab.settings).toMatchObject({messagesTextSize: 14});
    expect(await read(OWN, 'settings')).toEqual(own);
    expect(await read(COMMON, 'settings')).toEqual(common);
  });

  it('reads them again at the next start push of the same worker, and saves from then on', async() => {
    await write(COMMON, 'settings', savedSettings({messagesTextSize: 14}));
    await write(OWN, 'settings', savedSettings({messagesTextSize: 18}));
    const tab = await start(SERVER_ID, (worker) => {
      vi.spyOn(worker.commonStateStorage, 'getStrict').mockRejectedValue(new Error('disk failure'));
    });
    await tab.change('messagesTextSize', 20);
    vi.restoreAllMocks(); // * the disk can be read again

    expect(await tab.push()).toMatchObject({messagesTextSize: 18});
    await tab.change('theme', 'night');

    expect(await read(OWN, 'settings')).toMatchObject({messagesTextSize: 18, theme: 'night'});
  });

  it('a theme changed on the sign-in card replaces the saved one, once, and nothing else', async() => {
    // * what the card writes, before the page reloads for the chosen server
    await write(COMMON, 'settings', savedSettings({theme: 'night', messagesTextSize: 14}));
    await write(OWN, 'settings', savedSettings({theme: 'day', messagesTextSize: 18, lastThemeNames: {dark: 'tinted', light: 'light'}}));
    window.sessionStorage.setItem(SIGN_IN_THEME_KEY, '1 night');

    const tab = await start();
    const expected = {theme: 'night', messagesTextSize: 18, lastThemeNames: {dark: 'night', light: 'light'}};
    expect(tab.settings).toMatchObject(expected);
    // * the record of what the server has taken stays with the server
    expect(tab.sent).not.toHaveProperty('takenSignInTheme');
    expect(tab.lockScreenSettings).not.toHaveProperty('takenSignInTheme');
    expect(await read(OWN, 'settings')).toMatchObject(expected);

    await tab.change('theme', 'day');
    expect((await start()).settings.theme).toBe('day');
  });

  it('takes the theme of the sign-in card from its own tab, whatever another tab starts meanwhile', async() => {
    await signIn(OTHER_SERVER_ID);
    await write(OWN, 'settings', savedSettings({theme: 'tinted'}));
    await write(OTHER_OWN, 'settings', savedSettings({theme: 'day'}));
    // * what the tab with the card keeps
    window.sessionStorage.setItem(SIGN_IN_THEME_KEY, '1 night');

    window.sessionStorage.clear(); // * another tab
    expect((await start()).settings.theme).toBe('tinted');

    window.sessionStorage.setItem(SIGN_IN_THEME_KEY, '1 night'); // * back in the first one, at the server it chose
    expect((await start(OTHER_SERVER_ID)).settings.theme).toBe('night');
    expect(await read(OTHER_OWN, 'settings')).toMatchObject({theme: 'night'});
    expect(await read(OWN, 'settings')).toMatchObject({theme: 'tinted'});
  });

  it('gives the page none of the default server\'s values for what the server has not set', async() => {
    await write(COMMON, 'settings', savedSettings({temperatureUnit: 'fahrenheit', logsDiffView: true}));
    await write(OWN, 'settings', savedSettings());
    const tab = await start();
    const {useAppSettings, setAppSettingsSilent} = await vi.importActual<typeof import('@stores/appSettings')>('@stores/appSettings');

    // * what the page does: its own load, then what the worker sends over it
    setAppSettingsSilent(structuredClone(tab.loaded));
    setAppSettingsSilent(structuredClone(tab.sent));

    const [pageSettings] = useAppSettings();
    expect(pageSettings.temperatureUnit).toBeUndefined();
    expect(pageSettings.logsDiffView).toBeUndefined();
  });

  it('sends the page the theme of the server before the start, with no passcode either', async() => {
    await write(COMMON, 'settings', savedSettings({theme: 'day'}));
    await write(OWN, 'settings', savedSettings({theme: 'night'}));

    const tab = await start();

    expect(tab.isLocked).toBe(false);
    expect(tab.lockScreenSettings).toMatchObject({theme: 'night'});
  });

  it('turning the passcode on leaves whole settings where the default server has none, for the next server', async() => {
    await write(OWN, 'settings', savedSettings({theme: 'night'}));
    await (await start()).enablePasscode(PASSCODE);

    expect((await read(COMMON, 'settings')).themes).toEqual(SETTINGS_INIT.themes);

    await signIn(OTHER_SERVER_ID);
    expect((await start(OTHER_SERVER_ID)).settings.themes).toEqual(SETTINGS_INIT.themes);
  });

  it('records the cards of two tabs that start at once, each with a worker of its own', async() => {
    await write(OWN, 'settings', savedSettings({theme: 'tinted'}));
    // * without shared workers every tab has one
    const openTake = async() => {
      await openWorker();
      const {parseSignInTheme, takeSignInTheme} = await import('@lib/mainWorker/serverSettings');
      return (kept: string) => takeSignInTheme(parseSignInTheme(kept));
    };
    const [first, second] = [await openTake(), await openTake()];

    await Promise.all([first('1 night'), second('2 day')]);

    for(const kept of ['1 night', '2 day']) {
      window.sessionStorage.setItem(SIGN_IN_THEME_KEY, kept);
      expect((await start()).settings.theme).toBe('tinted');
    }
  });

  it('starts when saving the settings fails, and keeps the theme of the sign-in card to take again', async() => {
    await write(OWN, 'settings', savedSettings({theme: 'tinted'}));
    window.sessionStorage.setItem(SIGN_IN_THEME_KEY, '1 night');

    const tab = await start(SERVER_ID, async() => {
      const {default: IDBStorage} = await import('@lib/files/idb');
      const save = IDBStorage.prototype.save;
      // * what the storage itself sees of a disk that cannot be written
      vi.spyOn(IDBStorage.prototype, 'save').mockImplementation(function(this: any, ...args: Parameters<typeof save>) {
        return ([] as string[]).concat(args[0]).includes('settings') ? Promise.reject(new Error('disk failure')) : save.apply(this, args);
      });
    });

    expect(tab.settings).toMatchObject({theme: 'night'});
    expect(tab.isCardTaken).toBeFalsy();
    expect(await readTaken('1')).toBeUndefined();
    vi.restoreAllMocks();
    expect((await start()).settings.theme).toBe('night');
    expect(await read(OWN, 'settings')).toMatchObject({theme: 'night'});
  });

  it('a later push of a tab does not undo what another tab has saved meanwhile, each with a worker of its own', async() => {
    await write(OWN, 'settings', savedSettings({messagesTextSize: 18}));
    const second = await start();
    const first = await start();
    await first.change('messagesTextSize', 20);

    await second.push();

    expect(await read(OWN, 'settings')).toMatchObject({messagesTextSize: 20});
  });

  it('does not take the theme of the sign-in card again once the default server is signed out of', async() => {
    await write(OWN, 'settings', savedSettings({theme: 'tinted'}));
    window.sessionStorage.setItem(SIGN_IN_THEME_KEY, '1 night');
    await (await start()).change('theme', 'day');

    // * what signing out of its last account does to the default server's store
    await access(COMMON, 'session', 'readwrite', (store) => store.clear());

    expect((await start()).settings.theme).toBe('day');
  });

  it('does not put the theme of the card over a later choice when the record of it fails', async() => {
    await write(OWN, 'settings', savedSettings({theme: 'tinted'}));
    window.sessionStorage.setItem(SIGN_IN_THEME_KEY, '1 night');
    const tab = await start(SERVER_ID, failTakenRecord);
    await tab.change('theme', 'day');
    vi.restoreAllMocks();

    expect((await start()).settings.theme).toBe('day');
  });

  it.each([['the default server', 'default'], ['a custom server', SERVER_ID]])('has the tab forget the theme of the card that %s has taken, recorded or not', async(_name, serverId) => {
    window.sessionStorage.setItem(SIGN_IN_THEME_KEY, '1 night');

    const tab = await start(serverId, failTakenRecord);

    expect(await readTaken('1')).toBeUndefined();
    expect(tab.isCardTaken).toBe(true);
  });

  it('keeps saving the settings of the server when only the default one\'s cannot be read', async() => {
    await write(COMMON, 'settings', savedSettings({messagesTextSize: 14}));
    await write(OWN, 'settings', savedSettings({messagesTextSize: 18}));
    const tab = await start(SERVER_ID, failDefaultSettingsRead);

    expect(tab.sent).toMatchObject({messagesTextSize: 18});
    await tab.change('messagesTextSize', 20);
    expect(await read(OWN, 'settings')).toMatchObject({messagesTextSize: 20});
  });

  it('draws a locked start in the theme of the server when only the default one\'s settings cannot be read', async() => {
    await turnOnInPreviousBuild();
    await write(OWN, 'settings', savedSettings({theme: 'night', passcode: {enabled: true}}));

    const tab = await start(SERVER_ID, failDefaultSettingsRead);

    expect(tab.isLocked).toBe(true);
    expect(tab.lockScreenSettings).toMatchObject({theme: 'night'});
    expect(tab.lockScreenSettings).not.toHaveProperty('passcode');
  });

  it('sends nothing before the start when the settings of the server cannot be read', async() => {
    await write(COMMON, 'settings', savedSettings({theme: 'night'}));
    const {commonStateStorage} = await openWorker();
    vi.spyOn(commonStateStorage, 'getStrict').mockRejectedValue(new Error('disk failure'));
    port.invokeVoid.mockClear();

    await handlers.isLocked('1 night', {});

    expect(port.invokeVoid.mock.calls.filter(([type, event]) => type === 'event' && event.name === 'settings_updated')).toHaveLength(0);
  });

  it('writes nothing to the store of the server before the start push', async() => {
    const own = savedSettings({theme: 'tinted'});
    await write(OWN, 'settings', own);
    await openWorker();

    await handlers.isLocked('1 night', {});

    expect(await read(OWN, 'settings')).toEqual(own);
  });

  it('takes nothing but a theme from what the tab has kept of the sign-in card', async() => {
    await write(OWN, 'settings', savedSettings({theme: 'tinted'}));
    for(const kept of ['1 purple', 'x night']) {
      window.sessionStorage.setItem(SIGN_IN_THEME_KEY, kept);
      expect((await start()).settings.theme).toBe('tinted');
    }
  });

  it.each(['default', 'server-selection'])('recovering a passcode setup gives the page its whole settings, as before, on %s', async(serverId) => {
    await signIn(serverId);
    await write(COMMON, 'settings', savedSettings({messagesTextSize: 14}));
    await (await start(serverId)).enablePasscode(PASSCODE);
    await write(COMMON, 'passcode', {...await read(COMMON, 'passcode'), recoveryPending: true});
    const page = await openPage(serverId);
    await openWorker(serverId);
    const setPageSettings = vi.fn();
    invoke.setPageSettings = setPageSettings;

    await page.unlockWithPasscode(PASSCODE);

    expect(setPageSettings.mock.calls[0][0]).toMatchObject({messagesTextSize: 14, passcode: {enabled: true}});
  });

  it('runs the pushes of two tabs that start at once on one worker one after another', async() => {
    await write(OWN, 'settings', savedSettings({theme: 'tinted'}));
    await openPage();
    const {default: loadStates} = await import('@appManagers/utils/state/loadState');
    await openWorker();
    await setStateManagers();
    const tabs = [{}, {}];
    for(const source of tabs) await handlers.isLocked('1 night', source);
    const states = await loadStates();
    const {default: IDBStorage} = await import('@lib/files/idb');
    const save = vi.spyOn(IDBStorage.prototype, 'save');

    await Promise.all(tabs.map((source) => handlers.state(structuredClone({...states[1], accountNumber: 1}), source)));

    // * the second one has found the first one's settings, and written nothing over them
    const takes = save.mock.calls.filter(([, value]) => value === true); // * the records of taken themes
    expect(takes).toHaveLength(1);
    expect(await read(OWN, 'settings')).toMatchObject({theme: 'night'});
  });

  it('completes a record with no theme from the defaults, before the start and at it', async() => {
    await write(COMMON, 'settings', savedSettings({theme: 'night'}));
    await write(OWN, 'settings', {passcode: {enabled: false}});

    const tab = await start();

    // * no themes before the start: the page takes its built-in ones then
    expect(tab.lockScreenSettings).toMatchObject({theme: 'system', themes: []});
    expect(tab.settings).toMatchObject({theme: 'system', themes: SETTINGS_INIT.themes});
  });

  it('does not take the theme of the card to another server once the default one is signed out of', async() => {
    await signIn(OTHER_SERVER_ID);
    await write(OTHER_OWN, 'settings', savedSettings({theme: 'day'}));
    window.sessionStorage.setItem(SIGN_IN_THEME_KEY, '1 night');
    await start();

    await access(COMMON, 'session', 'readwrite', (store) => store.clear());

    expect((await start(OTHER_SERVER_ID)).settings.theme).toBe('day');
  });

  it('holds every account back until the settings of the server are read', async() => {
    await write(OWN, 'settings', savedSettings({customDeviceModel: 'Desk'}));
    await openPage();
    const {default: loadStates} = await import('@appManagers/utils/state/loadState');
    const {commonStateStorage} = await openWorker();
    await setStateManagers();
    const source = {};
    await handlers.isLocked(null, source);
    const states = await loadStates();
    const getStrict = commonStateStorage.getStrict.bind(commonStateStorage);
    vi.spyOn(commonStateStorage, 'getStrict').mockImplementation(async(key) => {
      await new Promise((resolve) => setTimeout(resolve, 100)); // * a slow disk
      return getStrict(key);
    });

    const pushes = ([1, 2] as const).map((accountNumber) => {
      return handlers.state(structuredClone({...states[accountNumber], accountNumber}), source);
    });
    // * what the managers of an account wait for before they are made
    await stateManagers[2].resetStoragesPromise;

    expect((await stateManagers[2].getState()).settings?.customDeviceModel).toBe('Desk');
    await Promise.all(pushes);
  });

  it('keeps the settings of the server when the record of taken themes cannot be read', async() => {
    await write(OWN, 'settings', savedSettings({theme: 'tinted'}));
    window.sessionStorage.setItem(SIGN_IN_THEME_KEY, '1 night');

    const tab = await start(SERVER_ID, async() => {
      const {default: IDBStorage} = await import('@lib/files/idb');
      const get = IDBStorage.prototype.get;
      vi.spyOn(IDBStorage.prototype, 'get').mockImplementation(function(this: any, ...args: any[]) {
        return args[0] === '1' ? Promise.reject(new Error('disk failure')) : (get as any).apply(this, args);
      });
    });
    vi.restoreAllMocks(); // * the record can be read again
    await tab.push(); // * the second push of the same start
    await tab.change('messagesTextSize', 20);

    expect(tab.settings).toMatchObject({theme: 'tinted'});
    expect(await read(OWN, 'settings')).toMatchObject({theme: 'tinted', messagesTextSize: 20});
    // * it cannot be told whether a server has taken it: it is given up, not kept to go over a later choice
    expect(tab.isCardTaken).toBe(true);
    window.sessionStorage.removeItem(SIGN_IN_THEME_KEY); // * what the page does then
    await tab.change('theme', 'day');
    expect((await start()).settings.theme).toBe('day');
  });

  it('keeps its own theme when it was not changed on the sign-in card', async() => {
    await write(COMMON, 'settings', savedSettings({theme: 'night'}));
    await write(OWN, 'settings', savedSettings({theme: 'tinted'}));

    expect((await start()).settings.theme).toBe('tinted');
  });

  it('a theme changed on the sign-in card for the default server is not carried to another one', async() => {
    await write(COMMON, 'settings', savedSettings({theme: 'night'}));
    window.sessionStorage.setItem(SIGN_IN_THEME_KEY, '1 night');
    await write(OWN, 'settings', savedSettings({theme: 'tinted'}));

    await start('default');

    expect((await start()).settings.theme).toBe('tinted');
  });

  it('completes what an older version has saved', async() => {
    const {chatTips, ...older} = savedSettings({messagesTextSize: 18});
    await write(OWN, 'settings', older);

    expect((await start()).settings).toMatchObject({messagesTextSize: 18, chatTips: SETTINGS_INIT.chatTips});
  });

  it('draws the lock screen in the theme of the server', async() => {
    await write(COMMON, 'settings', savedSettings({theme: 'day'}));
    await (await start()).enablePasscode(PASSCODE);
    await write(OWN, 'settings', {...await read(OWN, 'settings'), theme: 'night'});

    const tab = await start();

    expect(tab.isLocked).toBe(true);
    expect(tab.lockScreenSettings).toMatchObject({theme: 'night', passcode: {enabled: true}});
  });

  it('recovering a passcode setup gives the page only its part of the store of the default one', async() => {
    await (await start()).enablePasscode(PASSCODE);
    await write(COMMON, 'passcode', {...await read(COMMON, 'passcode'), recoveryPending: true});
    const page = await openPage();
    await openWorker();
    const setPageSettings = vi.fn();
    invoke.setPageSettings = setPageSettings;

    await page.unlockWithPasscode(PASSCODE);

    expect(setPageSettings.mock.calls.map(([settings]) => Object.keys(settings))).toEqual([['passcode']]);
  });
});

/** Both stores' parts of the passcode */
async function readPasscode() {
  const [record, settings, ownRecord, ownSettings] = await Promise.all([
    read(COMMON, 'passcode'), read(COMMON, 'settings'), read(OWN, 'passcode'), read(OWN, 'settings')
  ]);
  return {record, part: settings?.passcode, ownRecord, ownPart: ownSettings?.passcode};
}

describe('the passcode through a start, a theme change and a reload of a custom server', () => {
  const part = (enabled: boolean, autoLockTimeoutMins: number) => ({...SETTINGS_INIT.passcode, enabled, autoLockTimeoutMins});

  beforeEach(async() => {
    await signIn();
    await write(COMMON, 'settings', savedSettings({passcode: part(false, 5)}));
    await write(OWN, 'settings', savedSettings({passcode: part(false, 5)}));
  });

  const expectThroughout = async(isLocked: boolean, expected: Awaited<ReturnType<typeof readPasscode>>) => {
    const tab = await start();
    expect(tab.isLocked).toBe(isLocked);
    expect(await readPasscode()).toEqual(expected);

    await tab.change('theme', 'night');
    expect(await readPasscode()).toEqual(expected);

    const reloaded = await start();
    expect(reloaded.isLocked).toBe(isLocked);
    expect(await readPasscode()).toEqual(expected);
    return reloaded;
  };

  it('off on both', async() => {
    await expectThroughout(false, {record: undefined, part: part(false, 5), ownRecord: undefined, ownPart: part(false, 5)});
  });

  it('on for this server only', async() => {
    await (await start()).enablePasscode(PASSCODE);
    const record = await read(COMMON, 'passcode');
    const common = (await read(COMMON, 'settings')).passcode;

    const tab = await expectThroughout(true, {record, part: common, ownRecord: undefined, ownPart: {...common, enabled: true}});

    expect(await tab.isMyPasscode('wrong')).toBe(false);
    expect(await tab.isMyPasscode(PASSCODE)).toBe(true);
  });

  it('on for the default server only', async() => {
    await write(COMMON, 'passcode', entry());
    await write(COMMON, 'settings', savedSettings({passcode: part(true, 5)}));
    await write(COMMON, 'data', encryptForTest({}), 'localStorage__encrypted');

    await expectThroughout(false, {record: entry(), part: part(true, 5), ownRecord: undefined, ownPart: part(false, 5)});
  });

  it('turned on for this server, then off again', async() => {
    await (await start()).enablePasscode(PASSCODE);
    await (await start()).disablePasscode();
    const common = (await read(COMMON, 'settings')).passcode;

    await expectThroughout(false, {record: undefined, part: common, ownRecord: undefined, ownPart: {...common, enabled: false}});
  });

  it.each([
    ['on', true], ['off', false]
  ])('is sent to the page as %s for this server, though the default one\'s copy of the flag says otherwise', async(_name, enabled) => {
    if(enabled) await (await start()).enablePasscode(PASSCODE);
    await write(COMMON, 'settings', savedSettings({passcode: part(!enabled, 5)}));

    const tab = await start();

    expect(tab.isLocked).toBe(enabled);
    for(const sent of [tab.lockScreenSettings, tab.sent]) expect(sent.passcode).toMatchObject({enabled, autoLockTimeoutMins: 5});
    expect((await read(COMMON, 'settings')).passcode.enabled).toBe(!enabled);
  });
});
