import {vi} from 'vitest';

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, Array<(payload: unknown) => void>>();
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
    replayPendingEvents: vi.fn(),
    declineIncoming: vi.fn()
  };
  return {rootScope, controller};
});

vi.mock('@lib/rootScope', () => ({default: mocks.rootScope}));
vi.mock('@lib/calls/conferenceInvitesControllerImpl', () => ({default: mocks.controller}));

import rootScope from '@lib/rootScope';
import conferenceInvitesController from '@lib/calls/conferenceInvitesController';
import type {MessagesStorageKey, MyMessage} from '@appManagers/appMessagesManager';

test('loads only for invite history and replays invite edits and deletes in order', async() => {
  conferenceInvitesController.construct({} as Parameters<typeof conferenceInvitesController.construct>[0]);

  const ordinaryMessage = {
    _: 'messageService',
    action: {_:'messageActionChatEditTitle'}
  } as unknown as MyMessage;
  rootScope.dispatchEvent('history_multiappend', ordinaryMessage);
  expect(mocks.controller.construct).not.toHaveBeenCalled();

  const invite = {
    _: 'messageService',
    action: {_:'messageActionConferenceCall'}
  } as unknown as MyMessage;
  const edit = {storageKey: '7_history' as MessagesStorageKey, peerId: 7 as PeerId, mid: 10, message: invite};
  const deletion = {peerId: 7, msgs: new Set([10])};
  rootScope.dispatchEvent('history_multiappend', invite);
  rootScope.dispatchEvent('message_edit', edit);
  rootScope.dispatchEvent('history_delete', deletion);

  await vi.waitFor(() => expect(mocks.controller.construct).toHaveBeenCalledOnce());
  expect(mocks.controller.replayPendingEvents).toHaveBeenCalledWith([
    {name: 'history_multiappend', data: invite},
    {name: 'message_edit', data: edit},
    {name: 'history_delete', data: deletion}
  ]);
});
