import {describe, expect, it} from 'vitest';
import {shouldOpenChatInvitePayment} from '@/lib/shouldOpenChatInvitePayment';

describe('chat invite subscription payment', () => {
  const chatInvite = {
    subscription_pricing: {amount: 100, currency: 'XTR'},
    pFlags: {can_refulfill_subscription: false}
  };

  it('blocks subscription payment for v1 confirmation links', () => {
    expect(shouldOpenChatInvitePayment(chatInvite, false)).toBe(false);
  });

  it('keeps subscription payment enabled for existing invite flows', () => {
    expect(shouldOpenChatInvitePayment(chatInvite)).toBe(true);
  });
});
