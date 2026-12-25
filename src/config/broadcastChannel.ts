import type {ActiveAccountNumber} from '@lib/accounts/types';

export const unversionedMainBroadcastChannelName = 'webk-main-broadcast-channel';

export type LoggingOutPayload = {
  eventId?: string,
  accountNumber?: ActiveAccountNumber,
  migrateTo?: ActiveAccountNumber,
  moves?: Partial<Record<ActiveAccountNumber, ActiveAccountNumber>>
};

/**
 * Make sure to add handling of different versions of the app open in different tabs when adding more complex events
 */
export type MainBroadcastChannelEvents = {
  // * `dropFlags`: flags switched off in Settings → Experimental, which leave every tab's URL too, or that URL would
  // * turn them on again; a version without it reloads as it is
  reload: void | {dropFlags: string[]};
  // * a sign-out of a guest account, sent once by the worker that made it: a private tab has a worker of its own,
  // * which the others never hear, so the tabs of the server follow it from here (`moves` as in rootScope)
  logging_out: LoggingOutPayload;
};
