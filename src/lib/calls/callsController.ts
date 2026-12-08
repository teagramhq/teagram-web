import DEBUG, {MOUNT_CLASS_TO} from '@config/debug';
import IS_CALL_SUPPORTED from '@environment/callSupport';
import EventListenerBase from '@helpers/eventListenerBase';
import type {PhoneCall} from '@layer';
import type {CallId} from '@appManagers/appCallsManager';
import type CallInstance from '@lib/calls/callInstance';
import type {CallsController} from '@lib/calls/callsControllerImpl';
import type {CallAccount} from '@lib/calls/callAccount';
import type {ActiveAccountNumber} from '@lib/accounts/types';
import GROUP_CALL_STATE from '@lib/calls/groupCallState';
import groupCallsController from '@lib/calls/groupCallsController';
import rtmpCallsController from '@lib/calls/rtmpCallsController';
import type {TabManagers} from '@lib/managers';
import rootScope from '@lib/rootScope';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {logger} from '@lib/logger';

type CallsControllerEvents = {
  instance: (details: {hasCurrent: boolean, instance: CallInstance}) => void,
  accepting: (instance: CallInstance) => void,
  incompatible: (userId: UserId) => void,
  conferenceMigration: (details: {
    instance: CallInstance,
    state: 'started' | 'completed' | 'failed'
  }) => void
};

type PendingCallEvent =
  | {name: 'call_update', data: PhoneCall}
  | {name: 'call_signaling', data: {callId: CallId, data: Uint8Array}};

/**
 * The P2P call engine is needed only when a call arrives or the user starts one.
 * Keep its listeners and methods behind this small facade so chat-list startup
 * does not fetch the call engine. Updates that arrive while its chunk loads are
 * replayed in order after the implementation has attached its listeners.
 */
export class CallsControllerFacade extends EventListenerBase<CallsControllerEvents> {
  private managers!: TabManagers;
  private controller?: CallsController;
  private loading?: Promise<CallsController>;
  private pendingEvents: PendingCallEvent[] = [];

  public construct(managers: TabManagers) {
    this.managers = managers;
    if(!IS_CALL_SUPPORTED) return;

    rootScope.addEventListener('call_update', (call) => {
      if(this.controller) return;
      this.pendingEvents.push({name: 'call_update', data: structuredClone(call)});
      void this.getController().catch((err) => logger('CC').error('loading call engine failed', err));
    });

    rootScope.addEventListener('call_signaling', ({callId, data}) => {
      if(this.controller) return;
      this.pendingEvents.push({name: 'call_signaling', data: {callId, data: data.slice()}});
      void this.getController().catch((err) => logger('CC').error('loading call engine failed', err));
    });
  }

  private getController(): Promise<CallsController> {
    if(this.controller) return Promise.resolve(this.controller);
    if(this.loading) return this.loading;
    if(!this.managers) return Promise.reject(new Error('call engine requested before managers were constructed'));

    const managers = bindManagersToSession(this.managers);
    this.loading = import('@lib/calls/callsControllerImpl').then(({default: controller}) => {
      controller.addEventListener('instance', (details) => this.dispatchEvent('instance', details));
      controller.addEventListener('accepting', (instance) => this.dispatchEvent('accepting', instance));
      controller.addEventListener('incompatible', (userId) => this.dispatchEvent('incompatible', userId));
      controller.addEventListener('conferenceMigration', (details) => this.dispatchEvent('conferenceMigration', details));

      controller.construct(managers);
      this.controller = controller;

      const pendingEvents = this.pendingEvents;
      this.pendingEvents = [];
      for(const event of pendingEvents) {
        rootScope.dispatchEvent(event.name, event.data as never);
      }

      return controller;
    }).finally(() => {
      this.loading = undefined;
    });

    return this.loading;
  }

  public get currentCall() {
    return this.controller?.currentCall;
  }

  public async getCurrentCall() {
    if(this.controller) return this.controller.currentCall;
    if(!this.pendingEvents.length && !this.loading) return undefined;
    return (await this.getController()).currentCall;
  }

  public getCallByUserId(userId: UserId, accountNumber?: ActiveAccountNumber) {
    return this.controller?.getCallByUserId(userId, accountNumber);
  }

  public wouldUnloadEndCall() {
    if(this.controller) return this.controller.wouldUnloadEndCall();

    const hasPendingCall = this.pendingEvents.some((event) => {
      if(event.name === 'call_signaling') return true;
      const call = event.data;
      return call._ !== 'phoneCallDiscarded' && (call._ !== 'phoneCallRequested' || !!(call.pFlags as Partial<{out?: true}>).out);
    });
    const groupCall = groupCallsController.groupCall;
    return !!(
      hasPendingCall ||
      rtmpCallsController.currentCall ||
      (groupCall && groupCall.state !== GROUP_CALL_STATE.CLOSED)
    );
  }

  public async ringRequestedCall(callId: CallId) {
    return (await this.getController()).ringRequestedCall(callId);
  }

  public async startCallInternal(userId: UserId, isVideo: boolean, account?: CallAccount) {
    return (await this.getController()).startCallInternal(userId, isVideo, account);
  }

  public isOtherCallActive(exclude?: CallInstance) {
    if(this.controller?.isOtherCallActive(exclude)) return true;

    const hasPendingCall = this.pendingEvents.some((event) =>
      event.name === 'call_signaling' || event.data._ !== 'phoneCallDiscarded'
    );
    const groupCall = groupCallsController.groupCall;
    return !!(
      hasPendingCall ||
      groupCallsController.hasPendingGroupCall ||
      rtmpCallsController.currentCall ||
      (groupCall && groupCall.state !== GROUP_CALL_STATE.CLOSED)
    );
  }
}

const callsController = new CallsControllerFacade();
DEBUG && (MOUNT_CLASS_TO.callsController = callsController);
export default callsController;
