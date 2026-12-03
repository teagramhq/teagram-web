type RuntimeGlobal = typeof globalThis & {
  __TEAGRAM_ACTIVE_SERVER_ID__?: string,
  __TEAGRAM_ACTIVE_SERVER_HOST__?: string,
  __TEAGRAM_ACTIVE_MTPROTO_TARGET__?: unknown,
  __TEAGRAM_ACTIVE_GUEST_SIGN_UP__?: unknown,
  __TEAGRAM_ACTIVE_TURNSTILE_SITE_KEY__?: unknown,
  __TEAGRAM_ACTIVE_DEMO_WIPE_GENERATION__?: unknown,
  __TEAGRAM_AUTO_GUEST__?: unknown
};

const runtimeGlobal = globalThis as RuntimeGlobal;
export const CROSS_SERVER_PROFILE_CONTEXT_KEY = 'teagram.cross-server-profile-context.v1';
export const CROSS_SERVER_PROFILE_QUERY_PARAM = '__tg_cross_server_profile';

export function isCrossServerProfileSearch(search: string) {
  return new URLSearchParams(search).get(CROSS_SERVER_PROFILE_QUERY_PARAM) === '1';
}

export function shouldUnregisterServiceWorkersForMode(noServiceWorker: boolean, crossServerProfile: boolean) {
  return noServiceWorker && !crossServerProfile;
}

export type CrossServerProfileContext = {
  host: string,
  pendingFragment?: string,
  ready?: boolean
};

export function readCrossServerProfileContext(storage: Pick<Storage, 'getItem'> = sessionStorage): CrossServerProfileContext | undefined {
  try {
    const stored = storage.getItem(CROSS_SERVER_PROFILE_CONTEXT_KEY);
    if(!stored) return;
    const value: unknown = JSON.parse(stored);
    if(!value || typeof value !== 'object' || Array.isArray(value)) return;
    const record = value as Record<string, unknown>;
    if(typeof record.host !== 'string' || record.pendingFragment !== undefined && typeof record.pendingFragment !== 'string') return;
    return {
      host: record.host,
      ...(typeof record.pendingFragment === 'string' ? {pendingFragment: record.pendingFragment} : {}),
      ...(record.ready === true ? {ready: true} : {})
    };
  } catch{
    return;
  }
}

export function isCrossServerProfileFragmentAllowed(fragment: string, storage: Pick<Storage, 'getItem'> = sessionStorage) {
  const context = readCrossServerProfileContext(storage);
  return context?.ready === true && context.pendingFragment === fragment;
}

export function isCrossServerProfileFragmentPending(fragment: string, storage: Pick<Storage, 'getItem'> = sessionStorage) {
  return readCrossServerProfileContext(storage)?.pendingFragment === fragment;
}

export function clearCrossServerProfileFragment(fragment: string, storage: Pick<Storage, 'getItem' | 'setItem'> = sessionStorage) {
  const context = readCrossServerProfileContext(storage);
  if(!context || context.pendingFragment !== fragment) return false;
  storage.setItem(CROSS_SERVER_PROFILE_CONTEXT_KEY, JSON.stringify({host: context.host, ...(context.ready ? {ready: true} : {})}));
  return true;
}

export function getActiveServerId() {
  if(runtimeGlobal.__TEAGRAM_ACTIVE_SERVER_ID__) return runtimeGlobal.__TEAGRAM_ACTIVE_SERVER_ID__;
  if(typeof Window === 'undefined' && typeof location !== 'undefined') {
    const id = new URL(location.href).searchParams.get('__tg_server');
    if(id && /^custom-[0-9a-f]{64}$/.test(id)) return id;
  }
  return 'default';
}

export function getActiveServerQuery() {
  return `__tg_server=${encodeURIComponent(getActiveServerId())}`;
}

export function getServerStoragePrefix() {
  const id = getActiveServerId();
  return id === 'default' ? '' : `teagram-${id}:`;
}

export function scopeServerStorageKey(key: string) {
  return getServerStoragePrefix() + key;
}

export function scopeServerDatabaseName(name: string) {
  const id = getActiveServerId();
  if(id === 'default') return name;
  if(name === 'tweb') return `tweb-${id}`;
  if(name.startsWith('tweb-')) return `tweb-${id}-${name.slice('tweb-'.length)}`;
  if(name === 'telegram') return `telegram-${id}`;
  return `teagram-${id}-${name}`;
}

export function readWorkerMtprotoTarget() {
  if(runtimeGlobal.__TEAGRAM_ACTIVE_MTPROTO_TARGET__) {
    return runtimeGlobal.__TEAGRAM_ACTIVE_MTPROTO_TARGET__;
  }
  if(typeof Window === 'undefined' && typeof location !== 'undefined') {
    const target = new URL(location.href).searchParams.get('__tg_target');
    if(target) {
      try {
        const standard = target.replace(/-/g, '+').replace(/_/g, '/');
        const decoded = atob(standard + '='.repeat((4 - standard.length % 4) % 4));
        return JSON.parse(decoded);
      } catch{
        throw new Error('[MT] worker target metadata is invalid');
      }
    }
  }
}

export function getRuntimeServerId() {
  return runtimeGlobal.__TEAGRAM_ACTIVE_SERVER_ID__ || getActiveServerId();
}

export function getActiveServerHost() {
  return runtimeGlobal.__TEAGRAM_ACTIVE_SERVER_HOST__;
}

export function isActiveGuestSignUpEnabled() {
  return runtimeGlobal.__TEAGRAM_ACTIVE_GUEST_SIGN_UP__ === true;
}

export function isAutoGuestEnabled() {
  return runtimeGlobal.__TEAGRAM_AUTO_GUEST__ === true;
}

export function getActiveTurnstileSiteKey() {
  const siteKey = runtimeGlobal.__TEAGRAM_ACTIVE_TURNSTILE_SITE_KEY__;
  return typeof siteKey === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(siteKey) ? siteKey : undefined;
}

export function getActiveDemoWipeGeneration() {
  const generation = runtimeGlobal.__TEAGRAM_ACTIVE_DEMO_WIPE_GENERATION__;
  return typeof generation === 'string' ? generation : undefined;
}
