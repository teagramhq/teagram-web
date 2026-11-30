import '@helpers/capturePrivateUsernameInvite';
import {waitForPrivateUsernameInviteAccountHandoff} from '@helpers/capturePrivateUsernameInvite';

export const bootstrapReady = waitForPrivateUsernameInviteAccountHandoff().then(() => import('./bootstrap'));
