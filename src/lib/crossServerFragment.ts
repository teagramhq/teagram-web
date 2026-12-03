import {DEFAULT_SERVER_HOST, normalizeServerHost} from '@config/serverHost';
import {CROSS_SERVER_PROFILE_CONTEXT_KEY, CROSS_SERVER_PROFILE_QUERY_PARAM} from '@config/serverHost';
import {decodeFragmentLink, encodeFragmentLink, type FragmentLink} from '@lib/fragmentLink';

export {CROSS_SERVER_PROFILE_CONTEXT_KEY, CROSS_SERVER_PROFILE_QUERY_PARAM};

export type CrossServerProfileContext = {
  host: string,
  pendingFragment?: string,
  ready?: boolean
};

function readStoredCrossServerProfileContext(storage: Pick<Storage, 'getItem'> = sessionStorage): CrossServerProfileContext | undefined {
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

export function isCrossServerProfileFragmentPending(fragment: string, storage: Pick<Storage, 'getItem'> = sessionStorage) {
  return readStoredCrossServerProfileContext(storage)?.pendingFragment === fragment;
}

export function routeCrossServerFragment(fragment: string) {
  const runtime = globalThis as typeof globalThis & {
    __TEAGRAM_ROUTE_CROSS_SERVER_FRAGMENT__?: (code: string) => Promise<boolean>
  };
  return runtime.__TEAGRAM_ROUTE_CROSS_SERVER_FRAGMENT__?.(fragment) || Promise.resolve(false);
}

export function makeServerLocalFragment(link: FragmentLink) {
  if(link.type === 5 || !link.host || link.host === DEFAULT_SERVER_HOST) {
    throw new Error('This link cannot be opened as a cross-server profile link');
  }
  const {host: _host, ...serverLink} = link;
  return encodeFragmentLink(serverLink as FragmentLink);
}

export function writeCrossServerProfileContext(
  storage: Pick<Storage, 'setItem'>,
  hostInput: string,
  pendingFragment?: string,
  ready = false
) {
  const host = normalizeServerHost(hostInput);
  if(host === DEFAULT_SERVER_HOST) throw new Error('The default server does not need a cross-server profile');
  if(pendingFragment) {
    const link = decodeFragmentLink(pendingFragment);
    if(link.host || link.type === 5) throw new Error('The cross-server profile link must be server-local');
  }
  const context: CrossServerProfileContext = {
    host,
    ...(pendingFragment ? {pendingFragment} : {}),
    ...(ready ? {ready: true} : {})
  };
  storage.setItem(CROSS_SERVER_PROFILE_CONTEXT_KEY, JSON.stringify(context));
  return context;
}

export function readCrossServerProfileContext(storage: Pick<Storage, 'getItem'> = sessionStorage): CrossServerProfileContext | undefined {
  const record = readStoredCrossServerProfileContext(storage);
  if(!record) return;

  let host: string;
  try {
    host = normalizeServerHost(record.host);
  } catch{
    return;
  }
  if(host !== record.host || host === DEFAULT_SERVER_HOST) return;

  const pendingFragment = record.pendingFragment;
  if(pendingFragment) {
    try {
      const link = decodeFragmentLink(pendingFragment);
      if(link.host || link.type === 5) return;
    } catch{
      return;
    }
  }

  return {
    host,
    ...(pendingFragment ? {pendingFragment} : {}),
    ...(record.ready === true ? {ready: true} : {})
  };
}

export function isCrossServerProfileFragmentAllowed(fragment: string, storage: Pick<Storage, 'getItem'> = sessionStorage) {
  const context = readCrossServerProfileContext(storage);
  return context?.ready === true && context.pendingFragment === fragment;
}

export function clearCrossServerProfileFragment(fragment: string, storage: Pick<Storage, 'getItem' | 'setItem'> = sessionStorage) {
  const context = readCrossServerProfileContext(storage);
  if(!context || context.pendingFragment !== fragment) return false;
  storage.setItem(CROSS_SERVER_PROFILE_CONTEXT_KEY, JSON.stringify({host: context.host, ...(context.ready ? {ready: true} : {})}));
  return true;
}
