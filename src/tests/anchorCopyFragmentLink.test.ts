import {afterEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  loadFragmentLinkBuilders: vi.fn(),
  logError: vi.fn(),
  copyTextToClipboard: vi.fn(),
  toastNew: vi.fn(),
  attachClickEvent: vi.fn(),
  cancelEvent: vi.fn()
}));

vi.mock('@helpers/loadFragmentLinkBuilders', () => ({loadFragmentLinkBuilders: mocks.loadFragmentLinkBuilders}));
vi.mock('@lib/logger', () => ({logger: () => ({error: mocks.logError})}));
vi.mock('@helpers/clipboard', () => ({copyTextToClipboard: mocks.copyTextToClipboard}));
vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));
vi.mock('@helpers/dom/clickEvent', () => ({attachClickEvent: mocks.attachClickEvent}));
vi.mock('@helpers/dom/cancelEvent', () => ({default: mocks.cancelEvent}));

import anchorCopy from '@helpers/dom/anchorCopy';

describe('anchor copy fragment URL failures', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('leaves the anchor without a link, and no unhandled rejection, when the link chunk does not load', async() => {
    const failure = new Error('link chunk failed to load');
    const logError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const load = mocks.loadFragmentLinkBuilders.mockRejectedValue(failure);

    const anchor = anchorCopy({username: 'alice'});

    await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(logError).toHaveBeenCalledWith('Could not load fragment link helpers', failure));
    await vi.waitFor(() => expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'}));
    expect(anchor.getAttribute('href')).toBeNull();
  });

  it('logs a failed build through the link chunk helper', async() => {
    const failure = new Error('server host unavailable');
    mocks.loadFragmentLinkBuilders.mockResolvedValue({
      buildFragmentLinkURLOrReport: async() => { mocks.logError('Could not build a link', failure); }
    });

    anchorCopy({username: 'alice'});

    await vi.waitFor(() => expect(mocks.logError).toHaveBeenCalledWith('Could not build a link', failure));
  });
});
