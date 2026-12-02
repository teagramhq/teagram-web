import {afterEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  loadFragmentLinks: vi.fn(),
  logError: vi.fn(),
  copyTextToClipboard: vi.fn(),
  toastNew: vi.fn(),
  attachClickEvent: vi.fn(),
  cancelEvent: vi.fn()
}));

vi.mock('@helpers/loadFragmentLinks', () => ({loadFragmentLinks: mocks.loadFragmentLinks}));
vi.mock('@lib/logger', () => ({logger: () => ({error: mocks.logError})}));
vi.mock('@helpers/clipboard', () => ({copyTextToClipboard: mocks.copyTextToClipboard}));
vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));
vi.mock('@helpers/dom/clickEvent', () => ({attachClickEvent: mocks.attachClickEvent}));
vi.mock('@helpers/dom/cancelEvent', () => ({default: mocks.cancelEvent}));

import anchorCopy from '@helpers/dom/anchorCopy';

describe('anchor copy fragment URL failures', () => {
  afterEach(() => vi.clearAllMocks());

  it('logs a failed username URL build instead of leaving an unhandled rejection', async() => {
    const failure = new Error('link chunk failed to load');
    mocks.loadFragmentLinks.mockRejectedValue(failure);

    const anchor = anchorCopy({username: 'alice'});

    await vi.waitFor(() => expect(mocks.logError).toHaveBeenCalledWith('Could not build a link', failure));
    expect(anchor.getAttribute('href')).toBeNull();
  });
});
