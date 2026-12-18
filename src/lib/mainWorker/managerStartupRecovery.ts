type StartupLog = {
  warn: (message: string, error: unknown) => void,
  error: (message: string, error: unknown) => void
};

export function recoverFromManagerStartupFailure(
  error: unknown,
  log: StartupLog,
  restart: () => void,
  notifyFailure: () => void
) {
  if((error as {type?: string} | null)?.type === 'GUEST_ACCOUNT_SLOT_CHANGED') {
    log.warn('account changed during worker startup; reloading tabs', error);
    restart();
  } else {
    log.error('failed to initialize account managers', error);
    notifyFailure();
  }
}
