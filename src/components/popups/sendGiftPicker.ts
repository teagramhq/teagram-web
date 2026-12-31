import showPickUserPopup from '@components/popups/pickUser';

type PickUserOptions = Parameters<typeof showPickUserPopup>[0];

/** The recipient picker behind "Gift Stars": the caller says what a pick does. */
export default function showSendGiftPicker(options: Partial<PickUserOptions> & Pick<PickUserOptions, 'onSelect'>) {
  return showPickUserPopup({
    titleLangKey: 'SendGiftTo',
    placeholder: 'Chat.Menu.SendGift',
    selfPresence: 'SendGiftSelfCaption',
    meAsSaved: false,
    filterPeerTypeBy: ['isRegularUser', 'isBroadcast'],
    ...options
  });
}
