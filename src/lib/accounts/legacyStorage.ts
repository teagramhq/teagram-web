import tsNow from '@helpers/tsNow';
import type {TrueDcId} from '@types';

import type {AccountSessionData} from '@lib/accounts/types';
import {withPersistedPasscodeMode} from '@lib/passcode/appStorageWriteGuard';

type SessionStorage = Pick<typeof import('@lib/sessionStorage').default, 'set' | 'delete'>;

export async function updateLegacyStorage(
  accountData: Partial<AccountSessionData> | null,
  migrationLockHeld: boolean,
  sessionStorage: SessionStorage
) {
  return withPersistedPasscodeMode(async(enabled) => {
    if(accountData !== null && enabled) return;

    const data = accountData || {};
    const obj: Parameters<SessionStorage['set']>[0] = {};
    const toClear: (keyof typeof obj)[] = [];

    const set = <Key extends keyof typeof obj>(key: Key, value: typeof obj[Key]) => {
      if(value) obj[key] = value;
      else toClear.push(key);
    };

    for(let i = 1; i <= 5; i++) {
      const authKeyKey = `dc${i as TrueDcId}_auth_key` as const;
      const serverSaltKey = `dc${i as TrueDcId}_server_salt` as const;
      set(authKeyKey, data[authKeyKey]);
      set(serverSaltKey, data[serverSaltKey]);
    }

    data.auth_key_fingerprint && set('auth_key_fingerprint', data.auth_key_fingerprint);
    set('user_auth', data.userId && {
      date: tsNow(true),
      id: data.userId,
      dcID: data.dcId || 0
    });
    set('dc', data.dcId);

    await Promise.all([
      sessionStorage.set(obj, true),
      ...toClear.map((key) => sessionStorage.delete(key, true))
    ]);
  }, migrationLockHeld);
}
