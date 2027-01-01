type RuntimeGlobal = typeof globalThis & {
  __TEAGRAM_ACTIVE_SERVER_ID__?: string,
  __TEAGRAM_ACTIVE_SERVER_HOST__?: string,
  __TEAGRAM_ACTIVE_SERVER_PIN__?: {host: string, endpoint: string, dc_id: number, key_fingerprint: string},
  __TEAGRAM_ACTIVE_MTPROTO_TARGET__?: unknown,
  __TEAGRAM_ACTIVE_GUEST_SIGN_UP__?: unknown,
  __TEAGRAM_ACTIVE_TURNSTILE_SITE_KEY__?: unknown,
  __TEAGRAM_ACTIVE_DEMO_WIPE_GENERATION__?: unknown,
  __TEAGRAM_AUTO_GUEST__?: unknown
};

const runtimeGlobal = globalThis as RuntimeGlobal;
// Same name as CROSS_SERVER_PROFILE_QUERY_PARAM in serverHost; importing it from there would split this module off the startup chunk.
export function isCrossServerProfileSearch(search: string) {
  return new URLSearchParams(search).get('__tg_cross_server_profile') === '1';
}

export function shouldUnregisterServiceWorkersForMode(noServiceWorker: boolean, crossServerProfile: boolean) {
  return noServiceWorker && !crossServerProfile;
}
export function getActiveServerId() {
  if(runtimeGlobal.__TEAGRAM_ACTIVE_SERVER_ID__) return runtimeGlobal.__TEAGRAM_ACTIVE_SERVER_ID__;
  if(typeof Window === 'undefined' && typeof location !== 'undefined') {
    const id = new URL(location.href).searchParams.get('__tg_server');
    if(id && /^custom-[0-9a-f]{64}$/.test(id)) return id;
  }
  return 'default';
}

// a worker says which server it is for in its script URL
export function isServiceWorkerForServer(serviceWorker: ServiceWorker, serverId: string) {
  try {
    return new URL(serviceWorker.scriptURL).searchParams.get('__tg_server') === serverId;
  } catch(error) {
    console.error('Could not read the service worker address', error);
    return false;
  }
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

export function getActiveServerPin() {
  return runtimeGlobal.__TEAGRAM_ACTIVE_SERVER_PIN__;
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
