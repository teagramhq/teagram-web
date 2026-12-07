import type {MyMessage, MessagesStorageKey} from '@appManagers/appMessagesManager';

export type ConferenceInviteHistoryEvent =
  | {name: 'history_multiappend', data: MyMessage}
  | {name: 'message_edit', data: {storageKey: MessagesStorageKey, peerId: PeerId, mid: number, message: MyMessage}}
  | {name: 'history_delete', data: {peerId: PeerId, msgs: Set<number>}};
