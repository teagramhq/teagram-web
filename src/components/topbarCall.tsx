import type {AppManagers} from '@lib/managers';
import ListenerSetter from '@helpers/listenerSetter';
import {logger} from '@lib/logger';
import {createTopbarPlate} from '@components/chat/topbarPlate';
import callsController from '@lib/calls/callsController';
import groupCallsController from '@lib/calls/groupCallsController';
import rtmpCallsController from '@lib/calls/rtmpCallsController';

export type TopbarCallController = {
  container: HTMLElement,
  destroy: () => void
};

export default function createTopbarCall(managers: AppManagers): TopbarCallController {
  const listenerSetter = new ListenerSetter();
  const shell = createTopbarPlate({
    modifier: 'call',
    height: 24,
    initiallyHidden: false,
    render: () => null
  });
  shell.container.setAttribute('aria-hidden', 'true');

  let destroyed = false;
  let loading: Promise<void> | undefined;
  let implementation: TopbarCallController | undefined;

  const load = () => {
    if(destroyed || loading || implementation) return;
    loading = import('@components/topbarCallImpl').then(({default: createTopbarCallImpl}) => {
      if(destroyed) return;
      implementation = createTopbarCallImpl(managers);
      shell.container.replaceWith(implementation.container);
    }).catch((err) => {
      logger('CC').error('loading call topbar failed', err);
    }).finally(() => {
      loading = undefined;
    });
  };

  listenerSetter.add(callsController)('instance', ({instance}) => {
    if(instance) load();
  });
  listenerSetter.add(callsController)('accepting', () => load());
  listenerSetter.add(groupCallsController)('instance', () => load());
  listenerSetter.add(rtmpCallsController)('currentCallChanged', (call) => {
    if(call) load();
  });

  if(callsController.currentCall || groupCallsController.groupCall || rtmpCallsController.currentCall) {
    load();
  }

  return {
    get container() {
      return implementation?.container ?? shell.container;
    },
    destroy: () => {
      destroyed = true;
      listenerSetter.removeAll();
      implementation?.destroy();
      shell.destroy();
    }
  };
}
