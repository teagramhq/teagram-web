import {INVITE_SECRET_PATTERN} from '@helpers/capturePrivateUsernameInvite';
import type {InviteSecret} from '@lib/fragmentLink';

let v1InviteSecretForPassword: InviteSecret | undefined;

export function storePrivateUsernameV1InviteSecretForPassword(secret: string) {
  if(!INVITE_SECRET_PATTERN.test(secret)) return false;
  v1InviteSecretForPassword = secret.toLowerCase() as InviteSecret;
  return true;
}

export function takePrivateUsernameV1InviteSecretForPassword() {
  const secret = v1InviteSecretForPassword;
  v1InviteSecretForPassword = undefined;
  return secret;
}
