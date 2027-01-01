import {expect, it, vi} from 'vitest';

// * the server sells no Premium, whatever its app config says about it

vi.hoisted(() => {
  // * the real proxy starts its workers and requests as it is imported
  vi.stubGlobal('Worker', class Worker {
    addEventListener() {}
    postMessage() {}
    terminate() {}
  });
  vi.stubGlobal('fetch', () => new Promise(() => {}));
});

import apiManagerProxy from '@lib/apiManagerProxy';

it('blocks buying Premium under a config without premium_purchase_blocked', async() => {
  vi.spyOn(apiManagerProxy, 'getAppConfig').mockReturnValue(Promise.resolve({} as any));

  await expect(Promise.resolve(apiManagerProxy.isPremiumPurchaseBlocked())).resolves.toBe(true);
});
