import {DEBUG, MOUNT_CLASS_TO} from '@config/debug';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import EventListenerBase from '@helpers/eventListenerBase';
import {logger} from '@lib/logger';
import rootScope from '@lib/rootScope';
import type {TabManagers} from '@lib/managers';
import type GroupCallInstance from '@lib/calls/groupCallInstance';
import type {GroupCallsController} from '@lib/calls/groupCallsControllerImpl';
import type {PendingGroupCallEvent} from '@lib/calls/groupCallsControllerTypes';

type GroupCallsControllerEvents = {
  instance: (instance: GroupCallInstance, isRecovery?: boolean) => void
};

/** Load the group-call engine on its first update or user action. */
export class GroupCallsControllerFacade extends EventListenerBase<GroupCallsControllerEvents> {
  private managers?: TabManagers;
  private controller?: GroupCallsController;
  private loading?: Promise<GroupCallsController>;
  private pendingEvents: PendingGroupCallEvent[] = [];

  public construct(managers: TabManagers) {
    if(this.managers) return;
    this.managers = managers;

    rootScope.addEventListener('group_call_update', (groupCall) => {
      if(this.controller) return;
      this.pendingEvents.push({name: 'group_call_update', data: structuredClone(groupCall)});
      void this.getController().catch((err) => logger('GCC').error('loading group call engine failed', err));
    });

    rootScope.addEventListener('group_call_participant', (event) => {
      if(this.controller) return;
      this.pendingEvents.push({name: 'group_call_participant', data: structuredClone(event)});
      void this.getController().catch((err) => logger('GCC').error('loading group call engine failed', err));
    });
  }

  private getController(): Promise<GroupCallsController> {
    if(this.controller) return Promise.resolve(this.controller);
    if(this.loading) return this.loading;
    if(!this.managers) return Promise.reject(new Error('group call engine requested before managers were constructed'));
    // * the account this engine was started for: read once, before the chunk loads
    const managers = bindManagersToSession(this.managers);

    this.loading = import('@lib/calls/groupCallsControllerImpl').then(({default: controller}) => {
      controller.addEventListener('instance', (instance, isRecovery) => {
        this.dispatchEvent('instance', instance, isRecovery);
      });

      this.controller = controller;
      controller.construct(managers);

      const pendingEvents = this.pendingEvents;
      this.pendingEvents = [];
      controller.replayPendingEvents(pendingEvents);

      return controller;
    }).finally(() => {
      this.loading = undefined;
    });

    return this.loading;
  }

  public get groupCall() {
    return this.controller?.groupCall;
  }

  public get hasPendingGroupCall() {
    return !!this.loading;
  }

  public async setCurrentGroupCall(...args: Parameters<GroupCallsController['setCurrentGroupCall']>) {
    return (await this.getController()).setCurrentGroupCall(...args);
  }

  public async reserveConferenceTransition(...args: Parameters<GroupCallsController['reserveConferenceTransition']>) {
    return (await this.getController()).reserveConferenceTransition(...args);
  }

  public startConnectingSound() {
    void this.getController().then((controller) => controller.startConnectingSound())
      .catch((err) => logger('GCC').error('loading group call audio failed', err));
  }

  public stopConnectingSound() {
    this.controller?.stopConnectingSound();
  }

  public async joinGroupCall(...args: Parameters<GroupCallsController['joinGroupCall']>) {
    return (await this.getController()).joinGroupCall(...args);
  }

  public async startConference(...args: Parameters<GroupCallsController['startConference']>) {
    return (await this.getController()).startConference(...args);
  }

  public async inviteConferenceParticipant(...args: Parameters<GroupCallsController['inviteConferenceParticipant']>) {
    return (await this.getController()).inviteConferenceParticipant(...args);
  }

  public async declineConferenceInvite(...args: Parameters<GroupCallsController['declineConferenceInvite']>) {
    return (await this.getController()).declineConferenceInvite(...args);
  }

  public async joinConference(...args: Parameters<GroupCallsController['joinConference']>) {
    return (await this.getController()).joinConference(...args);
  }
}

const groupCallsController = new GroupCallsControllerFacade();
DEBUG && (MOUNT_CLASS_TO.groupCallController = groupCallsController);
export default groupCallsController;
