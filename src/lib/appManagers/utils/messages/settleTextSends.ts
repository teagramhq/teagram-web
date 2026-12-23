export type TextSend = {sent: unknown, part: UnsentText};

/**
 * Settles the sends of one text that went in parts. A failure carries as `unsent` the parts that reached no
 * message, as one text; the parts that were queued are in the chat, and are not to be sent again.
 */
export default async function settleTextSends(sends: TextSend[]) {
  const results = await Promise.allSettled(sends.map(({sent}) => sent));
  let queuedError: ApiError, unsentError: ApiError, unsent: UnsentText;
  results.forEach((result, index) => {
    if(result.status !== 'rejected') return;
    const error: ApiError = result.reason;
    if(error?.queued) {
      queuedError ??= error;
      return;
    }

    unsentError ??= error;
    const {text, entities = [], messages} = error?.unsent || sends[index].part;
    unsent ||= {text: '', entities: [], messages: 0};
    const offset = unsent.text.length;
    unsent.entities.push(...entities.map((entity) => ({...entity, offset: entity.offset + offset})));
    unsent.text += text;
    unsent.messages += messages;
  });

  // * a plain object: the fields of an Error do not cross the worker
  if(unsent) throw {...unsentError, type: unsentError?.type, unsent} as ApiError;
  if(queuedError) throw queuedError;
}
