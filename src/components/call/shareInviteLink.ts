import shareUrlToPeers from '@components/popups/shareUrl';
import {toastNew} from '@components/toast';
import type {GroupCall} from '@layer';
import type GroupCallInstance from '@lib/calls/groupCallInstance';
import {showCallAccount} from '@lib/calls/callAccount';
import {
  getAccountSession,
  getCurrentAccount,
  isAccountSessionCurrent
} from '@lib/accounts/getCurrentAccount';

/**
 * Export the call's own invite link and hand it to the sharing picker — the
 * `Share Link` affordance tdesktop offers both in the call menu and as the
 * first row of the invite box (calls_group_invite_controller.cpp:661).
 *
 * Which link gets minted follows calls_group_settings.cpp (~919-966): the
 * speaker link (`can_self_unmute`) exists only for someone who can manage the
 * call, everyone else shares the listener link, and an RTMP stream never has
 * a speaker link. It used to mint the speaker link for every participant and
 * fall back to the host chat's invite link when the export failed — a link that
 * has nothing to do with the call and that a listener was never meant to hand
 * out.
 *
 * `isAlive` guards the surface that started the share. When switching to the
 * call closes that surface, the call's account session must last through export
 * and picker creation. The link goes to that account's chats.
 */
export default async function shareGroupCallInviteLink(
  instance: GroupCallInstance,
  options: {canManage: boolean, isAlive?: () => boolean}
): Promise<void> {
  const isAlive = options.isAlive ?? (() => true);
  const isRtmp = !!(instance.groupCall as GroupCall.groupCall)?.pFlags?.rtmp_stream;
  const canSelfUnmute = options.canManage && !isRtmp;

  if(!isAlive()) return;

  let isStillWanted: () => boolean;
  if(instance.accountNumber !== getCurrentAccount()) {
    if(!await showCallAccount(instance.accountNumber)) return;
    const callSession = getAccountSession();
    isStillWanted = () => !instance.isClosing && isAccountSessionCurrent(callSession, instance.accountNumber);
  } else {
    const callSession = getAccountSession();
    isStillWanted = () => isAlive() && !instance.isClosing && isAccountSessionCurrent(callSession, instance.accountNumber);
  }
  if(!isStillWanted()) return;

  let link: string;
  try {
    link = await instance.managers.appGroupCallsManager.exportGroupCallInvite(instance.id, canSelfUnmute);
  } catch(err) {
    if(!isStillWanted()) return;
    console.error('export group call invite failed', err);
    toastNew({langPackKey: 'Error.AnError'});
    return;
  }

  if(!isStillWanted()) return;

  try {
    if(instance.e2e) {
      // A conference link is handed over in the Call Link box, not thrown
      // straight at the sharing picker — tdesktop's own "share the conference
      // link" goes through `ShowConferenceCallLinkBox`
      // (calls_group_panel.cpp:1087). The box is what carries copy, share and
      // the link's own menu; the picker alone offers no way to just take the
      // link. Imported here because the box reaches back into the call stack.
      const {default: showCallLinkPopup} = await import('@components/call/callLinkPopup');
      if(!isStillWanted()) return;

      showCallLinkPopup({
        link,
        callId: instance.id,
        canManage: !!(instance.groupCall as GroupCall.groupCall)?.pFlags?.creator
      });
      return;
    }

    shareUrlToPeers({
      url: link,
      multiSelect: true,
      toastKey: 'InviteLinkSentSingle',
      toastKeyForMany: 'InviteLinkSentMany'
    });
  } catch(err) {
    if(!isStillWanted()) return;
    console.error('open share invite popup failed', err);
    toastNew({langPackKey: 'Error.AnError'});
  }
}
