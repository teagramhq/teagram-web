import type {CommunityAddMode} from '@appManagers/utils/communities/communityAddMode';

export const COMMUNITY_TITLE_MAX_LENGTH = 128;

export type CommunityEditState = {
  title: string,
  savedTitle: string,
  mode: CommunityAddMode,
  savedMode: CommunityAddMode,
  hasAvatarPreview: boolean
};

export type CommunityEditPermissions = {
  canEditInfo: boolean,
  canManageChats: boolean
};

export function hasCommunityEditChanges(
  options: CommunityEditState & CommunityEditPermissions
) {
  return (
    options.canEditInfo &&
    (
      options.title.trim() !== options.savedTitle ||
      options.hasAvatarPreview
    )
  ) || (
    options.canManageChats &&
    options.mode !== options.savedMode
  );
}

export function canSaveCommunityEdit(
  options: CommunityEditState & CommunityEditPermissions & {saving: boolean}
) {
  return hasCommunityEditChanges(options) &&
    (!options.canEditInfo || !!options.title.trim()) &&
    !options.saving;
}

export type CommunityAvatarUpload<TFile> = {
  file: TFile,
  video?: TFile,
  videoStartTs?: number
};

export async function saveCurrentCommunityAvatar<TFile>(options: {
  getPayload: () => {
    file: () => Promise<TFile>,
    video?: () => Promise<TFile>,
    videoStartTs?: number
  } | undefined,
  save: (upload: CommunityAvatarUpload<TFile>) => Promise<unknown>,
  clear: () => void
}) {
  const payload = options.getPayload();
  if(!payload) {
    return;
  }

  const [file, video] = await Promise.all([
    payload.file(),
    payload.video?.()
  ]);
  await options.save({
    file,
    video,
    videoStartTs: payload.videoStartTs
  });
  if(options.getPayload() === payload) {
    options.clear();
  }
}
