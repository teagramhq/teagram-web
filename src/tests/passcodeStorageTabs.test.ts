import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {joinDeepPath} from '@helpers/object/setDeepProperty';

// * fake keys that simply xor the payload, so reading with another key gives garbage, just like the real thing
const KEY = {id: 0x2b} as any as CryptoKey;
const NEXT_KEY = {id: 0x5d} as any as CryptoKey;

const crypt = (bytes: Uint8Array, key: CryptoKey) => new Uint8Array(Array.from(bytes, (byte) => byte ^ (key as any).id));
const encryptForTest = (data: Record<string, unknown>, key: CryptoKey) => crypt(new TextEncoder().encode(JSON.stringify(data)), key);
const decryptForTest = (bytes: Uint8Array, key: CryptoKey) => JSON.parse(new TextDecoder().decode(crypt(bytes, key)));

const isJSON = (bytes: Uint8Array) => {
  try {
    JSON.parse(new TextDecoder().decode(bytes));
    return true;
  } catch{
    return false;
  }
};

const cryptoGate = vi.hoisted(() => ({beforeEncrypt: undefined as () => Promise<void>, beforeDecrypt: undefined as () => Promise<void>, decrypts: 0}));

vi.mock('@lib/crypto/cryptoMessagePort', () => ({
  default: {
    invokeCryptoNew: async({method, args}: any) => {
      const {key, data, encryptedData} = args[0];
      if(method === 'aes-local-encrypt') await cryptoGate.beforeEncrypt?.();
      else {
        ++cryptoGate.decrypts;
        await cryptoGate.beforeDecrypt?.();
      }
      const bytes = new Uint8Array(method === 'aes-local-encrypt' ? data : encryptedData).map((byte) => byte ^ key.id);
      // * AES-GCM tells a wrong key or a damaged record by itself
      if(method === 'aes-local-decrypt' && !isJSON(bytes)) throw new DOMException('', 'OperationError');
      return bytes;
    }
  }
}));

/** Web Locks shared by every tab of the test, the way they are by the tabs of one origin */
function createLocks() {
  type Waiter = {mode: LockMode, grant: () => void};
  const locks = new Map<string, {held: LockMode[], queue: Waiter[]}>();

  const next = (name: string) => {
    const lock = locks.get(name);
    while(lock.queue.length) {
      const {mode, grant} = lock.queue[0];
      if(lock.held.length && (mode === 'exclusive' || lock.held.includes('exclusive'))) return;
      lock.queue.shift();
      lock.held.push(mode);
      grant();
    }
  };

  return {
    request: async(name: string, ...args: any[]) => {
      const callback = args[args.length - 1];
      const mode: LockMode = args.length > 1 ? args[0].mode : 'exclusive';
      const lock = locks.get(name) ?? {held: [], queue: []};
      locks.set(name, lock);
      await new Promise<void>((grant) => {
        lock.queue.push({mode, grant});
        next(name);
      });
      try {
        return await callback();
      } finally {
        lock.held.splice(lock.held.indexOf(mode), 1);
        next(name);
      }
    }
  };
}

const PLAIN_KEYS = ['account1', 'account2', 'account3', 'account4', 'guestCredentials', 'user_auth', 'dc', 'dc2_auth_key'];
const plainValues = () => Object.keys(localStorage).filter((key) => PLAIN_KEYS.some((name) => key.endsWith(name)));

/** A tab of the published build: its own worker, so its own copy of every module */
async function openTab({passcode = true, key = KEY}: {passcode?: boolean, key?: CryptoKey} = {}) {
  vi.resetModules();
  const [
    {getCommonDatabaseState, getDatabaseState},
    {default: IDBStorage},
    {default: EncryptedStorageLayer},
    {default: DeferredIsUsingPasscode},
    {default: EncryptionKeyStore},
    {default: sessionStorage},
    {default: AccountController},
    {default: AppStorage}
  ] = await Promise.all([
    import('@config/databases/state'),
    import('@lib/files/idb'),
    import('@lib/encryptedStorageLayer'),
    import('@lib/passcode/deferredIsUsingPasscode'),
    import('@lib/passcode/keyStore'),
    import('@lib/sessionStorage'),
    import('@lib/accounts/accountController'),
    import('@lib/storage')
  ]);

  DeferredIsUsingPasscode.resolveDeferred(passcode);
  // * a `null` key is a tab that is still locked
  if(key) EncryptionKeyStore.save(passcode ? key : undefined);

  const db = getCommonDatabaseState();
  const layer = EncryptedStorageLayer.getInstance(db, 'localStorage__encrypted');
  if(passcode && key) await layer.loadEncrypted();

  // * run here what a window would ask its worker to do
  const controller = sessionStorage as any;
  controller.encryptedStorageProxy = (type: string, ...args: any[]) => (layer as any)[type](...args);
  controller.warnAboutEncrypting = () => false;

  return {
    layer,
    sessionStorage: controller,
    AccountController,
    AppStorage,
    DeferredIsUsingPasscode,
    EncryptionKeyStore,
    IDBStorage,
    getDatabaseState,
    record: new IDBStorage(db, 'localStorage__encrypted'),
    metadata: new IDBStorage(db, 'session')
  };
}

type Tab = Awaited<ReturnType<typeof openTab>>;

const storedCiphertext = async(tab: Tab) => await tab.record.get('data') as Uint8Array;
const stored = async(tab: Tab, key = KEY) => decryptForTest(await storedCiphertext(tab), key);

/** Holds whoever awaits `pass` until `open` is called */
function createGate() {
  let open: () => void, arrive: () => void;
  const opened = new Promise<void>((resolve) => open = resolve);
  const arrived = new Promise<void>((resolve) => arrive = resolve);
  return {open, arrived, pass: () => (arrive(), opened)};
}

const initial = () => ({
  account1: {dc2_server_salt: 'a1-old'},
  account2: {dc4_auth_key: 'a2-old'},
  account3: {dc4_auth_key: 'a3-old'}
});

beforeAll(() => {
  // * fake-indexeddb returns typed arrays from node's realm, which jsdom's own `Uint8Array` disowns
  (globalThis as any).Uint8Array = new TextEncoder().encode('').constructor;
});

beforeEach(async() => {
  Object.defineProperty(navigator, 'locks', {configurable: true, value: createLocks()});
  localStorage.clear();
  const tab = await openTab({passcode: false});
  await tab.record.save('data', encryptForTest(initial(), KEY));
  await tab.metadata.save('passcode', {});
});

afterEach(() => {
  cryptoGate.beforeEncrypt = cryptoGate.beforeDecrypt = undefined;
  Reflect.deleteProperty(navigator, 'locks');
  vi.restoreAllMocks();
});

const save = async(tab: Tab, name: string, value: unknown) => {
  await tab.layer.save(name, value);
  await tab.layer.flush();
};

