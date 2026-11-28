type SubscriptionChatInvite = {
  subscription_pricing?: unknown,
  pFlags?: {can_refulfill_subscription?: boolean}
};

export function shouldOpenChatInvitePayment(chatInvite: SubscriptionChatInvite, allowSubscriptionPayment = true) {
  return allowSubscriptionPayment && Boolean(chatInvite.subscription_pricing) && !chatInvite.pFlags?.can_refulfill_subscription;
}
