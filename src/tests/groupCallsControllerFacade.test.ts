import {vi} from 'vitest';

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, Array<(payload: unknown) => void>>();
  const replayed: unknown[] = [];
  const rootScope = {
    addEventListener: vi.fn((name: string, listener: (payload: unknown) => void) => {
      const current = handlers.get(name) || [];
      current.push(listener);
      handlers.set(name, current);
    }),
    dispatchEvent: vi.fn((name: string, payload: unknown) => {
      handlers.get(name)?.forEach((listener) => listener(payload));
    })
  };
  const controller = {
    addEventListener: vi.fn(),
    construct: vi.fn(),
    replayPendingEvents: vi.fn((events: Array<{name: string, data: unknown}>) => {
      replayed.push(...events.map((event) => event.data));
    })
  };
  return {rootScope, controller, replayed};
});

vi.mock('@lib/rootScope', () => ({default: mocks.rootScope}));
vi.mock('@lib/calls/groupCallsControllerImpl', () => ({default: mocks.controller}));

import rootScope from '@lib/rootScope';
import groupCallsController from '@lib/calls/groupCallsController';
import type {GroupCall, GroupCallParticipant} from '@layer';

test('loads on a group call update and replays the event after attaching the implementation', async() => {
  groupCallsController.construct({} as Parameters<typeof groupCallsController.construct>[0]);
  expect(mocks.controller.construct).not.toHaveBeenCalled();

  const groupCall = {_:'groupCall', id: 42} as unknown as GroupCall;
  const unrelatedListener = vi.fn();
  const unrelatedParticipantListener = vi.fn();
  rootScope.addEventListener('group_call_update', unrelatedListener);
  rootScope.addEventListener('group_call_participant', unrelatedParticipantListener);
  rootScope.dispatchEvent('group_call_update', groupCall);
  expect(groupCallsController.hasPendingGroupCall).toBe(true);
  const participantEvent = {
    groupCallId: 42,
    participant: {_:'groupCallParticipant'} as unknown as GroupCallParticipant
  };
  rootScope.dispatchEvent('group_call_participant', participantEvent);

  await vi.waitFor(() => expect(mocks.controller.construct).toHaveBeenCalledOnce());
  expect(mocks.replayed).toEqual([groupCall, participantEvent]);
  expect(unrelatedListener).toHaveBeenCalledOnce();
  expect(unrelatedParticipantListener).toHaveBeenCalledOnce();
  expect(groupCallsController.hasPendingGroupCall).toBe(false);
});
