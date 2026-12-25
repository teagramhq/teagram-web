import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const logWarn = vi.hoisted(() => vi.fn());

vi.mock('@lib/logger', () => ({LogTypes: {Warn: 1}, logger: () => ({warn: logWarn})}));

import getClientAccount, {setClientAccount} from '@lib/serviceWorker/clientAccounts';

const ANSWER_TIMEOUT = 300;

let clientNumber = 0;

// * a fresh id per test: the answers are kept by client id for the whole worker
function fakeClient(account: number): Client {
  clientNumber++;
  return {id: `client-${clientNumber}`, url: `https://web.example/k/?account=${account}`} as unknown as Client;
}

describe('getClientAccount', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    logWarn.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('answers with the account the tab says it shows, not the one its url was opened with', async() => {
    const client = fakeClient(2);
    const answer = getClientAccount(client);

    setClientAccount(client.id, 1);

    await expect(answer).resolves.toBe(1);
  });

  it('takes the tab\'s answer over the url once it has come, with no wait for the timeout', async() => {
    const client = fakeClient(2);
    setClientAccount(client.id, 3);

    await expect(getClientAccount(client)).resolves.toBe(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('falls back to the url once after the timeout when a tab does not answer', async() => {
    const client = fakeClient(2);
    let settled = false;
    const answer = getClientAccount(client).then((account) => {
      settled = true;
      return account;
    });

    await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT - 1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await expect(answer).resolves.toBe(2);
    expect(logWarn).toHaveBeenCalledWith('client did not report its active account before timeout; using URL fallback', client.id, 2);
  });

  it('does not wait for a silent tab again once it has fallen back to its url', async() => {
    const client = fakeClient(4);
    const first = getClientAccount(client);
    await vi.advanceTimersByTimeAsync(ANSWER_TIMEOUT);
    await expect(first).resolves.toBe(4);

    await expect(getClientAccount(client)).resolves.toBe(4);
    expect(vi.getTimerCount()).toBe(0);
  });
});
