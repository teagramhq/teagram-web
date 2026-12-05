import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {scopeServerStorageKey} from '@config/serverContext';

vi.mock('@lib/debug/memoryReport', () => ({
  default: async() => ({metrics: {heapUsed: 1}})
}));

const runtime = globalThis as any;
const customServer = (character: string) => `custom-${character.repeat(64)}`;

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
  delete runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
});

afterEach(() => {
  (window as any).memoryWatchStop?.();
  localStorage.clear();
  delete runtime.__TEAGRAM_ACTIVE_SERVER_ID__;
});

test('memory watch keeps raw persistent data in the active server namespace', async() => {
  runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = customServer('a');
  const configKey = scopeServerStorageKey('memory_watch');
  const logKey = scopeServerStorageKey('memory_watch_log');

  await import('@lib/debug/memoryWatch');
  (window as any).memoryWatch(1);

  await vi.waitFor(() => {
    expect(localStorage.getItem(configKey)).not.toBeNull();
    expect(localStorage.getItem(logKey)).not.toBeNull();
  });

  expect(localStorage.getItem('memory_watch')).toBeNull();
  expect(localStorage.getItem('memory_watch_log')).toBeNull();
});

test('popup checked stories and filter do not cross server namespaces', async() => {
  runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = customServer('a');
  const checkedKeyA = scopeServerStorageKey('popup-sandbox-checked');
  const filterKeyA = scopeServerStorageKey('popup-sandbox-checked-filter');
  const checkedA = await import('@components/popupSandbox/checkedStories');
  checkedA.setStoryChecked('story-a', true);
  checkedA.setCheckedFilter('checked');

  expect(localStorage.getItem(checkedKeyA)).toBe('["story-a"]');
  expect(localStorage.getItem(filterKeyA)).toBe('checked');

  runtime.__TEAGRAM_ACTIVE_SERVER_ID__ = customServer('b');
  vi.resetModules();
  const checkedB = await import('@components/popupSandbox/checkedStories');

  expect(checkedB.checkedStoriesCount()).toBe(0);
  expect(checkedB.checkedFilter()).toBe('all');
  expect(localStorage.getItem('popup-sandbox-checked')).toBeNull();
  expect(localStorage.getItem('popup-sandbox-checked-filter')).toBeNull();
});
