import {expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({toastNew: vi.fn()}));

vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));

import reportFragmentLinkError from '@components/chat/bubbleParts/adminLogsResolver/reportFragmentLinkError';

it('shows a generic error toast', async() => {
  reportFragmentLinkError();

  await vi.waitFor(() => expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'}));
});
