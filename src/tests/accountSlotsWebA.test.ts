// * Web A (web.telegram.org/a) keeps its accounts in the same slots of localStorage (`account${n}`): switching
// * between the versions keeps the accounts signed in only while both read what the other one writes there.
// * The real storage runs here, so a slot holds what localStorage holds: the user id as the string Web A compares.
// * Writes made here go to localStorage too, and drop what the storage cached.
const dropCache = () => window.dispatchEvent(new StorageEvent('storage', {key: null}));
const storage = {
  // * the raw JSON of each localStorage key, as Web A reads it
  values: new Proxy({} as Record<string, any>, {
    get: (_target, key) => {
      if(typeof key !== 'string') return undefined;
      const raw = localStorage.getItem(key);
      return raw === null ? undefined : JSON.parse(raw);
    },
    set: (_target, key, value) => {
      localStorage.setItem(key as string, JSON.stringify(value));
      dropCache();
      return true;
    }
  })
};

vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {isUsingPasscode: async() => false, isUsingPasscodeUndeferred: () => false, resolveDeferred: () => {}}}));
// * a write reads the passcode mode from IndexedDB, which this environment has not got: nothing is stored there
vi.mock('@lib/files/idb', async(importOriginal) => ({
  ...await importOriginal<typeof import('@lib/files/idb')>(),
  default: class {
    public async get(): Promise<undefined> { return undefined; }
  }
}));

import '@helpers/peerIdPolyfill';
import AccountController from '@lib/accounts/accountController';
import AppAccountManager from '@appManagers/appAccountManager';
import type {User} from '@layer';

const AUTH_KEY = 'ab'.repeat(256);

function clearStorage() {
  localStorage.clear();
  dropCache();
}

describe('account slots shared with Web A', () => {
  beforeEach(clearStorage);

  test('the user id is written as the string Web A compares, and read back as a number', async() => {
    await AccountController.update(1, {userId: 1234567, dcId: 2, dc2_auth_key: AUTH_KEY});

    expect(localStorage.getItem('account1')).toContain('"userId":"1234567"');
    expect(storage.values.account1.userId).toBe('1234567');
    expect((await AccountController.get(1)).userId).toBe(1234567);
    // * an uncached read, which is what the next write starts from, reads the number too
    expect((await AccountController.get(1, true)).userId).toBe(1234567);
    expect(await AccountController.getUserIds()).toEqual([1234567]);
  });

  test('the legacy keys of the first account stay as Web A reads them', async() => {
    await AccountController.update(1, {userId: 1234567, dcId: 4, dc4_auth_key: AUTH_KEY});

    expect(storage.values.dc).toBe(4);
    expect(storage.values.dc4_auth_key).toBe(AUTH_KEY);
    expect(storage.values.user_auth).toMatchObject({id: 1234567, dcID: 4});
  });

  test('an account Web A wrote is read, what Web A keeps beside it stays', async() => {
    storage.values.account2 = {
      dcId: 4,
      dc4_auth_key: AUTH_KEY,
      userId: '777000',
      firstName: 'Web',
      avatarUri: 'data:image/png;base64,AA==',
      authKeyCreatedAt: 1700000000
    };

    expect((await AccountController.get(2)).userId).toBe(777000);
    await AccountController.update(2, {dc4_server_salt: 'AAAAAAAAAAAAAAAA'});

    expect(storage.values.account2).toMatchObject({
      userId: '777000',
      firstName: 'Web',
      avatarUri: 'data:image/png;base64,AA==',
      authKeyCreatedAt: 1700000000,
      dc4_server_salt: 'AAAAAAAAAAAAAAAA'
    });
  });

  test('a slot Web A left empty is skipped, and is the one a new account goes to', async() => {
    storage.values.account1 = {dcId: 2, dc2_auth_key: AUTH_KEY, userId: '1'};
    storage.values.account3 = {dcId: 2, dc2_auth_key: AUTH_KEY, userId: '3'};

    expect(await AccountController.getAccountNumbers()).toEqual([1, 3]);
    expect(await AccountController.getTotalAccounts()).toBe(2);
    expect(await AccountController.getUserIds()).toEqual([1, 3]);
    expect(await AccountController.getFreeAccountNumber()).toBe(2);
  });

  test('an account of the test servers is Web A\'s alone: not listed, not written to, not taken', async() => {
    storage.values.account1 = {dcId: 2, dc2_auth_key: AUTH_KEY, userId: '5', isTest: true};
    storage.values.account2 = {dcId: 2, dc2_auth_key: AUTH_KEY, userId: '6'};
    const testAccount = structuredClone(storage.values.account1);

    expect(await AccountController.getAccountNumbers()).toEqual([2]);
    expect(await AccountController.getFreeAccountNumber()).toBe(3);
    await AccountController.get(1);
    await AccountController.update(1, {temp_auth_keys: {'2': {key: 'bb', salt: 'cc', expiresAt: 1, permKeyId: 'dd'}}});
    expect(storage.values.account1).toEqual(testAccount);
  });
});

