import {ChatInviteImporter} from '@layer';
import {AppManagers} from '@lib/managers';
import lottieLoader from '@lib/lottie/lottieLoader';
import {buildFragmentLinkURLOrReport} from '@helpers/fragmentLinkURL';
import AppSelectPeers from '@components/appSelectPeers';
import {InviteLink} from '@components/sidebarLeft/tabs/inviteLink';
import {toastNew} from '@components/toast';

export class ChatInviteLink extends InviteLink {
  private usernameBuildId = 0;

  public async setUsername(username: string) {
    const buildId = ++this.usernameBuildId;
    this.clearUrl();
    const url = await buildFragmentLinkURLOrReport(() => ({type: 1, username}), () => toastNew({langPackKey: 'Error.AnError'}));
    if(buildId !== this.usernameBuildId) return;
    if(url) this.setUrl(url);
  }

  // * the invite link, or none: a username link still being built is not put over it
  public setInviteLink(url?: string) {
    ++this.usernameBuildId;
    if(url) this.setUrl(url);
    else this.clearUrl();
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

export function getChatInviteLinksInitArgs() {
  return {
    animationData: lottieLoader.loadAnimationFromURLManually('UtyanLinks')
  };
}
