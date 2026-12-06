import type CallInstance from '@lib/calls/callInstance';
import type ConferenceInviteInstance from '@lib/calls/conferenceInviteInstance';

type AnyCallInstance = CallInstance | ConferenceInviteInstance;

export default async function showCallPopup(instance: AnyCallInstance, options: {
  onClose?: () => void
} = {}) {
  const {default: open} = await import('./popup');
  open(instance, options);
}
