import {expect, test, vi} from 'vitest';
import {createArchiveSearchIncompleteStatus} from '@components/archiveSearchStatus';
import I18n from '@lib/langPack';
import rootScope from '@lib/rootScope';

test('archive search failure has an accessible retry action', async() => {
  vi.spyOn(rootScope, 'dispatchEvent').mockImplementation((() => {}) as any);
  await I18n.loadLocalLangPackAndApply();
  const onRetry = vi.fn();
  const status = createArchiveSearchIncompleteStatus(onRetry);

  expect(status.getAttribute('role')).toBe('alert');
  expect(status.textContent).toContain('Some archived chats could not be searched.');

  const retryButton = status.querySelector('button');
  expect(retryButton?.textContent).toBe('Try again');
  retryButton?.click();
  expect(onRetry).toHaveBeenCalledOnce();
});
