import {createMutable} from 'solid-js/store';
import rootScope from '@lib/rootScope';
import {renderComponent} from '@helpers/solid/renderComponent';
import {getMiddleware} from '@helpers/middleware';
import {PollMessageContent, type PollMessageContentProps} from '@components/chat/bubbleParts/pollMessageContent';
import SolidJSHotReloadGuardProvider, {hotReloadGuardReady} from '@lib/solidjs/hotReloadGuardProvider';
import '@lib/solidjs/hotReloadGuardValue';
import type {Message, MessageMedia, Poll, PollResults, TextWithEntities} from '@layer';

export type PollFooterState = {
  voters: number,
  /** several answers, chosen first and then sent by the footer */
  multiple?: boolean,
  /** no list of who voted, so no "View Votes" */
  anonymous?: boolean,
  /** the answer this account voted for */
  chosen?: number,
  closed?: boolean
};

const ANSWERS = ['yes', 'no'];

const plain = (text: string): TextWithEntities.textWithEntities => ({_: 'textWithEntities', text, entities: []});

function buildPoll({voters, multiple, anonymous, chosen, closed}: PollFooterState): {poll: Poll, results: PollResults} {
  const option = (idx: number) => new Uint8Array([idx]);
  return {
    poll: {
      _: 'poll',
      id: '1',
      hash: '0',
      pFlags: {
        ...(anonymous ? {} : {public_voters: true}),
        ...(multiple ? {multiple_choice: true} : {}),
        ...(closed ? {closed: true} : {})
      },
      question: plain('Poll?'),
      answers: ANSWERS.map((text, idx) => ({_: 'pollAnswer', text: plain(text), option: option(idx)})),
      chosenIndexes: chosen === undefined ? [] : [chosen]
    },
    results: {
      _: 'pollResults',
      pFlags: {},
      total_voters: voters,
      results: ANSWERS.map((_, idx) => ({
        _: 'pollAnswerVoters',
        pFlags: chosen === idx ? {chosen: true} : {},
        option: option(idx),
        voters: idx === 0 ? voters : 0
      }))
    }
  };
}

/**
 * What votes and the end of the poll do to the chat that is open. Several states arrive one right after another,
 * before the page draws a frame.
 */
export function updatePoll(...states: PollFooterState[]) {
  states.forEach((state) => rootScope.dispatchEventSingle('poll_update', buildPoll(state)));
}

/**
 * A group's poll in a bubble, drawn by the app's own component in its own styles, with the managers a vote
 * asks answered here: a vote's update arrives before the request resolves, as the server sends it.
 */
export async function mountPollFooter(state: PollFooterState) {
  await hotReloadGuardReady();

  const appPollsManager = {
    getPollVoteRestriction: async(): Promise<undefined> => undefined,
    sendVote: async(_message: Message.message, indexes: number[]) => {
      updatePoll({...state, voters: state.voters + 1, chosen: indexes[0]});
    }
  };
  const timeManager = {getServerTimeOffset: async() => 0};
  rootScope.managers = {...rootScope.managers, appPollsManager, timeManager} as any;

  const host = document.createElement('div');
  host.id = 'poll-footer';
  host.style.cssText = 'position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;background:var(--background-color);';
  const bubble = document.createElement('div');
  bubble.className = 'bubble is-in poll-message';
  const content = document.createElement('div');
  content.className = 'bubble-content';
  content.style.cssText = 'width:260px;';
  const messageDiv = document.createElement('div');
  messageDiv.className = 'message';
  const container = document.createElement('div');
  container.className = 'poll-message-content';
  messageDiv.append(container);
  content.append(messageDiv);
  bubble.append(content);
  host.append(bubble);
  document.body.append(host);

  const {poll, results} = buildPoll(state);
  const media: MessageMedia.messageMediaPoll = {_: 'messageMediaPoll', poll, results};
  const message = {_: 'message', pFlags: {}, id: 1, mid: 1, peerId: -1 as PeerId, message: '', date: 0, media} as unknown as Message.message;

  renderComponent({
    element: container,
    Component: PollMessageContent,
    props: createMutable<PollMessageContentProps>({
      element: container,
      isRegularSurface: true,
      message,
      peerId: -1 as PeerId,
      poll,
      results,
      media,
      canSend: async() => true,
      loadPromises: [],
      controls: {}
    }),
    middleware: getMiddleware().get(),
    HotReloadGuard: SolidJSHotReloadGuardProvider
  });
}
