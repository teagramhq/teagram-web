import {privateInviteHandoff} from '@helpers/capturePrivateUsernameInvite';
import {startBootstrap} from '@/bootstrap';

export const bootstrapReady = privateInviteHandoff.then(() => startBootstrap());
