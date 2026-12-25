import {readFileSync} from 'fs';
import {resolve} from 'path';
import {beforeAll, expect, it, vi} from 'vitest';
import deferredPromise from '@helpers/cancellablePromise';
import {getMiddleware} from '@helpers/middleware';

let AppDialogsManager: typeof import('@lib/appDialogsManager')['AppDialogsManager'];

// * the module imports most of the client, down to starting its worker. Only what cancels a load is real here
const REAL_MODULES = new Set(['@helpers/cancellablePromise', '@helpers/middleware', '@helpers/middlewarePromise', '@helpers/noop']);

const MOCKS: Record<string, () => object> = {
  '@config/debug': () => ({DEBUG: false, default: false, MOUNT_CLASS_TO: {}}),
  '@lib/accounts/bindManagersToAccount': () => ({bindManagersToSession: (managers: object) => managers}),
  '@stores/folders': () => ({default: () => ({onClick: () => () => {}, hydrateFilters: async() => {}})})
};

beforeAll(async() => {
  const source = readFileSync(resolve(__dirname, '../lib/appDialogsManager.ts'), 'utf8');
  const stubs: Record<string, string[]> = {};
  for(const [, names, path] of source.matchAll(/^import (?!type )([^;]*?) from '(@[^']+)';?$/gm)) {
    if(REAL_MODULES.has(path) || MOCKS[path]) continue;
    const exported = names.match(/\{([^}]*)\}/)?.[1].split(',').map((name) => name.trim().split(' as ')[0]).filter(Boolean) ?? [];
    (stubs[path] ??= ['default']).push(...exported);
  }

  // * each module is mocked once: mocks are resolved in parallel, so either of two for the same one could win
  for(const path in stubs) vi.doMock(path, () => Object.fromEntries(stubs[path].map((name) => [name, function() {}])));
  for(const path in MOCKS) vi.doMock(path, MOCKS[path]);
  ({AppDialogsManager} = await import('@lib/appDialogsManager'));
});

/** An account with no folders of its own yet, so loading its state waits for the server to send them */
function createManager() {
  const requests: ReturnType<typeof deferredPromise<any[]>>[] = [];
  const manager = Object.assign(Object.create(AppDialogsManager.prototype), {
    managers: {
      filtersStorage: {getDialogFilters: () => {
        const request = deferredPromise<any[]>();
        requests.push(request);
        return request;
      }},
      appNotificationsManager: {getNotifyPeerTypeSettings: () => {}},
      appMessagesManager: {fillConversations: () => {}}
    },
    xd: {preloadDialogs: async() => {}},
    stateMiddlewareHelper: getMiddleware(),
    renderStories: vi.fn(),
    initedListeners: true,
    suggestionContainer: {},
    authorizationContainer: {}
  });

  return {manager, requests, load: () => manager.onStateLoaded({filtersArr: []}) as Promise<void>};
}

it('ends quietly when the state is cleared while its folders are loading', async() => {
  const {manager, requests, load} = createManager();

  const first = load();
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  const second = load();
  requests.forEach((request) => request.resolve([]));

  await expect(first).resolves.toBeUndefined();
  await second;
  expect(manager.renderStories).toHaveBeenCalledTimes(1);
});

it('still reports folders that failed to load', async() => {
  const {requests, load} = createManager();
  const failure = new Error('request failed');

  const loading = load();
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  requests[0].reject(failure);

  await expect(loading).rejects.toBe(failure);
});