describe('the DC of a slot', () => {
  beforeEach(clearStorage);

  async function createApiManager(accountNumber: 1 | 2 | 3) {
    const {ApiManager} = await import('@appManagers/apiManager');
    const apiManager = Object.create(ApiManager.prototype);
    Object.assign(apiManager, {
      baseDcId: 0,
      getAccountNumber: () => accountNumber,
      // * a move to another DC lets the previous one's connection drain
      getNetworker: () => new Promise(() => {})
    });
    return apiManager as InstanceType<typeof ApiManager>;
  }

  test('a sign-in not finished yet keeps its DC apart from `dcId`, which would make a session of it to Web A', async() => {
    const apiManager = await createApiManager(3);
    expect(await apiManager.getBaseDcId()).toBe(2);
    apiManager.setBaseDcId(4);
    await AccountController.whenUpdated(3);

    expect(storage.values.account3).toEqual({sign_in_dc_id: 4});

    // * the sign-in goes on after a reload where it was
    expect(await (await createApiManager(3)).getBaseDcId()).toBe(4);
  });

  test('a signed-in slot keeps its DC in `dcId`', async() => {
    await AccountController.update(2, {userId: 20, dcId: 5});
    expect(await (await createApiManager(2)).getBaseDcId()).toBe(5);

    const apiManager = await createApiManager(2);
    await apiManager.getBaseDcId();
    apiManager.setBaseDcId(1);
    await AccountController.whenUpdated(2);
    expect(storage.values.account2).toMatchObject({userId: '20', dcId: 1});
    expect(storage.values.account2.sign_in_dc_id).toBeUndefined();
  });
});

