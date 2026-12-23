/** `queued` resolves once the part has its message: from then on it cannot come back unsent */
export type TextSend = {sent: unknown, part: UnsentText, queued?: Promise<unknown>};

/**
 * Settles the sends of one text that went in parts. A failure carries as `unsent` the parts that reached no
 * message, as one text; the parts that were queued are in the chat, and are not to be sent again. It is thrown
 * without waiting for those.
 */
export default async function settleTextSends(sends: TextSend[]) {
  const settled = Promise.allSettled(sends.map(({sent}) => sent));
  const results = await Promise.allSettled(sends.map(({sent, queued}) => queued ? Promise.race([queued, sent]) : sent));
  let unsentError: ApiError, unsent: UnsentText;
  results.forEach((result, index) => {
    if(result.status !== 'rejected' || result.reason?.queued) return;
    const error: ApiError = result.reason;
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

  for(const result of await settled) {
    if(result.status === 'rejected') throw result.reason;
  }
}
