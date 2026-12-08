import {DEBUG, MOUNT_CLASS_TO} from '@config/debug';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import EventListenerBase from '@helpers/eventListenerBase';
import {logger} from '@lib/logger';
import rootScope from '@lib/rootScope';
import type {MyMessage} from '@appManagers/appMessagesManager';
import type {Message} from '@layer';
import type {TabManagers} from '@lib/managers';
import type ConferenceInviteInstance from '@lib/calls/conferenceInviteInstance';
import type {ConferenceInvitesController} from '@lib/calls/conferenceInvitesControllerImpl';
import type {ConferenceInviteHistoryEvent} from '@lib/calls/conferenceInvitesControllerTypes';

type ConferenceInvitesControllerEvents = {
  instance: (instance: ConferenceInviteInstance) => void
};

/** Load the invite registry only when a conference invite enters the history stream. */
export class ConferenceInvitesControllerFacade extends EventListenerBase<ConferenceInvitesControllerEvents> {
  private managers?: TabManagers;
  private controller?: ConferenceInvitesController;
  private loading?: Promise<ConferenceInvitesController>;
  private pendingEvents: ConferenceInviteHistoryEvent[] = [];

  public construct(managers: TabManagers) {
    if(this.managers) return;
    this.managers = managers;

    rootScope.addEventListener('history_multiappend', (message) => {
      if(this.controller || !this.isConferenceInvite(message)) return;
      this.queueEvent({name: 'history_multiappend', data: message});
    });

    rootScope.addEventListener('message_edit', (event) => {
      if(this.controller || (!this.loading && !this.pendingEvents.length && !this.isConferenceInvite(event.message))) return;
      this.queueEvent({name: 'message_edit', data: event});
    });

    rootScope.addEventListener('history_delete', (event) => {
      if(!this.controller && (this.loading || this.pendingEvents.length)) {
        this.pendingEvents.push({name: 'history_delete', data: event});
      }
    });
  }

  private isConferenceInvite(message: MyMessage) {
    return (message as Message.messageService | undefined)?.action?._ === 'messageActionConferenceCall';
  }

  private queueEvent(event: ConferenceInviteHistoryEvent) {
    this.pendingEvents.push(event);
    void this.getController().catch((err) => logger('CONFERENCE-INVITES').error('loading invite controller failed', err));
  }

  private getController(): Promise<ConferenceInvitesController> {
    if(this.controller) return Promise.resolve(this.controller);
    if(this.loading) return this.loading;
    if(!this.managers) return Promise.reject(new Error('conference invite controller requested before managers were constructed'));
    // * the account this engine was started for: read once, before the chunk loads
    const managers = bindManagersToSession(this.managers);

    this.loading = import('@lib/calls/conferenceInvitesControllerImpl').then(({default: controller}) => {
      controller.addEventListener('instance', (instance) => this.dispatchEvent('instance', instance));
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

  public async declineIncoming(...args: Parameters<ConferenceInvitesController['declineIncoming']>) {
    return (await this.getController()).declineIncoming(...args);
  }
}

const conferenceInvitesController = new ConferenceInvitesControllerFacade();
DEBUG && (MOUNT_CLASS_TO.conferenceInvitesController = conferenceInvitesController);
export default conferenceInvitesController;
