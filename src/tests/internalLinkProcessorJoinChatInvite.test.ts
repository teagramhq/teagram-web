import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  createPayment: vi.fn(),
  createPopup: vi.fn()
}));

vi.mock('@components/popups', () => ({default: {createPopup: mocks.createPopup}}));
vi.mock('@components/popups/joinChatInvite', () => ({default: class PopupJoinChatInvite {}}));
vi.mock('@components/popups/payment', () => ({default: {create: mocks.createPayment}}));

import {INTERNAL_LINK_TYPE, type InternalLink} from '@/lib/internalLink';
import {openChatInvitePopup} from '@/lib/openChatInvitePopup';
import type {ChatInvite} from '@layer';

const paidInvite = {
  _: 'chatInvite',
  pFlags: {channel: true, megagroup: true},
  title: 'Paid community',
  photo: {_: 'photoEmpty', id: '0'},
  participants_count: 12,
  color: 0,
  subscription_pricing: {
    _: 'starsSubscriptionPricing',
    period: 2_592_000,
    amount: 100
  }
} as ChatInvite.chatInvite;
const paymentPopup = {addEventListener: vi.fn()};

describe('openChatInvitePopup', () => {
  beforeEach(() => {
    mocks.createPayment.mockReset().mockResolvedValue(paymentPopup);
    paymentPopup.addEventListener.mockReset();
    mocks.createPopup.mockReset();
  });

  it('keeps v1 subscription invites on the confirmation path', async() => {
    const link: InternalLink.InternalLinkJoinChat = {
      _: INTERNAL_LINK_TYPE.JOIN_CHAT,
      invite: 'AQID'
    };

    await openChatInvitePopup(link, paidInvite, true, vi.fn());

    expect(mocks.createPayment).not.toHaveBeenCalled();
    expect(mocks.createPopup).toHaveBeenCalledWith(expect.any(Function), 'AQID', paidInvite, true);
  });

  it('opens payment for generic subscription invites', async() => {
    const onPaid = vi.fn();
    const link: InternalLink.InternalLinkJoinChat = {
      _: INTERNAL_LINK_TYPE.JOIN_CHAT,
      invite: 'AQID'
    };

    await openChatInvitePopup(link, paidInvite, undefined, onPaid);

    expect(mocks.createPayment).toHaveBeenCalledWith({
      inputInvoice: {_: 'inputInvoiceChatInviteSubscription', hash: 'AQID'},
      chatInvite: paidInvite,
      noPaymentForm: true
    });
    expect(mocks.createPopup).not.toHaveBeenCalled();

    const onFinish = paymentPopup.addEventListener.mock.calls[0][1];
    onFinish('paid');
    expect(onPaid).toHaveBeenCalledOnce();
  });
});
