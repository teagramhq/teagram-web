import showPickUserPopup, {createCopyLinkFooter} from '@components/popups/pickUser';
import {copyTextToClipboard} from '@helpers/clipboard';
import {getAccountSession, isAccountSessionCurrent} from '@lib/accounts/getCurrentAccount';
import {showCallAccount} from '@lib/calls/callAccount';
import type GroupCallInstance from '@lib/calls/groupCallInstance';
import shareGroupCallInviteLink from '@components/call/shareInviteLink';
import createInviteViaLinkRow from '@components/groupCall/inviteViaLinkRow';
import {toastNew} from '@components/toast';

export default async function openConferenceInvitePicker(
  instance: GroupCallInstance,
  options: {isAlive: () => boolean, onSelect: (peerIds: PeerId[]) => void}
) {
  // The link is fetched with the participants rather than on the click: the clipboard only accepts a write
  // in the same tick as the user gesture, and a round trip in between loses that activation.
  if(!await showCallAccount(instance.accountNumber)) return;

  const accountSession = getAccountSession();
  const isStillWanted = () => options.isAlive() &&
    isAccountSessionCurrent(accountSession, instance.accountNumber);
  if(!isStillWanted()) return;

  const [participants, link] = await Promise.all([
    instance.participants,
    instance.managers.appGroupCallsManager.exportGroupCallInvite(instance.id).catch((err): undefined => {
      console.error('export group call invite failed', err);
      return undefined;
    })
  ]);
  if(!isStillWanted()) return;

  return new Promise<void>((resolve) => {
    // Confirming with nothing picked used to be a dead button. It is the moment you want the link itself.
    const copyFooter = createCopyLinkFooter({
      confirmLangKey: 'ConferenceCall.Invite.Button',
      copy: () => {
        if(!isStillWanted()) return;
        if(!link) {
          toastNew({langPackKey: 'Error.AnError'});
          return;
        }

        copyTextToClipboard(link);
        toastNew({langPackKey: 'LinkCopied'});
      },
      confirm: () => popup.finalize()
    });

    // tdesktop's conference invite box: a multi-select list with an "Invite via Link" row and one request per person.
    const popup = showPickUserPopup({
      titleLangKey: 'ConferenceCall.Invite.Title',
      peerType: ['dialogs', 'contacts'],
      placeholder: 'Search',
      exceptSelf: true,
      multiSelect: true,
      ...copyFooter,
      excludePeerIds: new Set([
        ...participants.keys(),
        ...instance.memberWithAccessPeerIds
      ]),
      filterPeerTypeBy: (peer) => peer._ === 'user' && !peer.pFlags.bot,
      onSelect: (chosen) => {
        const peerIds = chosen.map(({peerId}) => peerId);
        if(!peerIds.length || !isStillWanted()) return;

        // Don't hold the picker open for the round trips; the batch reports once all invites answer.
        options.onSelect(peerIds);
      },
      onClose: resolve
    });

    popup.selector.section.content.prepend(createInviteViaLinkRow({
      middleware: popup.middleware,
      onClick: () => {
        popup.hide();
        void shareGroupCallInviteLink(instance, {canManage: false, isAlive: isStillWanted});
      }
    }));
  });
}
