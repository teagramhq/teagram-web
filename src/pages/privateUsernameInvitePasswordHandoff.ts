import {INVITE_SECRET_PATTERN} from '@helpers/capturePrivateUsernameInvite';
import type {InviteSecret} from '@lib/fragmentLink';

let v1InviteForPassword: {secret: InviteSecret, host?: string} | undefined;

export function storePrivateUsernameV1InviteSecretForPassword(secret: string, host?: string) {
  if(!INVITE_SECRET_PATTERN.test(secret)) return false;
  v1InviteForPassword = {secret: secret.toLowerCase() as InviteSecret, ...(host ? {host} : {})};
  return true;
}

export function takePrivateUsernameV1InviteSecretForPassword() {
  return takePrivateUsernameV1InviteForPassword()?.secret;
}

export function takePrivateUsernameV1InviteForPassword() {
  const invite = v1InviteForPassword;
  v1InviteForPassword = undefined;
  return invite;
}
