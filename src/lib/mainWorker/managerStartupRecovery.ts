type StartupLog = {
  warn: (message: string, error: unknown) => void,
  error: (message: string, error: unknown) => void
};

export function createManagerStartupFailureNotifications<T>(
  notify: (source: T) => void,
  notifyReady: (source: T) => void
) {
  let startupFailed = false;
  const connectedTabs = new Set<T>();

  return {
    tabConnected(source: T) {
      connectedTabs.add(source);
      notifyReady(source);
      if(startupFailed) notify(source);
    },
    tabDisconnected(source: T) {
      connectedTabs.delete(source);
    },
    managerStartupFailed() {
      startupFailed = true;
      connectedTabs.forEach(notify);
    },
    resolveManagers<T>(managers: T | Promise<T>): T | Promise<T> {
      if(managers instanceof Promise) {
        return managers.then((resolvedManagers) => {
          startupFailed = false;
          return resolvedManagers;
        });
      }

      startupFailed = false;
      return managers;
    }
  };
}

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
