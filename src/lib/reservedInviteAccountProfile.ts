import type {MtprotoTarget} from '@config/mtprotoTarget';
import type {PrivateUsernameInviteAccountProfileContext} from '@helpers/capturePrivateUsernameInvite';

export type ReservedInviteAccountProfileRejection = {
  reason: 'invite-for-other-server' | 'server-identity-unavailable',
  message: string
};

export function getReservedInviteAccountProfileRejection(
  profile: PrivateUsernameInviteAccountProfileContext,
  buildTarget: MtprotoTarget | undefined,
  pageHost: string
): ReservedInviteAccountProfileRejection | undefined {
  if(profile.id === 'default' && !profile.pin && buildTarget) {
    const host = buildTarget.mode === 'private' ? new URL(buildTarget.endpoint).hostname : pageHost;
    if(host !== profile.host) {
      return {
        reason: 'invite-for-other-server',
        message: `This account tab was opened for ${profile.host}, but this build is configured for ${host}.`
      };
    }
    return;
  }

  if(!profile.pin) {
    return {
      reason: 'server-identity-unavailable',
      message: `The confirmed profile for ${profile.host} is no longer available.`
    };
  }
}
