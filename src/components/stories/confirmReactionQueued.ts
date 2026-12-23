import {toastNew} from '@components/toast';

/** A reaction sent as a message counts once its message is queued: one that never is shows the error */
export default async function confirmReactionQueued(queued: Promise<boolean>) {
  const isQueued = await queued;
  if(!isQueued) toastNew({langPackKey: 'Error.AnError'});
  return isQueued;
}
