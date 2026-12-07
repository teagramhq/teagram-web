const mocks = vi.hoisted(() => {
  const listeners = new Map<string, Array<(payload: any) => void>>();
  const rootScope = {
    addEventListener: vi.fn((name: string, callback: (payload: any) => void) => {
      const entries = listeners.get(name) ?? [];
      entries.push(callback);
      listeners.set(name, entries);
    }),
    dispatchEvent: vi.fn((name: string, payload: any) => {
      for(const listener of listeners.get(name) ?? []) listener(payload);
    })
  };
  const handled: Array<{name: string, data: any}> = [];
  const controller = {
    currentCall: undefined as unknown,
    construct: vi.fn(() => {
      rootScope.addEventListener('call_update', (data) => handled.push({name: 'call_update', data}));
      rootScope.addEventListener('call_signaling', (data) => handled.push({name: 'call_signaling', data}));
    }),
    addEventListener: vi.fn(),
    getCallByUserId: vi.fn(),
    ringRequestedCall: vi.fn(),
    startCallInternal: vi.fn(),
    isOtherCallActive: vi.fn(() => false)
  };
  return {rootScope, controller, handled};
});

vi.mock('@config/debug', () => ({default: false, MOUNT_CLASS_TO: {}}));
vi.mock('@environment/callSupport', () => ({default: true}));
vi.mock('@lib/rootScope', () => ({default: mocks.rootScope}));
vi.mock('@lib/calls/groupCallsController', () => ({default: {groupCall: undefined}}));
vi.mock('@lib/calls/rtmpCallsController', () => ({default: {currentCall: undefined}}));
vi.mock('@lib/calls/callsControllerImpl', () => ({default: mocks.controller}));

import {CallsControllerFacade} from '@lib/calls/callsController';

test('replays call updates and signaling received while the call engine loads', async() => {
  const facade = new CallsControllerFacade();
  facade.construct({} as any);

  const request = {_: 'phoneCallRequested', id: 21, admin_id: 42, pFlags: {video: true}};
  const signaling = {callId: 21, data: new Uint8Array([1, 2, 3])};
  mocks.rootScope.dispatchEvent('call_update', request);
  mocks.rootScope.dispatchEvent('call_signaling', signaling);

  await vi.waitFor(() => expect(mocks.handled).toHaveLength(2));

  expect(mocks.handled.map(({name}) => name)).toEqual(['call_update', 'call_signaling']);
  expect(mocks.handled[0].data).toEqual(request);
  expect(mocks.handled[0].data).not.toBe(request);
  expect(mocks.handled[1].data).toEqual(signaling);
  expect(mocks.handled[1].data.data).not.toBe(signaling.data);
  expect(mocks.controller.construct).toHaveBeenCalledOnce();
});
