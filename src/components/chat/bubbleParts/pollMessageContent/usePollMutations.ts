import {createDelayed} from '@helpers/solid/createDelayed';
import {createMutation} from '@helpers/solid/createMutation';
import {wrapAsyncClickHandler} from '@helpers/wrapAsyncClickHandler';
import {Message} from '@layer';
import {parsePollVoteRestrictionError, PollVoteRestriction} from '@appManagers/utils/polls/pollVoteRestriction';
import {useHotReloadGuard} from '@lib/solidjs/hotReloadGuard';
import {Accessor} from 'solid-js';

export type PollVoteStatus = 'idle' | 'pending' | 'accepted' | 'rejected';

type UsePollMutationsArgs = {
  getOverridenMessage: Accessor<Message.message>;
  isShowingResult: Accessor<boolean>;
  initialIdxFromShuffledIdx: (idx: number) => number;
  activeVoteRestriction: Accessor<PollVoteRestriction | undefined>;
  setVotePending: (pending: boolean) => void;
  setVoteStatus: (status: PollVoteStatus) => void;
  onVoteRestriction: (restriction?: PollVoteRestriction) => void;
  showVoteRestriction: (restriction: PollVoteRestriction) => void;
  onSuccess: () => void;
};

/**
 * Encapsulates the vote request fired by the poll footer.
 */
export function usePollMutations({
  getOverridenMessage,
  isShowingResult,
  initialIdxFromShuffledIdx,
  activeVoteRestriction,
  setVotePending,
  setVoteStatus,
  onVoteRestriction,
  showVoteRestriction,
  onSuccess
}: UsePollMutationsArgs) {
  const {rootScope} = useHotReloadGuard();

  const sendVoteMutation = createMutation(async(indexes: number[]): Promise<PollVoteStatus> => {
    if(isShowingResult() || !indexes.length) return 'idle';

    const message = getOverridenMessage();
    if(message.media?._ !== 'messageMediaPoll') return 'idle';

    const restriction = activeVoteRestriction();
    if(restriction) {
      setVoteStatus('rejected');
      showVoteRestriction(restriction);
      return 'rejected';
    }

    const optionIndexes = indexes.map(initialIdxFromShuffledIdx).filter(idx => idx !== -1);

    try {
      await rootScope.managers.appPollsManager.sendVote(message, optionIndexes);
    } catch(error) {
      const restriction = parsePollVoteRestrictionError((error as ApiError)?.type);
      if(!restriction) throw error;

      setVoteStatus('rejected');
      onVoteRestriction(restriction);
      const activeRestriction = activeVoteRestriction();
      if(activeRestriction) showVoteRestriction(activeRestriction);
      return 'rejected';
    }

    setVoteStatus('accepted');
    onVoteRestriction();
    onSuccess();
    return 'accepted';
  });

  const wrappedSendVote = wrapAsyncClickHandler(async(indexes: number[]) => {
    setVotePending(true);
    setVoteStatus('pending');
    try {
      const result = await sendVoteMutation.mutateAsync(indexes);
      if(result === 'idle') setVoteStatus('idle');
    } catch(error) {
      setVoteStatus('rejected');
      throw error;
    } finally {
      setVotePending(false);
    }
  });

  // In case the vote is sent immediately, we delay the pending state to avoid showing the spinner too soon
  const delayedSendVotePending = createDelayed(sendVoteMutation.isPending, false, value => value ? 100 : -1);

  return {
    sendVoteMutation,
    wrappedSendVote,
    delayedSendVotePending
  };
}