describe('who the account is, for Web A\'s menu of accounts', () => {
  const user: User.user = {
    _: 'user',
    id: 1234567,
    pFlags: {self: true, premium: true},
    first_name: 'Ann',
    last_name: 'Lee',
    phone: '15550001111',
    color: {_: 'peerColor', color: 5},
    emoji_status: {_: 'emojiStatus', document_id: '5368324170671202286'},
    photo: {_: 'userProfilePhoto', pFlags: {}, photo_id: '42', dc_id: 2}
  };

  test('the fields are Web A\'s', () => {
    expect(AccountController.getSessionUserFields(user)).toEqual({
      firstName: 'Ann',
      lastName: 'Lee',
      phone: '15550001111',
      color: 5,
      isPremium: true,
      emojiStatusId: '5368324170671202286'
    });

    expect(AccountController.getSessionUserFields({
      ...user,
      pFlags: {},
      color: {_: 'peerColorCollectible', collectible_id: 1, gift_emoji_id: 2, background_emoji_id: 3, accent_color: 4, colors: []},
      emoji_status: undefined
    })).toMatchObject({color: undefined, isPremium: false, emojiStatusId: undefined});
  });

  function createManager(self: User.user, accountNumber: 1 | 2 = 1) {
    const downloadAvatar = vi.fn(async() => new Blob([new Uint8Array([0xff, 0xd8, 0xff])], {type: 'image/jpeg'}));
    const manager = new AppAccountManager();
    manager.setManagersAndAccountNumber({
      appUsersManager: {getSelf: () => self},
      appAvatarsManager: {downloadAvatar}
    } as any, accountNumber);
    return {manager, downloadAvatar};
  }

  beforeEach(clearStorage);

  test('the account\'s slot gets who it is and its avatar', async() => {
    await AccountController.update(1, {userId: user.id as number, dcId: 2, dc2_auth_key: AUTH_KEY});
    const {manager, downloadAvatar} = createManager(user);
    manager.saveSessionUser();
    await vi.waitFor(() => expect(storage.values.account1.avatarUri).toBeDefined());

    expect(downloadAvatar).toHaveBeenCalledWith(user.id, user.photo, 'photo_small');
    expect(storage.values.account1).toMatchObject({
      userId: '1234567',
      firstName: 'Ann',
      lastName: 'Lee',
      phone: '15550001111',
      color: 5,
      isPremium: true,
      emojiStatusId: '5368324170671202286',
      avatarUri: 'data:image/jpeg;base64,/9j/',
      dc2_auth_key: AUTH_KEY
    });
  });

  test('an avatar already in the slot is kept at first, and replaced when the photo changes', async() => {
    await AccountController.update(1, {userId: user.id as number, dcId: 2, avatarUri: 'data:image/png;base64,AA=='});
    const self = structuredClone(user);
    const {manager, downloadAvatar} = createManager(self);
    manager.saveSessionUser();
    await vi.waitFor(() => expect(storage.values.account1.firstName).toBe('Ann'));
    await AccountController.whenUpdated(1);
    expect(downloadAvatar).not.toHaveBeenCalled();
    expect(storage.values.account1.avatarUri).toBe('data:image/png;base64,AA==');

    delete self.photo;
    manager.saveSessionUser();
    await vi.waitFor(() => expect(storage.values.account1.avatarUri).toBeUndefined());
  });

  test('at first what Web A wrote is kept, what changes later is written', async() => {
    await AccountController.update(1, {userId: user.id as number, dcId: 2, firstName: 'Anna', avatarUri: 'data:image/png;base64,AA=='});
    const self = structuredClone(user);
    const {manager} = createManager(self);
    manager.saveSessionUser();
    await vi.waitFor(() => expect(storage.values.account1.lastName).toBe('Lee'));
    expect(storage.values.account1.firstName).toBe('Anna');

    self.first_name = 'Hanna';
    manager.saveSessionUser();
    await vi.waitFor(() => expect(storage.values.account1.firstName).toBe('Hanna'));
  });

  test('a slot that is another account\'s by now is left alone', async() => {
    await AccountController.update(2, {userId: 999, dcId: 2});
    const {manager} = createManager(user, 2);
    manager.saveSessionUser();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await AccountController.whenUpdated(2);

    expect(storage.values.account2).toEqual({userId: '999', dcId: 2, push_key: expect.any(String)});
  });
});

