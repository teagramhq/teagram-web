import {decodeV1InviteSecret} from '@lib/fragmentLinkDecode';

const INVITE_SECRET_PATTERN = /^[\da-f]{64}$/i;

let v1InviteSecretFromFragment: string | undefined;

export function resolvePrivateUsernameV1InviteSecret(fragment: string) {
  try {
    const secret = decodeV1InviteSecret(fragment);
    if(!secret) return false;
    v1InviteSecretFromFragment = secret;
    return true;
  } catch{}
  return false;
}

export function takePrivateUsernameV1InviteSecretFromFragment() {
  const inviteValue = v1InviteSecretFromFragment;
  v1InviteSecretFromFragment = undefined;
  return inviteValue;
}

export function restorePrivateUsernameV1InviteSecretForRetry(secret: string) {
  if(!INVITE_SECRET_PATTERN.test(secret)) return false;
  v1InviteSecretFromFragment = secret.toLowerCase();
  return true;
}
