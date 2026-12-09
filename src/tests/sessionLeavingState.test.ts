import {describe, expect, it} from 'vitest';
import {getAccountSession, isSessionLeaving, setAccountSwitchingTo, setCurrentAccount} from '@lib/accounts/getCurrentAccount';

// * the accessor the e2e and real-client records read: it reports the same predicate the slider tab applies
describe('session leaving state', () => {
  it('reports which term refuses a tab open, and agrees with isSessionLeaving', () => {
    const state = () => (globalThis as any).sessionLeavingState();

    expect(state()).toMatchObject({sessionEnded: false, switchPending: false, switchTarget: null, refusedBy: 'none'});
    expect(isSessionLeaving(getAccountSession())).toBe(false);

    setAccountSwitchingTo(3 as any);
    expect(state()).toMatchObject({switchPending: true, switchTarget: 3, refusedBy: 'switch-pending'});
    expect(isSessionLeaving(getAccountSession())).toBe(true);

    setAccountSwitchingTo(undefined);
    setCurrentAccount(2 as any);
    expect(state()).toMatchObject({sessionEnded: false, refusedBy: 'none'});
  });
});