describe('signing out of slot 1 shifts the accounts this client keeps', () => {
  beforeEach(clearStorage);

  const TEST_AUTH_KEY = 'cd'.repeat(256);
  const THIRD_AUTH_KEY = 'ef'.repeat(256);

  test('with slot 2 empty, the legacy keys of the signed-out account are gone, so a reload does not bring them back', async() => {
    await AccountController.update(1, {userId: 1, dcId: 2, dc2_auth_key: AUTH_KEY});
    await AccountController.update(3, {userId: 3, dcId: 2, dc2_auth_key: THIRD_AUTH_KEY});
    expect(localStorage.getItem('user_auth')).not.toBeNull();

    await AccountController.shiftAccounts(1, await AccountController.getOwnSlotsFrom(1));

    // * the next start reads what is left: slot 1 is empty, and no legacy key is there to import into it
    dropCache();
    expect(await AccountController.getAccountNumbers()).toEqual([2]);
    expect((await AccountController.get(1)).userId).toBeUndefined();
    expect(localStorage.getItem('user_auth')).toBeNull();
    expect(localStorage.getItem('dc')).toBeNull();
    expect(localStorage.getItem('dc2_auth_key')).toBeNull();
  });

  test('a legacy fingerprint is removed when signing out slot 1 with slot 2 empty and slot 3 signed in', async() => {
    await AccountController.update(1, {
      userId: 1,
      dcId: 2,
      dc2_auth_key: AUTH_KEY,
      auth_key_fingerprint: AUTH_KEY.slice(0, 8)
    });
    await AccountController.update(3, {userId: 3, dcId: 2});

    expect(storage.values.auth_key_fingerprint).toBe(AUTH_KEY.slice(0, 8));
    await AccountController.shiftAccounts(1, await AccountController.getOwnSlotsFrom(1));

    expect(storage.values.account2.userId).toBe('3');
    expect(localStorage.getItem('auth_key_fingerprint')).toBeNull();
  });

  test('a Web A account of the test servers keeps its slot between the accounts this client shifts', async() => {
    storage.values.account1 = {userId: '1', dcId: 2, dc2_auth_key: AUTH_KEY};
    storage.values.account2 = {userId: '5', isTest: true, dcId: 2, dc2_auth_key: TEST_AUTH_KEY};
    storage.values.account3 = {userId: '3', dcId: 4, dc4_auth_key: THIRD_AUTH_KEY};
    const testAccount = structuredClone(storage.values.account2);

    await AccountController.shiftAccounts(1, await AccountController.getOwnSlotsFrom(1));

    // * the production account of slot 3 moves into slot 1; the test account in slot 2 is as Web A left it
    expect(storage.values.account1).toMatchObject({userId: '3', dcId: 4});
    expect(storage.values.account2).toEqual(testAccount);
    expect(storage.values.account3).toBeUndefined();
    // * the legacy keys follow slot 1, and never take the test account's key
    expect(storage.values.user_auth).toMatchObject({id: 3, dcID: 4});
    expect(storage.values.dc).toBe(4);
    expect(storage.values.dc4_auth_key).toBe(THIRD_AUTH_KEY);
    expect(storage.values.dc2_auth_key).toBeUndefined();
  });
});

describe('the slots a sign-out leaves', () => {
  beforeEach(clearStorage);

  test('1, 2 and 4 are production and 3 is Web A\'s: the shift moves 2 to 1 and 4 to 2, and Web A\'s slot stays', async() => {
    storage.values.account1 = {userId: '1', dcId: 2, dc2_auth_key: AUTH_KEY};
    storage.values.account2 = {userId: '2', dcId: 2, dc2_auth_key: AUTH_KEY};
    storage.values.account3 = {userId: '5', isTest: true, dcId: 2, dc2_auth_key: AUTH_KEY};
    storage.values.account4 = {userId: '4', dcId: 2, dc2_auth_key: AUTH_KEY};

    const own = await AccountController.getOwnSlotsFrom(1);
    expect(own).toEqual([1, 2, 4]);
    expect(AccountController.getSlotMoves(own)).toEqual({2: 1, 4: 2});
  });

  test('a duplicate signed in again in slot 2 goes where the shift leaves it, not one slot before it past Web A\'s', async() => {
    storage.values.account1 = {userId: '1', dcId: 2, dc2_auth_key: AUTH_KEY};
    storage.values.account2 = {userId: '9', dcId: 2, dc2_auth_key: AUTH_KEY};
    storage.values.account3 = {userId: '5', isTest: true, dcId: 2, dc2_auth_key: AUTH_KEY};
    storage.values.account4 = {userId: '9', dcId: 2, dc2_auth_key: AUTH_KEY};

    // * signing into account 4 again in slot 2 makes slot 4 the duplicate: it moves to slot 2, not to 3
    expect(await AccountController.getSlotAfterSignOut(4, 2)).toBe(2);
    // * Web A's account stays where it is, and accounts above the signed-out slot that did not move keep their slots
    expect(await AccountController.getSlotAfterSignOut(3, 2)).toBe(3);
    expect(await AccountController.getSlotAfterSignOut(1, 2)).toBe(1);
  });
});
