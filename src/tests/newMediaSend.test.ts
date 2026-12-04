import {beforeEach, describe, expect, it, vi} from 'vitest';

const toastNew = vi.hoisted(() => vi.fn());

vi.mock('@components/toast', () => ({toastNew}));

import handleMediaSendFailure from '@components/popups/mediaSendError';

beforeEach(() => toastNew.mockClear());

describe('new media send failures', () => {
  it('reports a rejected send', async() => {
    await handleMediaSendFailure(Promise.reject({type: 'UPLOAD_DISABLED', code: 403}));

    expect(toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
  });

  it('ignores a canceled upload', async() => {
    await handleMediaSendFailure(Promise.reject({type: 'UPLOAD_CANCELED', code: 400}));

    expect(toastNew).not.toHaveBeenCalled();
  });
});
