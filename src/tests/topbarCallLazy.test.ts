// @vitest-environment jsdom
import {vi} from 'vitest';

const mocks = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;
  class Emitter {
    private listeners = new Map<string, Set<Listener>>();
    public addEventListener(name: string, listener: Listener) {
      const current = this.listeners.get(name) || new Set<Listener>();
      current.add(listener);
      this.listeners.set(name, current);
    }
    public removeEventListener(name: string, listener: Listener) {
      this.listeners.get(name)?.delete(listener);
    }
    public dispatch(name: string, ...args: unknown[]) {
      this.listeners.get(name)?.forEach((listener) => listener(...args));
    }
  }

  const callsController = new Emitter();
  const groupCallsController = new Emitter();
  const rtmpCallsController = new Emitter();
  const implementation = {
    container: undefined as HTMLElement | undefined,
    destroy: vi.fn()
  };
  const createImplementation = vi.fn(() => {
    implementation.container = document.createElement('div');
    implementation.container.className = 'full-call-topbar';
    return implementation as {container: HTMLElement, destroy: () => void};
  });
  const createTopbarPlate = vi.fn(() => {
    const container = document.createElement('div');
    container.className = 'pinned-container pinned-call';
    return {container, destroy: vi.fn()};
  });
  return {callsController, groupCallsController, rtmpCallsController, implementation, createImplementation, createTopbarPlate};
});

vi.mock('@lib/calls/callsController', () => ({default: mocks.callsController}));
vi.mock('@lib/calls/groupCallsController', () => ({default: mocks.groupCallsController}));
vi.mock('@lib/calls/rtmpCallsController', () => ({default: mocks.rtmpCallsController}));
vi.mock('@components/chat/topbarPlate', () => ({createTopbarPlate: mocks.createTopbarPlate}));
vi.mock('@components/topbarCallImpl', () => ({default: mocks.createImplementation}));

import createTopbarCall from '@components/topbarCall';

test('mounts the call topbar only after the first active call event', async() => {
  const topbarCall = createTopbarCall({} as Parameters<typeof createTopbarCall>[0]);
  document.body.append(topbarCall.container);

  expect(mocks.createImplementation).not.toHaveBeenCalled();

  mocks.callsController.dispatch('instance', {instance: {id: 1}});
  await vi.waitFor(() => expect(mocks.createImplementation).toHaveBeenCalledOnce());

  expect(document.body.firstElementChild).toBe(mocks.implementation.container);
  topbarCall.destroy();
  expect(mocks.implementation.destroy).toHaveBeenCalledOnce();
});