describe('writes of two tabs with a passcode', () => {
  it('keeps both of two overlapping writes to different accounts', async() => {
    const [a, b] = [await openTab(), await openTab()];

    await Promise.all([
      save(a, 'account1', {dc2_server_salt: 'a1'}),
      save(b, 'account3', {dc4_auth_key: 'b3'})
    ]);

    expect(await stored(a)).toEqual({...initial(), account1: {dc2_server_salt: 'a1'}, account3: {dc4_auth_key: 'b3'}});
    expect(plainValues()).toEqual([]);
  });

  it('keeps both of two overlapping writes to other keys', async() => {
    const [a, b] = [await openTab(), await openTab()];

    await Promise.all([
      save(a, 'guestCredentials', {username: 'guest'}),
      save(b, '__proto__', 'ordinary entry')
    ]);

    const data = await stored(a);
    expect(data.guestCredentials).toEqual({username: 'guest'});
    expect(Object.getOwnPropertyDescriptor(data, '__proto__').value).toBe('ordinary entry');
  });

  it.each(['delete first', 'save first'])('keeps a delete while another tab saves, %s', async(order) => {
    const [a, b] = [await openTab(), await openTab()];
    const remove = async() => {
      await a.layer.delete('account2');
      await a.layer.flush();
    };
    const write = () => save(b, 'account3', {dc4_auth_key: 'b3'});

    await Promise.all(order === 'delete first' ? [remove(), write()] : [write(), remove()]);

    expect(await stored(a)).toEqual({account1: initial().account1, account3: {dc4_auth_key: 'b3'}});
  });

  it('finishes account updates made under their slot locks', async() => {
    const [a, b] = [await openTab(), await openTab()];

    await Promise.all([
      a.AccountController.update(1, {dc2_server_salt: 'a1'}),
      b.AccountController.update(3, {dc4_auth_key: 'b3'})
    ]);

    const data = await stored(a);
    expect(data.account1.dc2_server_salt).toBe('a1');
    expect(data.account3.dc4_auth_key).toBe('b3');
    expect(plainValues()).toEqual([]);
  });

  it('writes once for saves made together', async() => {
    const a = await openTab();
    const write = vi.spyOn(a.IDBStorage.prototype, 'compareAndSave');

    await Promise.all([a.layer.save('account1', 1), a.layer.save('account2', 2), a.layer.delete('account3')]);
    await a.layer.flush();

    expect(write).toHaveBeenCalledTimes(1);
    expect(await stored(a)).toEqual({account1: 1, account2: 2});
  });

  it('keeps an empty record, and writes to it', async() => {
    const [a, b] = [await openTab(), await openTab()];

    await a.layer.delete(['account1', 'account2', 'account3']);
    expect(await stored(a)).toEqual({});

    await save(b, 'account4', 4);
    expect(await stored(a)).toEqual({account4: 4});
  });
});

