import {waitForPrivateUsernameInviteAccountHandoff} from '@helpers/capturePrivateUsernameInvite';
import {startBootstrap} from './bootstrap';

export const bootstrapReady = waitForPrivateUsernameInviteAccountHandoff().then(startBootstrap);
