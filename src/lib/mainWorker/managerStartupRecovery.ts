type StartupLog = {
  warn: (message: string, error: unknown) => void,
  error: (message: string, error: unknown) => void
};

export function createManagerStartupFailureNotifications<T>(
  notify: (source: T) => void,
  notifyReady: (source: T) => void,
  onManagerCreationFailure: (error: unknown, notifyTabs: () => void) => void = () => {}
) {
  let startupFailed = false;
  const connectedTabs = new Set<T>();
  const resolvedManagerAttempts = new WeakMap<Promise<unknown>, Promise<unknown>>();

  const managerStartupFailed = () => {
    startupFailed = true;
    connectedTabs.forEach(notify);
  };

  return {
    tabConnected(source: T) {
      connectedTabs.add(source);
      notifyReady(source);
      if(startupFailed) notify(source);
    },
    tabDisconnected(source: T) {
      connectedTabs.delete(source);
    },
    managerStartupFailed,
    resolveManagers<T>(managers: T | Promise<T>): T | Promise<T> {
      if(managers instanceof Promise) {
        const existingAttempt = resolvedManagerAttempts.get(managers);
        if(existingAttempt) return existingAttempt as Promise<T>;

        const resolvedAttempt = managers.then((resolvedManagers) => {
          startupFailed = false;
          return resolvedManagers;
        }).catch((error) => {
          onManagerCreationFailure(error, managerStartupFailed);
          throw error;
        });
        resolvedManagerAttempts.set(managers, resolvedAttempt);
        return resolvedAttempt;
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
