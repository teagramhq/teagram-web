import type {GroupCall, GroupCallParticipant} from '@layer';
import type {GroupCallId} from '@appManagers/appGroupCallsManager';

export type PendingGroupCallEvent =
  | {name: 'group_call_update', data: GroupCall}
  | {name: 'group_call_participant', data: {groupCallId: GroupCallId, participant: GroupCallParticipant}};
