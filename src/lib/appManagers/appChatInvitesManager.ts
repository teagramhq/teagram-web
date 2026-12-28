import {ChatInvite, DataJSON, InputUser, Update, Updates} from '@layer';
import {AppManager} from '@appManagers/manager';
import getPeerId from '@appManagers/utils/peers/getPeerId';

export default class AppChatInvitesManager extends AppManager {
  protected after() {
    this.apiUpdatesManager.addMultipleEventsListeners({
      updatePendingJoinRequests: this.onUpdatePendingJoinRequests,
      updateJoinChatWebViewDecision: (update) => {
        this.rootScope.dispatchEvent('join_chat_webview_decision', update);
      }
    });
  }

  private onUpdatePendingJoinRequests = async(
    update: Update.updatePendingJoinRequests
  ) => {
    if(this.appCommunitiesManager.handlePendingJoinRequestsUpdate(update)) {
      return;
    }

    const peerId = getPeerId(update.peer);
    const state = await this.appStateManager.getState();
    delete state.hideChatJoinRequests[peerId];
    this.appStateManager.pushToState('hideChatJoinRequests', state.hideChatJoinRequests);
    this.rootScope.dispatchEvent('chat_requests', {
      chatId: peerId.toChatId(),
      recentRequesters: update.recent_requesters,
      requestsPending: update.requests_pending
    });
  };

  public saveChatInvite(hash: string, chatInvite: ChatInvite) {
    if(!chatInvite) {
      return;
    }

    if((chatInvite as ChatInvite.chatInvitePeek).chat) {
      this.appChatsManager.saveApiChat((chatInvite as ChatInvite.chatInvitePeek).chat, true);
    }

    if((chatInvite as ChatInvite.chatInvite).photo) {
      (chatInvite as ChatInvite.chatInvite).photo = this.appPhotosManager.savePhoto(
        (chatInvite as ChatInvite.chatInvite).photo,
        {type: 'chatInvite', hash}
      );
    }

    return chatInvite;
  }

  public checkChatInvite(hash: string) {
    return this.apiManager.invokeApi('messages.checkChatInvite', {hash}).then((chatInvite) => {
      return this.appChatInvitesManager.saveChatInvite(hash, chatInvite);
    });
  }

  public importChatInvite(hash: string) {
    return this.apiManager.invokeApi('messages.importChatInvite', {hash})
    .then((result) => {
      const processed = this.appChatsManager.processChatInviteJoinResult(result);
      if(processed._ === 'chatInviteJoinWebView') {
        return processed;
      }

      this.apiUpdatesManager.processUpdateMessage(processed);
      const chat = (processed as Updates.updates).chats[0];
      return chat.id;
    });
  }

  public requestChatJoinWebView(queryId: Long, themeParams?: DataJSON) {
    return this.apiManager.invokeApi('messages.requestChatJoinWebView', {
      query_id: queryId,
      theme_params: themeParams ?? this.apiManager.getThemeParams(),
      platform: 'web'
    });
  }

  public getChatInviteImporters({
    chatId,
    limit = 50,
    offsetDate = 0,
    offsetUserId,
    link,
    q,
    requested
  }: {
    chatId: ChatId,
    limit?: number,
    offsetDate?: number,
    offsetUserId?: UserId,
    link?: string,
    q?: string,
    requested?: boolean
  }) {
    const offsetUser: InputUser = offsetUserId ? this.appUsersManager.getUserInput(offsetUserId) : {_: 'inputUserEmpty'};
    return this.apiManager.invokeApi('messages.getChatInviteImporters', {
      peer: this.appChatsManager.getInputPeer(chatId),
      limit,
      offset_date: offsetDate,
      offset_user: offsetUser,
      link,
      q,
      requested
    }).then((chatInviteImporters) => {
      this.appUsersManager.saveApiUsers(chatInviteImporters.users);
      return chatInviteImporters;
    });
  }
}
