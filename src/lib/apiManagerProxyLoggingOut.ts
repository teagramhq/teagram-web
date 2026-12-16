import type {ActiveAccountNumber} from '@lib/accounts/types';
import type {BroadcastEvents} from '@lib/rootScope';

type LoggingOutPayload = BroadcastEvents['logging_out'];

export function foldLoggingOutEvents(initialAccount: ActiveAccountNumber, events: LoggingOutPayload[]) {
  let destination: ActiveAccountNumber | undefined = initialAccount;
  let shouldClear = false;
  let keepHash = false;
  let clearSameSlotHash = false;
  for(const event of events) {
    if(event.accountNumber === undefined) {
      destination = undefined;
      shouldClear = true;
      keepHash = false;
      clearSameSlotHash = false;
    } else if(destination !== undefined && event.moves?.[destination]) {
      destination = event.moves[destination];
      keepHash = true;
      clearSameSlotHash = false;
    } else if(destination === event.accountNumber) {
      destination = event.migrateTo;
      shouldClear = !event.migrateTo;
      keepHash = false;
      clearSameSlotHash = event.migrateTo === initialAccount;
    }
  }
  return {destination, shouldClear, keepHash, clearSameSlotHash};
}
