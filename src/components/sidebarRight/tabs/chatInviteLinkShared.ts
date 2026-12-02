import tsNow from '@helpers/tsNow';
import {ChatInviteImporter, ExportedChatInvite} from '@layer';
import {AppManagers} from '@lib/managers';
import {i18n, LangPackKey} from '@lib/langPack';
import lottieLoader from '@lib/lottie/lottieLoader';
import rootScope from '@lib/rootScope';
import hasRights from '@lib/appManagers/utils/chats/hasRights';
import apiManagerProxy from '@lib/apiManagerProxy';
import {buildFragmentLinkURL} from '@helpers/fragmentLinkURL';
import {logger} from '@lib/logger';
import AppSelectPeers from '@components/appSelectPeers';
import {InviteLink} from '@components/sidebarLeft/tabs/inviteLink';
import {toastNew} from '@components/toast';

export type ChatInvite = ExportedChatInvite.chatInviteExported;
const log = logger('ChatInviteLink');

export type ChatInviteActions = {
  revokeLink: () => void,
  deleteLink: () => void,
  editLink: () => void
};

export function isActiveInvite(invite: ChatInvite) {
  if(invite.pFlags.revoked) {
    return false;
  }

  if(invite.expire_date && invite.expire_date <= tsNow(true)) {
    return false;
  }

  if(invite.usage_limit && invite.usage_limit <= (invite.usage || 0)) {
    return false;
  }

  return true;
}

export class ChatInviteLink extends InviteLink {
  public subtitle: HTMLElement;
  private usernameBuildId = 0;

  constructor(public options: ConstructorParameters<typeof InviteLink>[0] & {
    actions: ChatInviteActions,
    withSubtitle?: boolean
  }) {
    super({
      ...options
    });

    if(options.withSubtitle) {
      this.subtitle = document.createElement('div');
      this.subtitle.classList.add('invite-link-subtitle', 'hide');
      this.container.append(this.subtitle);
    }
  }

  public async setChatInvite(chatInvite: ChatInvite | string) {
    const buildId = ++this.usernameBuildId;
    const isUsername = typeof(chatInvite) === 'string';
    if(typeof(chatInvite) === 'string') {
      this.clearUrl();
      const url = await buildFragmentLinkURL({type: 1, username: chatInvite}).catch((error): string | undefined => {
        log.error('Could not build username invite URL', {username: chatInvite, error});
        toastNew({langPackKey: 'Error.AnError'});
        return undefined;
      });
      if(buildId !== this.usernameBuildId) return;
      if(url) this.setUrl(url);
    } else {
      this.setUrl(chatInvite.link);
    }

    if(this.subtitle) {
      if(!isUsername && chatInvite?.usage) {
        this.subtitle.replaceChildren(i18n('InviteLink.JoinedNew', [chatInvite.usage]));
      }

      this.subtitle.classList.toggle('hide', isUsername || !chatInvite?.usage);
    }

    let hasSomething: LangPackKey;
    if(!isUsername) {
      if(chatInvite.pFlags.revoked) {
        this.onButtonClick = () => this.options.actions.deleteLink();
        hasSomething = 'DeleteLink';
      } else if(!isActiveInvite(chatInvite)) {
        this.onButtonClick = () => this.options.actions.editLink();
        hasSomething = 'InviteLinks.Reactivate';
      }
    }

    if(!hasSomething) {
      hasSomething = 'ShareLink';
      this.onButtonClick = undefined;
    }

    this.buttonText.replaceChildren(i18n(hasSomething));
  }
}

export function getImportersLoader({
  chatId,
  managers,
  link,
  requested
}: {
  chatId: ChatId,
  managers: AppManagers,
  link?: string,
  requested?: boolean
}) {
  const importers: ChatInviteImporter[] = [];
  const importersMap: Map<PeerId, ChatInviteImporter> = new Map();
  let lastQuery = '';
  const load: AppSelectPeers['getMoreCustom'] = async(q) => {
    if(lastQuery !== q) {
      importers.length = 0;
      importersMap.clear();
      lastQuery = q;
    }

    const limit = 50;
    const lastImporter = importers[importers.length - 1];
    const result = await managers.appChatInvitesManager.getChatInviteImporters({
      chatId,
      limit,
      link,
      requested,
      offsetDate: lastImporter?.date,
      offsetUserId: lastImporter?.user_id,
      q
    });

    importers.push(...result.importers);

    return {
      result: result.importers.map((importer) => {
        const peerId = importer.user_id.toPeerId(false);
        importersMap.set(peerId, importer);
        return peerId;
      }),
      isEnd: result.importers.length < limit
    };
  };

  const deleteImporter = (peerId: PeerId) => {
    importers.splice(importers.findIndex((importer) => importer.user_id.toPeerId(false) === peerId), 1);
    importersMap.delete(peerId);
  };

  return {
    importers,
    importersMap,
    load,
    deleteImporter
  };
}

export function getChatInviteLinksInitArgs(chatId: ChatId, adminId?: UserId) {
  return {
    animationData: !adminId && lottieLoader.loadAnimationFromURLManually('UtyanLinks'),
    invites: rootScope.managers.appChatInvitesManager.getExportedChatInvites({chatId, adminId}),
    invitesRevoked: rootScope.managers.appChatInvitesManager.getExportedChatInvites({chatId, adminId, revoked: true}),
    adminsInvites: !adminId && hasRights(apiManagerProxy.getChat(chatId), 'change_type') && rootScope.managers.appChatInvitesManager.getAdminsWithInvites(chatId),
    chatFull: rootScope.managers.appProfileManager.getChatFull(chatId)
  };
}