describe('loading the record', () => {
  it.each([['unlocked', true], ['locked', false]])('fetches it once, with the tab %s', async(_name, isUnlocked) => {
    const tab = await openTab({key: null});
    const fetch = vi.spyOn(tab.IDBStorage.prototype, 'get');
    if(isUnlocked) tab.EncryptionKeyStore.save(KEY);

    const loading = tab.layer.loadEncrypted();
    if(!isUnlocked) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(fetch).not.toHaveBeenCalled();
      tab.EncryptionKeyStore.save(KEY);
    }

    expect(await loading).toEqual(initial());
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  // * a setup that fails before the worker has its key is undone without one, under the lock
  it('needs no key when there is none', async() => {
    const tab = await openTab({key: null});
    await tab.record.clear();

    expect((await tab.layer.readForTransition()).entries).toEqual([]);
  });
});

describe('a write over the record this tab last read or wrote', () => {
  it('decrypts it again only once another tab has written', async() => {
    const [a, b] = [await openTab(), await openTab()];

    cryptoGate.decrypts = 0;
    await save(a, 'account1', 'a1');
    await save(a, 'account2', 'a2');
    expect(cryptoGate.decrypts).toBe(0);

    await save(b, 'account3', 'b3');
    cryptoGate.decrypts = 0;
    await save(a, 'account4', 'a4');

    expect(cryptoGate.decrypts).toBe(1);
    expect(await stored(a)).toEqual({account1: 'a1', account2: 'a2', account3: 'b3', account4: 'a4'});
  });

  it('reads the record on disk once, and serializes only what has changed', async() => {
    const a = await openTab();
    const untouched = {toJSON: vi.fn(() => 'untouched')};
    await save(a, 'account2', untouched);
    untouched.toJSON.mockClear();
    const read = vi.spyOn(a.IDBStorage.prototype, 'get');
    const write = vi.spyOn(a.IDBStorage.prototype, 'compareAndSave');

    await save(a, 'account1', 'a1');

    // * the write itself reads it, in its own transaction
    expect(write).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
    expect(untouched.toJSON).not.toHaveBeenCalled();
    expect(await stored(a)).toEqual({...initial(), account1: 'a1', account2: 'untouched'});
  });

  it('looks before encrypting while another tab writes as well, and stops once it is alone', async() => {
    const [a, b] = [await openTab(), await openTab()];
    let encrypts = 0;
    cryptoGate.beforeEncrypt = async() => void ++encrypts;
    const encryptsOf = async(tab: Tab, value: string) => {
      encrypts = 0;
      await save(tab, 'account1', value);
      return encrypts;
    };

    await save(b, 'account2', 'b');
    // * the first time it could not know
    expect(await encryptsOf(a, '1')).toBe(2);
    await save(b, 'account2', 'b2');
    expect(await encryptsOf(a, '2')).toBe(1);

    const read = vi.spyOn(a.IDBStorage.prototype, 'get');
    expect(await encryptsOf(a, '3')).toBe(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(await encryptsOf(a, '4')).toBe(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(await stored(a)).toEqual({...initial(), account1: '4', account2: 'b2'});
  });

  it('stores what JSON would: no entry without a value, and any name', async() => {
    const a = await openTab();
    await a.layer.save(['account1', '"quoted", name', '__proto__', '7'], [undefined, 'a', {b: 1}, null]);
    await save(a, 'account2', undefined);

    const data = await stored(a);
    expect(Object.keys(data).sort()).toEqual(['"quoted", name', '7', '__proto__', 'account3']);
    expect(data['"quoted", name']).toBe('a');
    expect(data['7']).toBeNull();
    expect(Object.getOwnPropertyDescriptor(data, '__proto__').value).toEqual({b: 1});
  });

  it('shows the newest of two changes while the first is being written', async() => {
    const a = await openTab();
    const encryption = createGate();
    cryptoGate.beforeEncrypt = encryption.pass;

    const first = a.layer.save('account1', 'first');
    await encryption.arrived;
    const second = a.layer.save('account1', 'second');
    await Promise.resolve();
    expect(await a.layer.get(['account1'])).toEqual(['second']);
    encryption.open();
    await Promise.all([first, second]);

    expect(await a.layer.get(['account1'])).toEqual(['second']);
    expect((await stored(a)).account1).toBe('second');
  });

  it('writes nothing once the record has changed past its first bytes', async() => {
    const a = await openTab();
    const damaged = (await storedCiphertext(a)).slice();
    damaged[damaged.length - 1] ^= 1;
    await a.record.save('data', damaged);

    await expect(a.layer.save('account3', 'b3')).rejects.toThrow('passcode');
    expect(Array.from(await storedCiphertext(a))).toEqual(Array.from(damaged));
  });

  it('writes nothing with another key, even over the same record', async() => {
    const a = await openTab();
    const before = await storedCiphertext(a);

    a.EncryptionKeyStore.save(NEXT_KEY);

    await expect(a.layer.save('account3', 'b3')).rejects.toThrow('passcode');
    expect(Array.from(await storedCiphertext(a))).toEqual(Array.from(before));
  });

  it.each<[string, string, (tab: Tab) => unknown]>([
    ['the disk', 'refused', (tab) => vi.spyOn(tab.IDBStorage.prototype, 'compareAndSave').mockRejectedValueOnce(new Error('refused'))],
    ['the lock', 'passcode', () => vi.spyOn(navigator.locks, 'request').mockRejectedValueOnce(new Error('refused'))]
  ])('does not bring back a change of a written value that %s refused', async(_name, message, refuse) => {
    const a = await openTab();
    const account = {dc2_auth_key: 'before'};
    await save(a, 'account1', account);

    account.dc2_auth_key = 'refused';
    refuse(a);
    await expect(a.layer.save('account1', account)).rejects.toThrow(message);
    await expect(a.layer.get(['account1'])).resolves.toEqual([{dc2_auth_key: 'before'}]);
    await save(a, 'account3', 'b3');

    expect((await stored(a)).account1).toEqual({dc2_auth_key: 'before'});
  });

  it('does not write what a caller changed in a value it has read and not saved', async() => {
    const a = await openTab();
    const [account] = await a.layer.get<{dc2_server_salt: string}>(['account1']);

    account.dc2_server_salt = 'not saved';
    await save(a, 'account3', 'b3');

    expect((await stored(a)).account1).toEqual(initial().account1);
  });

  it('writes nothing over a record whose last byte changed after it was read', async() => {
    const a = await openTab();
    const damaged = (await storedCiphertext(a)).slice();
    damaged[damaged.length - 1] ^= 1;
    cryptoGate.beforeEncrypt = async() => {
      await a.record.save('data', damaged);
    };

    await expect(a.layer.save('account3', 'b3')).rejects.toThrow('passcode');
    expect(Array.from(await storedCiphertext(a))).toEqual(Array.from(damaged));
  });
});

describe('a tab that missed a passcode change', () => {
  it('writes nothing once another tab has changed the passcode', async() => {
    const [a, b] = [await openTab(), await openTab()];

    await a.layer.reEncrypt(NEXT_KEY);
    const before = await storedCiphertext(a);

    await expect(b.layer.save('account3', {dc4_auth_key: 'b3'})).rejects.toThrow('passcode');
    expect(Array.from(await storedCiphertext(a))).toEqual(Array.from(before));
    expect(await stored(a, NEXT_KEY)).toEqual(initial());
  });

  it('does not overwrite a record replaced while it was writing by a tab that takes no lock', async() => {
    const [a, b] = [await openTab(), await openTab()];
    cryptoGate.beforeEncrypt = async() => {
      await a.record.save('data', encryptForTest(initial(), NEXT_KEY));
    };

    await expect(b.layer.save('account3', {dc4_auth_key: 'b3'})).rejects.toThrow('passcode');
    expect(await stored(a, NEXT_KEY)).toEqual(initial());
  });

  it('names the cause when a tab that takes no lock replaces the record on every attempt', async() => {
    const [a, b] = [await openTab(), await openTab()];
    let saves = 0;
    cryptoGate.beforeEncrypt = async() => {
      await a.record.save('data', encryptForTest({...initial(), saves: ++saves}, KEY));
    };

    await expect(b.layer.save('account3', {dc4_auth_key: 'b3'})).rejects.toMatchObject({name: 'PasscodeStorageError', message: 'Replaced by another tab'});
    expect(await stored(a)).toEqual({...initial(), saves});
  });

  it('tells the mode without reading the accounts', async() => {
    const tab = await openTab();
    await tab.metadata.save('passcode', {encryptionSalt: new Uint8Array([1])});
    const {isPasscodeStoragePersisted} = await import('@lib/passcode/storageLock');
    const get = vi.spyOn(tab.IDBStorage.prototype, 'get');

    expect(await isPasscodeStoragePersisted()).toBe(true);
    expect(get).not.toHaveBeenCalledWith('data');
    get.mockRestore();
    await tab.layer.clear();
    expect(await isPasscodeStoragePersisted()).toBe(false);
  });

  it('does not create a record of another store with the old key', async() => {
    const [a, b] = [await openTab(), await openTab()];
    const storage = new b.AppStorage<{token: string}, any>(b.getDatabaseState(1), 'webapp');

    await a.layer.reEncrypt(NEXT_KEY);

    await expect(storage.set({token: 'secret'})).rejects.toThrow('passcode');
    expect(await new a.IDBStorage(a.getDatabaseState(1), 'webapp__encrypted').get('data')).toBeUndefined();
  });

  it.each<[string, (tab: Tab) => Promise<unknown>]>([
    ['removed the passcode', (tab) => tab.sessionStorage.decryptEncryptable()],
    ['logged out of everything', (tab) => tab.layer.clear()]
  ])('does not bring the record back after another tab has %s', async(_name, clear) => {
    const [a, b] = [await openTab(), await openTab()];

    await clear(a);
    const plainBefore = plainValues();

    await expect(b.layer.save('account3', {dc4_auth_key: 'b3'})).rejects.toThrow('passcode');
    await expect(b.layer.delete('account1')).rejects.toThrow('passcode');
    await b.layer.flush();
    expect(await storedCiphertext(a)).toBeUndefined();
    expect(plainValues()).toEqual(plainBefore);
  });
});

describe('a write the disk refuses with a passcode', () => {
  it.each(['get', 'compareAndSave'] as const)('rejects the save and the delete when %s fails', async(method) => {
    const a = await openTab();
    const storage = new a.AppStorage<{token: string}, any>(a.getDatabaseState(1), 'webapp');
    await storage.set({token: 'before'});
    // * the record is only read separately once another tab has written it
    await new a.IDBStorage(a.getDatabaseState(1), 'webapp__encrypted').save('data', encryptForTest({token: 'other'}, KEY));

    vi.spyOn(a.IDBStorage.prototype, method as 'compareAndSave').mockRejectedValue(new Error('disk failure'));

    await expect(storage.set({token: 'after'})).rejects.toThrow('disk failure');
    await expect(storage.delete('token')).rejects.toThrow('disk failure');
  });
});

describe('what a tab reads after a write the disk refused', () => {
  it('has the entry whose delete was refused', async() => {
    const a = await openTab();
    vi.spyOn(a.IDBStorage.prototype, 'compareAndSave').mockRejectedValueOnce(new Error('disk failure'));

    await expect(a.layer.delete('account2')).rejects.toThrow('disk failure');

    expect(await a.layer.get(['account2'])).toEqual([initial().account2]);
  });

  it('has the record that could not be cleared', async() => {
    const a = await openTab();
    vi.spyOn(a.IDBStorage.prototype, 'clear').mockRejectedValueOnce(new Error('disk failure'));

    await expect(a.layer.clear()).rejects.toThrow('disk failure');

    expect(Object.fromEntries(await a.layer.getAllEntries())).toEqual(initial());
  });

  it('has a change made while the refused one was being written', async() => {
    const a = await openTab();
    const encryption = createGate();
    cryptoGate.beforeEncrypt = encryption.pass;
    vi.spyOn(a.IDBStorage.prototype, 'compareAndSave').mockRejectedValueOnce(new Error('disk failure'));

    const refused = expect(a.layer.save('account1', 'refused')).rejects.toThrow('disk failure');
    await encryption.arrived;
    const accepted = a.layer.save('account3', 'accepted');
    encryption.open();
    await Promise.all([refused, accepted]);

    expect(await a.layer.get(['account1', 'account3'])).toEqual([initial().account1, 'accepted']);
    expect(await stored(a)).toEqual({...initial(), account3: 'accepted'});
  });

  it('is not what the record held before a newer write', async() => {
    const a = await openTab();
    vi.spyOn(a.IDBStorage.prototype, 'compareAndSave').mockRejectedValueOnce(new Error('disk failure'));
    await expect(a.layer.save('account1', 'refused')).rejects.toThrow('disk failure');

    // * the read that follows the refusal is still decrypting when a transition writes
    const decryption = createGate();
    cryptoGate.beforeDecrypt = decryption.pass;
    const read = a.layer.get(['account4']);
    await decryption.arrived;
    cryptoGate.beforeDecrypt = undefined;
    await a.layer.mergeDecrypted({account4: 'newer'});
    decryption.open();

    expect(await read).toEqual(['newer']);
    expect(await a.layer.get(['account4'])).toEqual(['newer']);
  });

  it('does not turn a store off when it cannot be read either', async() => {
    const a = await openTab();
    const storage = new a.AppStorage<{token: string, other: string}, any>(a.getDatabaseState(1), 'webapp');
    await storage.set({token: 'before'});
    vi.spyOn(a.IDBStorage.prototype, 'compareAndSave').mockRejectedValueOnce(new Error('disk failure'));
    await expect(storage.set({token: 'refused'})).rejects.toThrow('disk failure');
    vi.spyOn(a.IDBStorage.prototype, 'get').mockRejectedValueOnce(new Error('disk failure'));
    await expect(storage.get('other')).rejects.toThrow('disk failure');

    await storage.set({token: 'after'});

    const record = await new a.IDBStorage(a.getDatabaseState(1), 'webapp__encrypted').get('data') as Uint8Array;
    expect(decryptForTest(record, KEY)).toEqual({token: 'after'});
  });
});

describe('a record that cannot be read', () => {
  it('is not an empty store to a tab with another key', async() => {
    const a = await openTab();
    await new a.AppStorage<{token: string}, any>(a.getDatabaseState(1), 'webapp').set({token: 'stored'});

    const b = await openTab();
    const storage = new b.AppStorage<{token: string}, any>(b.getDatabaseState(1), 'webapp');
    b.EncryptionKeyStore.save(NEXT_KEY);

    const error = await storage.get('token').catch((error) => error);
    // * AES-GCM fails the same way for both, so neither may be left out
    expect(error.cause).toMatchObject({name: 'PasscodeStorageError', message: expect.stringMatching(/passcode.*damaged/)});
    expect(error.cause.cause).toMatchObject({name: 'OperationError'});
  });

  it('keeps the error of a decrypt that failed for another reason than the key', async() => {
    const a = await openTab({key: null});
    a.EncryptionKeyStore.save(KEY);
    cryptoGate.beforeDecrypt = () => Promise.reject(new Error('the crypto worker is gone'));

    await expect(a.layer.get(['account1'])).rejects.toThrow('the crypto worker is gone');
  });

  it('is left as another tab has written it when a migration is rolled back', async() => {
    const [a, b] = [await openTab(), await openTab()];

    const {restore} = await a.layer.readForTransition();
    await save(b, 'account3', 'newer');

    await expect(restore()).resolves.toBeUndefined();
    expect(await stored(a)).toEqual({...initial(), account3: 'newer'});
    expect(await a.layer.get(['account3'])).toEqual(['newer']);
  });
});

describe('a write that cannot take the lock', () => {
  it('is rejected, and is not replayed by the next one', async() => {
    const a = await openTab();
    vi.spyOn(navigator.locks, 'request').mockRejectedValueOnce(new Error('lock refused'));

    await expect(a.layer.save('account1', 'lost')).rejects.toThrow('passcode');
    await a.layer.save('account3', 'b3');

    expect(await stored(a)).toEqual({...initial(), account3: 'b3'});
  });
});

describe('logging out of everything', () => {
  it.each<[string, CryptoKey]>([
    ['a loaded key', KEY],
    ['no key, from the lock screen', null]
  ])('reaches `logging_out` and tells guest listeners with %s', async(_name, key) => {
    const a = await openTab({key});
    const [{ApiManager}, {default: rootScope}, {listenForGuestCredentialInvalidation}] = await Promise.all([
      import('@appManagers/apiManager'),
      import('@lib/rootScope'),
      import('@lib/guestCredentialBroadcast')
    ]);
    // * there is no worker port here to mirror the event to
    const dispatch = vi.spyOn(rootScope, 'dispatchEvent').mockImplementation((): void => {});
    const invalidated = vi.fn();
    const unlisten = listenForGuestCredentialInvalidation('default', invalidated, true);

    await ApiManager.forceLogOutAll();
    unlisten();

    // * logging out closes this tab's connections
    const after = await openTab({passcode: false});
    expect(await storedCiphertext(after)).toBeUndefined();
    expect(await after.metadata.get('passcode')).toBeFalsy();
    expect(dispatch).toHaveBeenCalledWith('logging_out', {eventId: expect.any(String)});
    expect(invalidated).toHaveBeenCalled();
  });
});

describe('a tab that believes the passcode is off while another one logs out of everything', () => {
  it('writes no keys to the unencrypted store while the logout clears it', async() => {
    const b = await openTab({passcode: false});
    const a = await openTab();
    const [{ApiManager}, {default: rootScope}] = await Promise.all([import('@appManagers/apiManager'), import('@lib/rootScope')]);
    vi.spyOn(rootScope, 'dispatchEvent').mockImplementation((): void => {});

    const written: string[] = [];
    const write = async() => {
      for(const attempt of [
        () => b.sessionStorage.set({account1: {dc2_auth_key: 'secret'}}),
        () => b.AccountController.updateStorageForLegacy({dc2_auth_key: 'secret', userId: 1 as any})
      ]) {
        written.push(await attempt().then(() => 'written', (error: Error) => error.name));
      }
    };
    const proxy = a.sessionStorage.localStorageProxy.bind(a.sessionStorage);
    a.sessionStorage.localStorageProxy = async(type: string, ...args: any[]) => {
      if(type !== 'clear') return proxy(type, ...args);
      // * the record of the accounts is gone already, the rest is not
      await write();
      await proxy(type, ...args);
      await write();
    };

    await ApiManager.forceLogOutAll();

    expect(written).toEqual(Array(4).fill('PasscodeStorageError'));
    expect(plainValues()).toEqual([]);
    const after = await openTab({passcode: false});
    expect(await after.metadata.get('passcode')).toBeFalsy();
  });

  it('waits for every clear of a logout that fails, and writes no keys meanwhile or after', async() => {
    const b = await openTab({passcode: false});
    await openTab();
    const [{ApiManager}, {AppStoragesManager}, {default: CacheStorageController}] = await Promise.all([
      import('@appManagers/apiManager'),
      import('@appManagers/appStoragesManager'),
      import('@lib/files/cacheStorage')
    ]);
    const stores = createGate();
    vi.spyOn(AppStoragesManager, 'clearAllStoresForAccount').mockImplementation(stores.pass);
    vi.spyOn(CacheStorageController, 'deleteAllStorages').mockRejectedValue(new Error('disk failure'));
    const write = () => b.sessionStorage.set({account1: {dc2_auth_key: 'secret'}});

    const logout = ApiManager.forceLogOutAll();
    const failure = expect(logout).rejects.toThrow('disk failure');
    await stores.arrived;
    const early = await Promise.race([logout.catch(() => true), new Promise((resolve) => setTimeout(resolve, 100, false))]);
    await expect(write()).rejects.toThrow('passcode');
    stores.open();
    await failure;

    expect(early).toBe(false);
    await expect(write()).rejects.toThrow('passcode');
    expect(plainValues()).toEqual([]);
  });

  it('reports every clear that failed', async() => {
    await openTab();
    const [{ApiManager}, {default: commonStateStorage}, {default: CacheStorageController}] = await Promise.all([
      import('@appManagers/apiManager'),
      import('@lib/commonStateStorage'),
      import('@lib/files/cacheStorage')
    ]);
    const mark = new Error('mark failure'), caches = new Error('cache failure');
    vi.spyOn(commonStateStorage, 'set').mockRejectedValueOnce(mark);
    vi.spyOn(CacheStorageController, 'deleteAllStorages').mockRejectedValue(caches);

    await expect(ApiManager.forceLogOutAll()).rejects.toMatchObject({errors: [mark, caches]});
  });

  it.each<[string, () => Promise<void>]>([
    ['the passcode could not be marked', async() => {
      const {default: IDBStorage} = await import('@lib/files/idb');
      const save = IDBStorage.prototype.save;
      vi.spyOn(IDBStorage.prototype, 'save').mockImplementation(function(this: any, ...args: Parameters<typeof save>) {
        if(this.storeName === 'session') return Promise.reject(new Error('disk failure'));
        return save.apply(this, args);
      });
    }],
    ['the browser refused to clear the unencrypted store', async() => {
      vi.spyOn(Storage.prototype, 'clear').mockImplementation(() => {
        throw new Error('disk failure');
      });
    }]
  ])('writes no keys after a logout that failed while %s', async(_name, fail) => {
    const b = await openTab({passcode: false});
    await openTab();
    const {ApiManager} = await import('@appManagers/apiManager');
    await fail();

    await expect(ApiManager.forceLogOutAll()).rejects.toThrow('disk failure');

    await expect(b.sessionStorage.set({account1: {dc2_auth_key: 'secret'}})).rejects.toThrow('passcode');
    expect(plainValues()).toEqual([]);
  });

  it('writes no keys while the logout of the last account clears the rest', async() => {
    const b = await openTab({passcode: false});
    await openTab();
    const [{clearGuestAccountLocalState}, {default: CacheStorageController}] = await Promise.all([
      import('@lib/guestAccountLocalCleanup'),
      import('@lib/files/cacheStorage')
    ]);
    const caches = createGate();
    vi.spyOn(CacheStorageController, 'deleteAllStorages').mockImplementation(caches.pass as any);

    const logout = clearGuestAccountLocalState(1);
    await caches.arrived;
    // * everything that does not wait for the caches has been cleared by now
    await new Promise((resolve) => setTimeout(resolve, 100));

    await expect(b.sessionStorage.set({account1: {dc2_auth_key: 'secret'}})).rejects.toThrow('passcode');
    caches.open();
    await logout;

    expect(plainValues()).toEqual([]);
    const after = await openTab({passcode: false});
    expect(await storedCiphertext(after)).toBeUndefined();
    expect(await after.metadata.get('passcode')).toBeFalsy();
  });
});

describe('a passcode removal while a tab that takes no lock saves', () => {
  it('keeps the newer record of the accounts and takes the plaintext back', async() => {
    const a = await openTab();
    const newer = encryptForTest({...initial(), account4: 'newer'}, KEY);
    const proxy = a.sessionStorage.localStorageProxy.bind(a.sessionStorage);
    a.sessionStorage.localStorageProxy = async(type: string, ...args: any[]) => {
      // * after the record has been read, before it is removed
      if(type === 'set') await a.record.save('data', newer);
      return proxy(type, ...args);
    };

    await expect(a.sessionStorage.decryptEncryptable()).rejects.toThrow('passcode');

    expect(Array.from(await storedCiphertext(a))).toEqual(Array.from(newer));
    expect(plainValues()).toEqual([]);
  });

  it('keeps the newer record of another store and takes the plaintext back', async() => {
    const a = await openTab();
    const db = a.getDatabaseState(1);
    new a.AppStorage(db, 'webapp');
    const record = new a.IDBStorage(db, 'webapp__encrypted');
    await record.save('data', encryptForTest({old: 1}, KEY));
    const newer = encryptForTest({old: 1, newer: 2}, KEY);

    const write = a.IDBStorage.prototype.save;
    vi.spyOn(a.IDBStorage.prototype, 'save').mockImplementation(async function(this: any, ...args: Parameters<typeof write>) {
      if(this.storeName === 'webapp') await record.save('data', newer);
      return write.apply(this, args);
    });

    await expect(a.AppStorage.toggleEncryptedForAll(false)).rejects.toThrow('passcode');

    expect(Array.from(await record.get('data') as Uint8Array)).toEqual(Array.from(newer));
    expect(await new a.IDBStorage(db, 'webapp').getAllEntries()).toEqual([]);
  });
});

describe('ending a passcode setup on the real storage', () => {
  const salts = {verificationHash: new Uint8Array([1]), verificationSalt: new Uint8Array([2]), encryptionSalt: new Uint8Array([3])};
  const mocked = ['@lib/solidjs/hotReloadGuard', '@lib/passcode/utils', '@stores/appSettings', '@components/passcodeLock/passcodeLockScreenController'];

  afterEach(() => mocked.forEach((path) => vi.doUnmock(path)));

  /** The passcode actions of a tab, over a stand-in for its worker */
  async function openActions(tab: Tab, {beforeDerived, beforeMigration, serviceInvoke = async() => {}}: {
    beforeDerived?: () => Promise<void>,
    beforeMigration?: () => Promise<void>,
    serviceInvoke?: (type: string, payload?: any) => Promise<void>
  } = {}) {
    const [{withPasscodeStorageLock}, {default: EncryptedStorageLayer}] = await Promise.all([
      import('@lib/passcode/storageLock'),
      import('@lib/encryptedStorageLayer')
    ]);
    // * what the worker does with the request: the record of the accounts appears under the new key, or goes away
    const invoke = vi.fn(async(type: string, payload?: any) => {
      if(type !== 'toggleUsingPasscode' && type !== 'changePasscode') return;
      await beforeMigration?.();
      if(type === 'changePasscode') {
        return withPasscodeStorageLock(async() => {
          await EncryptedStorageLayer.assertCurrentKey();
          await tab.layer.reEncrypt(payload.encryptionKey);
          tab.EncryptionKeyStore.save(payload.encryptionKey);
        });
      }

      await withPasscodeStorageLock(async() => {
        if(payload.isUsingPasscode) {
          tab.EncryptionKeyStore.save(KEY);
          await tab.layer.mergeDecrypted({});
        } else {
          await tab.sessionStorage.decryptEncryptable();
        }
      });
    });
    vi.doMock('@lib/solidjs/hotReloadGuard', () => ({useLockScreenHotReloadGuard: () => ({
      rootScope: {dispatchEvent: () => {}, managers: {appStateManager: {getState: async() => ({settings: {}})}}},
      apiManagerProxy: {invoke, invokeVoid: () => {}, serviceMessagePort: {invoke: serviceInvoke}}
    })}));
    vi.doMock('@lib/passcode/utils', () => ({
      createEncryptionArtifactsForPasscode: async(passcode: string) => ({...salts, encryptionKey: passcode === 'next' ? NEXT_KEY : KEY}),
      deriveEncryptionKey: async() => {
        await beforeDerived?.();
        return KEY;
      }
    }));
    vi.doMock('@stores/appSettings', () => ({useAppSettings: () => [{}, async() => {}], setAppSettingsSilent: () => {}}));
    vi.doMock('@components/passcodeLock/passcodeLockScreenController', () => ({default: {lock: async() => {}}}));
    const {usePasscodeActions} = await import('@lib/passcode/actions');

    return {...usePasscodeActions(), invoke};
  }

  it.each(['enablePasscode', 'unlockWithPasscode'] as const)('%s finishes without asking for the storage lock it holds', async(action) => {
    const enabling = action === 'enablePasscode';
    if(enabling) await (await openTab({passcode: false})).record.delete('data');
    const a = await openTab({passcode: !enabling});
    if(enabling) await a.metadata.delete('passcode');
    else await a.metadata.save('passcode', {...salts, recoveryPending: true});

    await (await openActions(a))[action]('a passcode');

    expect((await a.metadata.get('passcode') as any).recoveryPending).toBe(false);
  });

  /** Two locked tabs that have both found the same unfinished setup */
  async function openRecoveringTabs() {
    await (await openTab({passcode: false})).metadata.save('passcode', {...salts, recoveryPending: true});
    const tabA = await openTab();
    const a = await openActions(tabA);
    const {blockSnapshotReads} = await import('@lib/chatPageSnapshot');
    blockSnapshotReads();
    return {tabA, a};
  }

  it.each(['changePasscode', 'disablePasscode'] as const)('%s gives the caches back when another tab has changed the passcode', async(action) => {
    // * the service worker is one for all the tabs
    const service: boolean[] = [];
    const serviceInvoke = async(type: string, payload?: any) => {
      if(type === 'toggleCacheStorage') service.push(payload);
    };
    const migration = createGate();
    const a = await openActions(await openTab(), {serviceInvoke, beforeMigration: migration.pass});
    const tabB = await openTab();
    const b = await openActions(tabB, {serviceInvoke});
    const [{default: CacheStorageController}, {blockSnapshotReads}] = await Promise.all([
      import('@lib/files/cacheStorage'),
      import('@lib/chatPageSnapshot')
    ]);
    blockSnapshotReads();
    const page = vi.spyOn(CacheStorageController, 'temporarilyToggle');

    const change = a.changePasscode('next');
    await migration.arrived;
    const stale = expect(b[action]('next')).rejects.toThrow('passcode');
    await new Promise((resolve) => setTimeout(resolve, 100));
    // * the refusal is not to bring them back in the middle of the change
    expect(service).toEqual([false]);
    migration.open();
    await Promise.all([change, stale]);

    expect(service).toEqual([false, true, false, true]);
    expect(page.mock.calls).toEqual([[false], [true]]);
    expect(b.invoke.mock.calls.filter(([type]) => type === 'toggleCacheStorage')).toEqual([['toggleCacheStorage', false], ['toggleCacheStorage', true]]);
    expect(await stored(tabB, NEXT_KEY)).toEqual(initial());
  });

  it('does not turn the passcode on again in a tab that was deriving the key while another removed it', async() => {
    const {tabA, a} = await openRecoveringTabs();
    const derivation = createGate();
    const b = await openActions(await openTab(), {beforeDerived: derivation.pass});

    const unlocking = b.unlockWithPasscode('a passcode');
    unlocking.catch(() => {});
    await derivation.arrived;
    await a.unlockWithPasscode('a passcode');
    await a.disablePasscode();
    derivation.open();

    await expect(unlocking).rejects.toThrow('passcode');
    expect(b.invoke).not.toHaveBeenCalledWith('toggleUsingPasscode', expect.anything());
    expect(await tabA.metadata.get('passcode')).toBeFalsy();
    expect(await storedCiphertext(tabA)).toBeUndefined();
  });

  it('removes the passcode only after the recovery in another tab has ended', async() => {
    const {tabA, a} = await openRecoveringTabs();
    const migration = createGate();
    const b = await openActions(await openTab(), {beforeMigration: migration.pass});

    const unlocking = b.unlockWithPasscode('a passcode');
    await migration.arrived;
    const removal = a.unlockWithPasscode('a passcode').then(a.disablePasscode);
    // * the removal is not to end while the other tab is in the middle of its recovery
    const early = await Promise.race([removal.then(() => true), new Promise((resolve) => setTimeout(resolve, 100, false))]);
    migration.open();
    await Promise.all([unlocking, removal]);

    expect(early).toBe(false);
    expect(await tabA.metadata.get('passcode')).toBeFalsy();
    expect(await storedCiphertext(tabA)).toBeUndefined();
  });

  it('logs out of everything only after the recovery in another tab has ended', async() => {
    await openRecoveringTabs();
    const [{ApiManager}, {default: rootScope}] = await Promise.all([import('@appManagers/apiManager'), import('@lib/rootScope')]);
    vi.spyOn(rootScope, 'dispatchEvent').mockImplementation((): void => {});
    const migration = createGate();
    const b = await openActions(await openTab(), {beforeMigration: migration.pass});

    const unlocking = b.unlockWithPasscode('a passcode');
    await migration.arrived;
    const logout = ApiManager.forceLogOutAll();
    // * the logout is not to end while the other tab is in the middle of its recovery
    const early = await Promise.race([logout.then(() => true), new Promise((resolve) => setTimeout(resolve, 100, false))]);
    migration.open();
    await Promise.all([unlocking, logout]);

    expect(early).toBe(false);
    // * logging out closes this tab's connections
    const after = await openTab({passcode: false});
    expect(await after.metadata.get('passcode')).toBeFalsy();
    expect(await storedCiphertext(after)).toBeUndefined();
  });
});

describe('the settings and the persisted passcode mode', () => {
  /** A tab that finds out the mode from the disk, the way a reloaded one does */
  async function startTab() {
    vi.resetModules();
    const [{default: commonStateStorage}, {default: AppStateManager}, {default: DeferredIsUsingPasscode}, {default: MTProtoMessagePort}] = await Promise.all([
      import('@lib/commonStateStorage'),
      import('@appManagers/appStateManager'),
      import('@lib/passcode/deferredIsUsingPasscode'),
      import('@lib/mainWorker/mainMessagePort')
    ]);
    vi.spyOn(MTProtoMessagePort, 'getInstance').mockReturnValue({invokeVoid: () => {}} as any);
    const isUsingPasscode = await DeferredIsUsingPasscode.isUsingPasscode();
    const settings = await commonStateStorage.get('settings');
    const stateManager = new AppStateManager(1);
    (await stateManager.getState()).settings = settings;
    return {commonStateStorage, stateManager, settings, isUsingPasscode};
  }

  const settingsOf = (enabled: boolean) => ({messagesTextSize: 16, passcode: {enabled, autoLockTimeoutMins: 5}});
  const storedSettings = (tab: Tab) => tab.metadata.get('settings') as Promise<any>;

  it('starts locked and writes the accounts after a stale tab has saved its settings', async() => {
    const setup = await openTab({passcode: false});
    await setup.record.delete('data');
    await setup.metadata.delete('passcode');
    await setup.metadata.save('settings', settingsOf(false));

    const b = await startTab();
    expect(b.isUsingPasscode).toBe(false);

    // * another tab enables the passcode
    await setup.metadata.save('passcode', {});
    await setup.record.save('data', encryptForTest(initial(), KEY));
    await setup.metadata.save('settings', settingsOf(true));

    await b.stateManager.setByKey(joinDeepPath('settings', 'messagesTextSize'), 20);
    expect(await storedSettings(setup)).toEqual({...settingsOf(true), messagesTextSize: 20});

    const reloaded = await startTab();
    expect(reloaded.isUsingPasscode).toBe(true);
    expect(reloaded.settings.passcode.enabled).toBe(true);

    // * the same worker, once unlocked, makes the account write of the startup
    const [{default: EncryptionKeyStore}, {default: sessionStorage}, {default: AccountController}, {default: EncryptedStorageLayer}, {getCommonDatabaseState}] = await Promise.all([
      import('@lib/passcode/keyStore'),
      import('@lib/sessionStorage'),
      import('@lib/accounts/accountController'),
      import('@lib/encryptedStorageLayer'),
      import('@config/databases/state')
    ]);
    EncryptionKeyStore.save(KEY);
    const layer = EncryptedStorageLayer.getInstance(getCommonDatabaseState(), 'localStorage__encrypted') as any;
    (sessionStorage as any).encryptedStorageProxy = (type: string, ...args: any[]) => layer[type](...args);
    (sessionStorage as any).warnAboutEncrypting = () => false;
    await AccountController.update(1, {dc2_server_salt: 'a1'}, true);

    expect((await stored(setup)).account1.dc2_server_salt).toBe('a1');
    expect(plainValues()).toEqual([]);
  });

  it('starts locked over settings that already have the old value', async() => {
    const setup = await openTab({passcode: false});
    await setup.metadata.save('settings', settingsOf(false));

    const {isUsingPasscode, settings} = await startTab();

    expect(isUsingPasscode).toBe(true);
    expect(settings).toEqual(settingsOf(true));
  });

  it('starts unlocked after a stale tab has saved its settings over a removed passcode', async() => {
    const setup = await openTab({passcode: false});
    await setup.metadata.save('settings', settingsOf(true));
    const b = await startTab();
    expect(b.isUsingPasscode).toBe(true);

    // * another tab removes the passcode
    await setup.record.delete('data');
    await setup.metadata.save('settings', settingsOf(false));
    await setup.metadata.delete('passcode');

    await b.stateManager.setByKey(joinDeepPath('settings', 'messagesTextSize'), 20);
    expect(await storedSettings(setup)).toEqual({...settingsOf(false), messagesTextSize: 20});
    expect((await startTab()).isUsingPasscode).toBe(false);
  });

  it('takes the mode from a passcode saved together with the settings', async() => {
    const setup = await openTab({passcode: false});
    await setup.record.delete('data');
    await setup.metadata.delete('passcode');
    const {commonStateStorage} = await startTab();

    await commonStateStorage.set({settings: settingsOf(false), passcode: {recoveryPending: true}} as any);

    expect((await storedSettings(setup)).passcode.enabled).toBe(true);
  });

  it.each([
    ['passcode', true], ['passcode', false], ['accounts', true], ['accounts', false]
  ])('keeps the settings, and logs why, when the read of %s fails with %s in them', async(failing, enabled) => {
    const setup = await openTab({passcode: false});
    const {commonStateStorage} = await startTab();
    await setup.metadata.save('settings', settingsOf(enabled));
    const {default: IDBStorage} = await import('@lib/files/idb');
    const error = new Error('disk failure');
    const get = IDBStorage.prototype.get;
    if(failing === 'accounts') vi.spyOn(IDBStorage.prototype, 'getAllKeys').mockRejectedValue(error);
    else vi.spyOn(IDBStorage.prototype, 'get').mockImplementation(function(this: any, ...args: any[]) {
      return args[0] === failing ? Promise.reject(error) : (get as any).apply(this, args);
    } as any);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(await commonStateStorage.get('settings', false)).toEqual(settingsOf(enabled));

    const logged = log.mock.calls.map((args) => args.filter((arg) => typeof(arg) === 'string').join(' '));
    expect(logged).toContainEqual(expect.stringContaining(`mode ${failing}`));
    expect(logged).toContainEqual(expect.stringContaining('using the stored copy'));
  });

  it.each([
    [true, 'first read'], [false, 'first read'], [false, 'second read'], [false, 'every read']
  ])('locks at the deadline with %s in the settings when the mode fails to load as the last tab goes idle, %s', async(enabled, failing) => {
    const setup = await openTab({passcode: false});
    const {commonStateStorage} = await startTab();
    // * a tab of the previous build saves whatever it believes
    await setup.metadata.save('settings', settingsOf(enabled));
    const [{useAutoLock}, {default: IDBStorage}] = await Promise.all([import('@lib/mainWorker/useAutoLock'), import('@lib/files/idb')]);

    const onLock = vi.fn();
    const autoLock = useAutoLock({getPort: () => undefined, getIsLocked: () => false, onLock});
    await commonStateStorage.get('settings', false);

    const get = IDBStorage.prototype.get;
    let reads = 0;
    vi.spyOn(IDBStorage.prototype, 'get').mockImplementation(function(this: any, ...args: any[]) {
      if(args[0] === 'passcode' && (++reads === {'first read': 1, 'second read': 2}[failing] || failing === 'every read')) return Promise.reject(new Error('disk failure'));
      return (get as any).apply(this, args);
    } as any);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    try {
      autoLock.setAreAllIdle(true);
      // * joins the read the auto-lock has just started
      expect((await commonStateStorage.get('settings', false)).passcode.autoLockTimeoutMins).toBe(5);
      await new Promise((resolve) => setImmediate(resolve));
      expect(reads).toBeGreaterThan(0);
      // * which of the two reads fails first is the settings' or the auto-lock's
      if(failing === 'every read') expect(log.mock.calls.flat()).toContain('auto-lock takes the passcode for on');

      vi.advanceTimersByTime(5 * 60 * 1000 - 1);
      expect(onLock).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(onLock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      autoLock.dispose();
    }
  });
});

describe('a tab that still believes the passcode is off', () => {
  beforeEach(async() => {
    await (await openTab({passcode: false})).record.delete('data');
  });

  it('writes no keys to the unencrypted store once another tab has enabled it', async() => {
    const b = await openTab({passcode: false});
    const storage = new b.AppStorage<{token: string}, any>(b.getDatabaseState(2), 'webapp');
    await storage.set({token: 'before'});
    await new b.IDBStorage(b.getDatabaseState(2), 'webapp').clear();

    await b.record.save('data', encryptForTest({}, KEY));

    await expect(b.sessionStorage.set({account1: {dc2_auth_key: 'secret'}})).rejects.toThrow('passcode');
    await expect(b.AccountController.updateStorageForLegacy({dc2_auth_key: 'secret', userId: 1 as any})).rejects.toThrow('passcode');
    await expect(storage.set({token: 'secret'})).rejects.toThrow('passcode');

    expect(plainValues()).toEqual([]);
    expect(await new b.IDBStorage(b.getDatabaseState(2), 'webapp').getAllEntries()).toEqual([]);
  });

  it('writes no keys once a setup has stopped before writing the record of the accounts', async() => {
    const b = await openTab({passcode: false});
    const storage = new b.AppStorage<{token: string}, any>(b.getDatabaseState(2), 'webapp');
    await b.metadata.save('passcode', {recoveryPending: true});

    await expect(b.sessionStorage.set({account1: {dc2_auth_key: 'secret'}})).rejects.toThrow('passcode');
    await expect(b.AccountController.updateStorageForLegacy({dc2_auth_key: 'secret', userId: 1 as any})).rejects.toThrow('passcode');
    await expect(storage.set({token: 'secret'})).rejects.toThrow('passcode');

    expect(plainValues()).toEqual([]);
    expect(await new b.IDBStorage(b.getDatabaseState(2), 'webapp').getAllEntries()).toEqual([]);
  });

  it('rejects a save and a delete when the passcode mode cannot be read', async() => {
    const b = await openTab({passcode: false});
    const storage = new b.AppStorage<{token: string}, any>(b.getDatabaseState(2), 'webapp');
    await storage.set({token: 'before'});

    const get = b.IDBStorage.prototype.get;
    vi.spyOn(b.IDBStorage.prototype, 'get').mockImplementation(function(this: any, ...args: any[]) {
      if(args[0] === 'passcode') return Promise.reject(new Error('disk failure'));
      return (get as any).apply(this, args);
    } as any);

    await expect(storage.set({token: 'after'})).rejects.toThrow('passcode');
    await expect(storage.delete('token')).rejects.toThrow('passcode');
    expect(await new b.IDBStorage(b.getDatabaseState(2), 'webapp').get('token')).toBe('before');
  });

  /** The stores a batch of messages is saved to at the same moment */
  const openStores = (b: Tab) => (['users', 'chats', 'dialogs'] as const)
  .map((name) => new b.AppStorage<{key: string}, any>(b.getDatabaseState(2), name));

  it('checks the passcode mode once for saves made together, and again for the next ones', async() => {
    const b = await openTab({passcode: false});
    const stores = openStores(b);
    const get = vi.spyOn(b.IDBStorage.prototype, 'get');

    await Promise.all(stores.map((storage) => storage.set({key: 'first'})));
    expect(get.mock.calls.filter(([key]) => key === 'passcode')).toHaveLength(1);

    // * another tab enables the passcode
    await b.record.save('data', encryptForTest({}, KEY));
    await Promise.all(stores.map((storage) => expect(storage.set({key: 'secret'})).rejects.toThrow('passcode')));
    for(const name of ['users', 'chats', 'dialogs']) {
      expect(await new b.IDBStorage(b.getDatabaseState(2), name as any).get('key')).toBe('first');
    }
  });

  it('fails only the save the disk refuses among those made together', async() => {
    const b = await openTab({passcode: false});
    const {writePasscodeStorage} = await import('@lib/passcode/storageLock');
    const encrypted = vi.fn();

    const results = await Promise.allSettled([
      writePasscodeStorage(() => Promise.reject(new Error('disk failure')), encrypted),
      writePasscodeStorage(async() => 'stored', encrypted)
    ]);

    expect(results).toEqual([{status: 'rejected', reason: new Error('disk failure')}, {status: 'fulfilled', value: 'stored'}]);
    expect(encrypted).not.toHaveBeenCalled();
    expect(b.DeferredIsUsingPasscode.isUsingPasscodeUndeferred()).toBe(false);
  });

  it('checks again after the lock was refused to saves made together', async() => {
    const b = await openTab({passcode: false});
    const stores = openStores(b);
    const request = vi.spyOn(navigator.locks, 'request').mockRejectedValue(new Error('lock refused'));
    await Promise.all(stores.map((storage) => expect(storage.set({key: 'refused'})).rejects.toThrow('passcode')));
    request.mockRestore();
    await Promise.all(stores.map((storage) => storage.set({key: 'stored'})));

    expect(await new b.IDBStorage(b.getDatabaseState(2), 'users').get('key')).toBe('stored');
  });

  it('rejects a save and a delete when the lock is refused', async() => {
    const b = await openTab({passcode: false});
    const storage = new b.AppStorage<{token: string}, any>(b.getDatabaseState(2), 'webapp');
    await storage.set({token: 'before'});
    const request = vi.spyOn(navigator.locks, 'request').mockRejectedValue(new Error('lock refused'));

    await expect(storage.set({token: 'after'})).rejects.toThrow('passcode');
    await expect(storage.delete('token')).rejects.toThrow('passcode');

    expect(request).toHaveBeenCalledTimes(2);
    expect(await new b.IDBStorage(b.getDatabaseState(2), 'webapp').get('token')).toBe('before');
  });

  it('can be enabled with another key after the last account has logged out', async() => {
    const enable = async(key: CryptoKey) => {
      const tab = await openTab({passcode: false});
      const {withPasscodeStorageLock} = await import('@lib/passcode/storageLock');
      // * empty, and encrypted all the same
      new tab.AppStorage(tab.getDatabaseState(3), 'webapp');
      tab.EncryptionKeyStore.save(key);
      await withPasscodeStorageLock(async() => {
        await tab.AppStorage.toggleEncryptedForAll(true);
        await tab.sessionStorage.encryptEncryptable();
        await tab.metadata.save('passcode', {});
        tab.DeferredIsUsingPasscode.resolveDeferred(true);
      });
      return new tab.IDBStorage(tab.getDatabaseState(3), 'webapp__encrypted').get('data') as Promise<Uint8Array>;
    };

    expect(decryptForTest(await enable(KEY), KEY)).toEqual({});
    const {clearGuestAccountLocalState} = await import('@lib/guestAccountLocalCleanup');
    await clearGuestAccountLocalState(1);

    expect(decryptForTest(await enable(NEXT_KEY), NEXT_KEY)).toEqual({});
  });

  it('moves a write made while this worker was enabling it to the encrypted store', async() => {
    const a = await openTab({passcode: false});
    const {withPasscodeStorageLock} = await import('@lib/passcode/storageLock');
    a.sessionStorage.encryptedStorageProxy = (type: string, ...args: any[]) => (a.layer as any)[type](...args);

    let release: () => void;
    const transition = withPasscodeStorageLock(async() => {
      await new Promise<void>((resolve) => release = resolve);
      a.EncryptionKeyStore.save(KEY);
      await a.layer.mergeDecrypted({});
      a.DeferredIsUsingPasscode.resolveDeferred(true);
    });
    const write = a.sessionStorage.set({account1: {dc2_auth_key: 'secret'}});
    await vi.waitFor(() => expect(release).toBeTruthy());
    release();
    await Promise.all([transition, write]);

    expect((await stored(a)).account1).toEqual({dc2_auth_key: 'secret'});
    expect(plainValues()).toEqual([]);
  });
});
