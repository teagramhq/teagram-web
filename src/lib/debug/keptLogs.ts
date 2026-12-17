import {DEBUG} from '@config/debug';
import Modes, {isFlagInURL} from '@config/modes';
import MTProtoMessagePort from '@lib/mainWorker/mainMessagePort';
import apiManagerProxy from '@lib/apiManagerProxy';
import {setLogBufferEnabled} from './logsBuffer';

/** Applies a saved log-collection change to this tab and its workers. */
export function applyLogsCollected(collected: boolean) {
  Modes.logs = collected;
  const enabled = DEBUG || collected;
  setLogBufferEnabled(enabled);
  if(!Modes.noWorker) {
    MTProtoMessagePort.getMasterInstance()?.invokeVoid('setLogBufferEnabled', enabled);
  }

  apiManagerProxy.serviceMessagePort?.invokeVoid('setLogBufferEnabled', enabled);
}

export function handleKeptLogsStorageChange(value: string | null) {
  let flags: unknown;
  try {
    flags = JSON.parse(value || '[]');
  } catch(err) {
    return;
  }

  const enabled = (Array.isArray(flags) && flags.includes('logs')) || isFlagInURL('logs');
  if(Modes.logs === enabled) return;
  applyLogsCollected(enabled);
  window.dispatchEvent(new Event('teagram:kept-logs-changed'));
}
