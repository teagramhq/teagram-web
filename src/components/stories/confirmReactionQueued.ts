import {toastNew} from '@components/toast';

/** A reaction sent as a message counts once its message is queued: one that never is says it was not sent */
export default async function confirmReactionQueued(queued: Promise<boolean>) {
  const isQueued = await queued;
  if(!isQueued) toastNew({langPackKey: 'Teagram.Story.ReactionNotSent'});
  return isQueued;
}
