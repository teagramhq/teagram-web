// What a card says about a server that could not be checked. Loaded with a card, never at startup
import {isOwnServerHost, serverFailureKey, ServerPinError, ServerUnreachableError} from '@config/serverSelection';
import type {BootShellString} from '@config/bootShell';

export function discoveryErrorKey(host: string, error: unknown): BootShellString {
  const failure = serverFailureKey(error);
  // only discovery of Teagram's own server writes its pin, which the browser can refuse. Another's
  // saved pin is only read, and may be unreadable
  if(failure && (failure !== 'Teagram.Server.SaveFailed' || isOwnServerHost(host) || error instanceof ServerPinError)) {
    return failure;
  }
  const message = error instanceof Error ? error.message : '';
  const status = /Server discovery failed \((\d+)\)/.exec(message);
  if(status) return Number(status[1]) >= 500 ? 'Teagram.Server.Unreachable' : 'Teagram.Server.Unsupported';
  if(/not a Teagram server/i.test(message)) return 'Teagram.Server.Unsupported';
  // Teagram's own server is pinned by discovery, which fails where the browser can't do that safely
  if(/safely confirm/.test(message)) return 'Teagram.Server.PinUnavailable';
  // anything else may be a fault of the page, so its line names no network
  return error instanceof ServerUnreachableError ? 'Teagram.Server.Unreachable' : 'Teagram.Server.LoadFailed';
}

// a site locked to one server has no address to check, so its card names the connection
export function lockedServerErrorKey(host: string, error: unknown): BootShellString {
  const key = serverFailureKey(error) || discoveryErrorKey(host, error);
  return key === 'Teagram.Server.Unreachable' ? 'Teagram.Server.LockedUnreachable' : key;
}
